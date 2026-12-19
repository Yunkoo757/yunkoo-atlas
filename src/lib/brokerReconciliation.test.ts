import type { Trade } from '@/data/trades'
import { applyBrokerResult, previewBrokerCorrection, readBrokerReport, readOandaOpeningOrders, reconcileBrokerWeek } from '@/lib/brokerReconciliation'
import { brokerSession } from '@/lib/brokerSession'
import { initialStopDistance } from '@/lib/initialStopDistance'
import { brokerRiskAmount, prepareBrokerReconciliationPlan } from '@/lib/brokerReconciliationPlan'
import { makeBrokerReportCsv } from '@/lib/fixtures/brokerReport'
import { isTradeSettlement, migrateLegacySettlement } from '@/lib/tradeSettlement'
import { prepareTradeClose } from '@/lib/tradeClose'
import { applyTradeUpsertsToSlice } from '@/lib/tradeUpsert'

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

const base: Trade = {
  id: 'existing', ref: 'TRD-1', symbol: 'EURUSD', side: 'short', status: 'loss',
  tradeKind: 'live', liveStageId: 'stage', conviction: 'medium', strategyId: 'setup',
  tags: [], mistakeTags: [], reviewCategory: 'normal', reviewStatus: 'unreviewed',
  note: '<p>手写判断</p><img src="journal-asset://chart">',
  entry: 1.08577, exit: null, size: 2.08, pnl: -20, cashCurrency: 'USD', rMultiple: null,
  openedAt: '2026-12-02T15:11:27.000Z', closedAt: '2026-12-02T15:22:45.000Z',
}

const scope = { stageId: 'stage', weekStart: '2026-11-30', weekEnd: '2026-12-06', startHour: 6 }

const combinedRows: Record<string, string>[] = [
  { '记录类型': '仓位历史', '时间（UTC）': '2026-12-02T15:22:45Z', '品种': 'EURUSD', '成交编号': '902',
    '平仓方向': '卖出', '平仓数量': '1.48', '平仓价': '1.08582', '已实现盈亏': '-7.40', '平仓原因': '止损' },
  { '记录类型': '订单历史', '时间（UTC）': '2026-12-02T15:22:45.000Z', '品种': 'BROKER:EURUSD', '订单编号': '103',
    '方向': '买入', '状态': '已成交', '成交数量': '1.48', '成交均价': '1.08582', '佣金': '-3.70' },
  { '记录类型': '订单历史', '时间（UTC）': '2026-12-02T15:20:26.000Z', '品种': 'BROKER:EURUSD', '订单编号': '102',
    '方向': '买入', '状态': '已成交', '成交数量': '0.60', '成交均价': '1.08522', '佣金': '-1.50' },
  { '记录类型': '仓位历史', '时间（UTC）': '2026-12-02T15:20:26.000Z', '品种': 'EURUSD', '成交编号': '901',
    '平仓方向': '卖出', '平仓数量': '0.6', '平仓价': '1.08522', '已实现盈亏': '33.00', '平仓原因': '市价平仓' },
  { '记录类型': '订单历史', '时间（UTC）': '2026-12-02T15:11:27.000Z', '品种': 'BROKER:EUR_USD', '订单编号': '101',
    '方向': '卖出', '状态': '已成交', '成交数量': '2.08', '成交均价': '1.08577', '止损价': '1.088', '佣金': '-5.20' },
  { '记录类型': '订单历史', '时间（UTC）': '2026-12-02T15:10:00.000Z', '品种': 'BROKER:EURUSD', '订单编号': '100',
    '方向': '卖出', '状态': '已取消' },
]

const combinedCsv = makeBrokerReportCsv(combinedRows)

export function testOandaCombinedFileMatchesExistingAndPreservesManualSelection() {
  const report = readBrokerReport(combinedCsv)
  const [evidence] = report.results
  assert(report.assumedUsd && report.results.length === 1 &&
    !report.unmatched.length && evidence, '合并报表可单独选择，缺失币种时提示 USD 口径')
  assert(evidence.side === 'short' && evidence.settlement.symbol === 'EURUSD' && evidence.settlement.net === 15.2 &&
    evidence.settlement.executions.length === 3 && evidence.settlement.executions[0]?.attachedStopPrice === 1.088,
  '按归一后的品种和 UTC 成交还原方向、分批平仓、初始止损和费用')
  assert(reconcileBrokerWeek(report.results, [base], scope)[0]?.state === 'changed', '可自动匹配已有实盘')
  const approximate = { ...base, closedAt: '2026-12-02T15:25:00.000Z', openedAt: '2026-12-02T15:12:00.000Z' }
  const [manual] = reconcileBrokerWeek(report.results, [approximate], scope)
  assert(manual?.state === 'unmatched' && manual.trade === null && manual.candidates[0] === approximate,
    '时间不吻合时保留手选候选，不自动关联')
  const plan = prepareBrokerReconciliationPlan([{ kind: 'update', trade: approximate, evidence }], {
    trades: [approximate], stageId: scope.stageId, startHour: scope.startHour, riskPolicies: [],
  })
  const after = plan.batches[0]?.records[0]?.after
  assert(after?.note === approximate.note && after.pnl === 15.2 &&
    reconcileBrokerWeek(report.results, [after], scope)[0]?.state === 'same', '手选预览保留正文且重复核对不重复入账')
}

export function testOandaCombinedKeepsSourceConflictsPending() {
  const duplicate = { ...combinedRows[1], '订单编号': '104' }
  const ambiguous = readBrokerReport(makeBrokerReportCsv([...combinedRows, duplicate]))
  assert(!ambiguous.results.length && ambiguous.unmatched.some(reason => reason.includes('无法唯一对应')),
    '同一成交无法唯一关联订单时留作来源待核实')
  const feeRows = combinedRows.map(row => row['订单编号'] === '103' ? { ...row, '手续费': '-1.00' } : row)
  const feeReport = readBrokerReport(makeBrokerReportCsv(feeRows))
  assert(!feeReport.results.length && feeReport.unmatched.some(reason => reason.includes('单列手续费')),
    '无法明确归入现有结算字段的费用保留待核实')
}

export function testBrokerFileReadersRequireUnifiedOandaCsv() {
  const oldHeaders = [
    '商品代码,买/卖,状态,订单编号,更新时间,已成交数量,成交均价,佣金,止损价格',
    '商品代码,买/卖,单位,价格,获利,Deal ID,时间,原因,融资',
    '交易品种,开仓方向,平仓时间 (UTC+8),建仓价,平仓价格,平仓数量,净盈利 USD,余额 USD',
  ]
  for (const reader of [readBrokerReport, readOandaOpeningOrders]) {
    for (const header of oldHeaders) {
      let message = ''
      try { reader(header) } catch (error) { message = (error as Error).message }
      assert(message.includes('OANDA 合并 CSV'), '旧报表在对账和补录入口均被拒绝')
    }
    let message = ''
    try { reader(makeBrokerReportCsv([...combinedRows, { ...combinedRows[0], '账户': 'other' }])) }
    catch (error) { message = (error as Error).message }
    assert(message.includes('同一个 OANDA 账户'), '同一份报表不能混入其他账户')
  }
}

export function testOandaUsesOpeningCommissionOnceAcrossPartialExits() {
  const report = readBrokerReport(combinedCsv)
  const [evidence] = report.results
  assert(evidence && !report.unmatched.length && report.results.length === 1, '两次平仓归为一笔')
  assert(evidence.settlement.executions.length === 3 && evidence.settlement.commission === 10.4, '开仓佣金只扣一次')
  assert(evidence.settlement.gross === 25.6 && evidence.settlement.net === 15.2, '保留准确净额')
  const [row] = reconcileBrokerWeek(report.results, [base], scope)
  assert(row?.state === 'changed' && row.trade?.id === base.id, '按实际成交时刻定位差异')
  const updated = applyBrokerResult(base, evidence, 6)
  assert(updated.note === base.note && updated.pnl === 15.2 && updated.rMultiple === null, '没有同期风险时保留正文并留空 R')
  assert(reconcileBrokerWeek(report.results, [updated], scope)[0]?.state === 'same', '再次核对不产生重复变更')
  const clockDrift = { ...updated, closedAt: '2026-12-02T15:22:45.500Z' }
  assert(reconcileBrokerWeek(report.results, [clockDrift], scope)[0]?.state === 'changed', '匹配容差不能掩盖实际时间差异')
}

export function testTwoBrokerRowsCannotSilentlyClaimTheSameTrade() {
  const report = readBrokerReport(combinedCsv)
  const [evidence] = report.results
  assert(evidence, '测试来源有效')
  const rows = reconcileBrokerWeek([evidence, { ...evidence, id: 'other' }], [base], scope)
  assert(rows.every(row => row.state === 'unmatched'), '多个候选应等待人工核验')
}

export function testStoredCTraderSettlementsStayReadable() {
  assert(isTradeSettlement({ source: 'ctrader', currency: 'USD', symbol: 'EURUSD', net: 15.2,
    gross: null, commission: null, executions: [] }), '已落盘的旧结算可继续读取')
}

export function testLegacyBrokerBlockMovesOnlyWhenTheAmountsAgree() {
  const note = '<p>盘面判断</p>'
  const prefix = '<p><strong>OANDA 开平仓佣金 USD 10.40</strong>（开仓 5.20，平仓 5.20） · 扣佣前 +25.60 · <strong>净盈亏 +15.20</strong></p>' +
    '<p>原 TRD-1 第 3/3 次开仓 · 下方保留原记录的正文和截图。</p>' +
    '<p>开仓 12/02 23:11:27 · 订单 101 · 2.08 @ 1.08577 · 佣金 5.20<br>市价平仓 12/02 23:20:26 · Deal 901 · 0.6 @ 1.08522 · 佣金 1.50<br>市价平仓 12/02 23:22:45 · Deal 902 · 1.48 @ 1.08582 · 佣金 3.70</p>'
  const current = { ...base, status: 'win' as const, pnl: 15.2, note: note + prefix + base.note }
  const next = migrateLegacySettlement(current)
  assert(next.settlement?.executions.length === 3 && next.note === note + base.note, '只移动可信机器段，原文字和图完整')
  assert(migrateLegacySettlement(next) === next, '重复读取不修改记录')
  const changed = { ...current, pnl: 10 }
  assert(migrateLegacySettlement(changed) === changed, '现存金额有冲突时保留原文')
}

export function testBrokerAndManualCloseUseTheSameFrozenOpeningRisk() {
  const trade = { ...base, openingRisk: { amountUsd: 50, confirmedAt: base.openedAt } }
  const verified = readBrokerReport(combinedCsv).results[0]!
  const reconciled = applyBrokerResult(trade, verified, 6)
  const manual = prepareTradeClose(trade, {
    outcome: 'win', resultMode: 'pnl', pnl: 15.2, rMultiple: null, closedAt: '2026-12-02',
  })
  assert(manual.ok && manual.patch.rMultiple === 0.304 && reconciled.rMultiple === 0.304, '同一风险分母生成同一已实现 R')
}

export function testBrokerPreviewShowsTheSameChangesTheSaveWillApply() {
  const evidence = readBrokerReport(combinedCsv).results[0]!
  const verified = applyBrokerResult(base, evidence, 6)
  const current: Trade = {
    ...verified, pnl: 14.2, rMultiple: 0.28, resultSource: 'imported',
    closedAt: '2026-12-02T15:22:44.000Z',
    reviewStatus: 'reviewed', reviewedAt: '2026-12-03T01:00:00.000Z',
    settlement: { ...evidence.settlement, commission: 10, executions: evidence.settlement.executions.map((fill, index) =>
      index === 0 ? { ...fill, commission: 4.8 } : fill) },
  }
  const preview = previewBrokerCorrection(current, evidence, 6)
  const { trades: [saved] } = applyTradeUpsertsToSlice({ trades: [current], strategies: [], symbolCatalog: [] },
    [applyBrokerResult(current, evidence, 6)], 6, 'stage')
  assert(saved && preview.fields.join(',') === 'pnl,commission,closedAt,rMultiple,reviewStatus,executions', '列出金额、时间、R、复盘和逐笔成交的真实变化')
  assert(JSON.stringify(preview.executionChanges) === JSON.stringify([{
    action: 'updated', execution: { id: '101', kind: 'open' },
    fields: [{ field: 'commission', before: 4.8, after: 5.2 }],
  }]), '预览定位到受影响的开仓订单并给出佣金前后值')
  assert(preview.after.pnl === saved.pnl && preview.after.closedAt === saved.closedAt &&
    preview.after.rMultiple === null && saved.rMultiple === null && saved.reviewStatus === 'unreviewed' &&
    preview.after.reviewStatus === saved.reviewStatus && saved.note === current.note, '保存和预览使用相同的结果与复盘规则')
}

export function testExecutionPreviewDistinguishesReplacedFillsAndEquivalentLabels() {
  const evidence = readBrokerReport(combinedCsv).results[0]!
  const verified = applyBrokerResult(base, evidence, 6)
  const [opening, firstClose, finalClose] = evidence.settlement.executions
  assert(opening && firstClose && finalClose, '样例需要开仓及两次平仓')
  const current = { ...verified, settlement: { ...evidence.settlement, executions: [
    { ...opening, at: '2026-12-02T23:11:27.000+08:00' },
    { ...firstClose, id: 'replaced-fill' },
    { ...finalClose, at: '2026-12-02T15:22:45.500Z', reason: 'Stop Loss' },
  ] } }
  const [added, updated, removed] = previewBrokerCorrection(current, evidence, 6).executionChanges
  assert(added?.action === 'added' && added.execution.id === firstClose.id &&
    added.fields.some(field => field.field === 'price' && field.before === null && field.after === firstClose.price),
  '新成交单列为新增，显示来源成交价')
  assert(updated?.action === 'updated' && updated.execution.id === finalClose.id && updated.fields.length === 1 &&
    updated.fields[0]?.field === 'at' && updated.fields[0]?.before === '2026-12-02T15:22:45.500Z' &&
    updated.fields[0]?.after === finalClose.at, '毫秒变化保留，等价时区及中英文止损描述不计变更')
  assert(removed?.action === 'removed' && removed.execution.id === 'replaced-fill' &&
    removed.fields.some(field => field.field === 'price' && field.before === firstClose.price && field.after === null),
  '旧成交单列为移除，显示将移除的值')
}

const secondRows: Record<string, string>[] = [
  { '记录类型': '订单历史', '品种': 'EURUSD', '订单编号': '104', '方向': '卖出', '状态': '已成交',
    '时间（UTC）': '2026-12-02T15:40:00Z', '成交数量': '0.5', '成交均价': '1.086', '佣金': '-1' },
  { '记录类型': '订单历史', '品种': 'EURUSD', '订单编号': '105', '方向': '买入', '状态': '已成交',
    '时间（UTC）': '2026-12-02T15:50:00Z', '成交数量': '0.5', '成交均价': '1.0862', '佣金': '-1' },
  { '记录类型': '仓位历史', '品种': 'EURUSD', '成交编号': '903', '时间（UTC）': '2026-12-02T15:50:00Z',
    '平仓方向': '卖出', '平仓数量': '0.5', '平仓价': '1.0862', '已实现盈亏': '-6', '平仓原因': '止损' },
]

function independentResults() {
  const report = readBrokerReport(makeBrokerReportCsv([...combinedRows, ...secondRows]))
  const [first, second] = report.results
  assert(first && second && !report.unmatched.length, '一笔分批平仓和另一笔独立开仓')
  const combined: Trade = {
    ...base, status: 'win', closedAt: second.closedAt, size: 2.58, pnl: 7.2, rMultiple: 0.14,
    mistakeTags: ['追价'],
    settlement: { ...first.settlement, net: 7.2, gross: 19.6, commission: 12.4,
      executions: [...first.settlement.executions, ...second.settlement.executions] },
  }
  return { report, first, second, combined }
}

export function testIndependentOpeningsPreviewAndPersistAsTwoTrades() {
  const { report, combined } = independentResults()
  const [row] = reconcileBrokerWeek(report.results, [combined], scope)
  assert(row?.state === 'split', '存量记录中的两次独立开仓应提示拆分')
  const planned = prepareBrokerReconciliationPlan([{ kind: 'split', trade: row.trade, parts: row.parts }], {
    ...scope, trades: [combined],
    riskPolicies: [{
      id: 'policy', liveStageId: scope.stageId, sourceWeekStart: scope.weekStart, effectiveTradingDay: scope.weekStart,
      confirmedAt: '2026-11-30T00:00:00.000Z', riskAmount: 50, riskPercent: 0.5, capitalBase: 10000,
      dailyLossLimitR: 2, weeklyLossLimitR: 5, monthlyLossLimitRDefault: 10, disciplineText: '',
    }],
  })
  const [retained, inserted] = planned.batches[0]!.records.map(record => record.after)
  assert(retained && inserted && planned.updateCount === 1 && planned.createCount === 1 && !planned.issue, '原编号更新和新编号补录作为一个操作')
  assert(retained.id === combined.id && inserted.ref === 'TRD-2' && inserted.note === combined.note &&
    inserted.mistakeTags.length === 0, '原编号和复盘素材保留，新增记录待独立复盘')
  assert(retained.rMultiple === 0.304 && inserted.rMultiple === -0.16, '有同期可核实的风险基准才分别计算 R')
  assert(retained.settlement?.executions.length === 3 && retained.settlement.commission === 10.4 &&
    inserted.settlement?.executions.length === 2 && inserted.pnl === -8, '分批平仓及开仓佣金始终在同一笔内')
  assert(reconcileBrokerWeek(report.results, [retained, inserted], scope).every(item => item.state === 'same'), '再次核对不重复补录')
}

export function testLegacySplitNeedsBothTimeBoundariesAndMatchingTotal() {
  const { report, combined } = independentResults()
  const legacy = { ...combined, settlement: undefined }
  assert(reconcileBrokerWeek(report.results, [legacy], scope)[0]?.state === 'split', '可用首开末平与净额确认旧合并记录')
  const disputed = reconcileBrokerWeek(report.results, [{ ...legacy, pnl: 9 }], scope)
  assert(disputed.every(row => row.state === 'unmatched' && row.blocked), '区间相符但金额冲突时阻止按单腿回填或重复补录')
}

export function testMissingFillAndPartialStatementRemainDistinct() {
  const { report, first, combined } = independentResults()
  const [partial] = reconcileBrokerWeek([first], [combined], scope)
  assert(partial?.state === 'unmatched' && partial.blocked, '只读到原记录的一部分，不能覆盖或拷贝')
  const [missing] = reconcileBrokerWeek(report.results, [{ ...base, status: 'missed' }], scope)
  assert(missing?.state === 'missing', '错过机会不会占用真实成交')
  const action = { kind: 'create', evidence: missing.evidence, strategyId: base.strategyId } as const
  const plan = prepareBrokerReconciliationPlan([action, action], { ...scope, trades: [], riskPolicies: [] })
  assert(plan.issue && plan.batches[0]?.records[0]?.after.rMultiple === null, '禁止重复成交，补录不会猜测 R')
  assert(combined.tradeKind === 'live', '测试合并记录属于实盘')
  const conflict = reconcileBrokerWeek(report.results, [{ ...combined, liveStageId: 'other' }], scope)
  assert(conflict.every(row => row.state === 'unmatched' && row.blocked), '其他阶段已关联的成交不能再次补录')
}

export function testOandaOverlappingOpensStillRequireManualEvidence() {
  const overlapping = secondRows.map(row => row['订单编号'] === '104' ? { ...row, '时间（UTC）': '2026-12-02T15:12:00Z' } : row)
  const report = readBrokerReport(makeBrokerReportCsv([...combinedRows, ...overlapping]))
  assert(report.results.length === 0 && report.unmatched.length > 0, '无法区分重叠开仓时不得按推测拆分')
}

export function testBrokerSessionUsesLocalClocksAndIndependentDstChanges() {
  const cases = [
    ['2026-12-15T14:22:07Z', 'New York'],
    ['2026-12-15T13:00:00Z', 'New York Open'],
    ['2026-12-15T13:59:59Z', 'New York Open'],
    ['2026-12-15T14:00:00Z', 'New York'],
    ['2026-12-15T21:30:00Z', 'New York Close'],
    ['2026-12-15T22:00:00Z', 'Out of Session'],
    ['2026-07-15T07:30:00Z', 'London Open'],
    ['2026-07-15T15:00:00Z', 'London Close'],
    ['2026-07-15T10:30:00Z', 'London'],
    ['2026-03-16T08:15:00Z', 'London Open'],
    ['2026-03-16T12:30:00Z', 'New York Open'],
    ['2026-03-16T16:30:00Z', 'London Close'],
    ['2026-03-16T20:30:00Z', 'New York Close'],
    ['2026-03-16T00:00:00Z', 'Asia'],
    ['2026-03-15T13:00:00Z', 'Out of Session'],
  ]
  for (const [at, expected] of cases) {
    assert(at && brokerSession(at) === expected, '应按开仓瞬间匹配当地时段 ' + at)
  }
  assert(brokerSession('2026-12-15') === undefined && brokerSession(null) === undefined, '缺时刻不推算时段')
}

export function testBrokerImportAndRepeatUseCurrentStageRiskAndOpeningStop() {
  const evidence = readBrokerReport(combinedCsv).results[0]!
  const policy = {
    id: 'today', liveStageId: scope.stageId, sourceWeekStart: '2026-12-07', effectiveTradingDay: '2026-12-07',
    confirmedAt: '2026-12-07T00:00:00Z', riskAmount: 50, riskPercent: 0.5, capitalBase: 10000,
    dailyLossLimitR: 2, weeklyLossLimitR: 5, monthlyLossLimitRDefault: 10, disciplineText: '',
  }
  const context = { ...scope, trades: [], currentTradingDayKey: '2026-12-08', riskPolicies: [
    policy, { ...policy, id: 'later', effectiveTradingDay: '2026-12-09', riskAmount: 100, riskPercent: 1 },
    { ...policy, id: 'wrong-stage', liveStageId: 'other', riskAmount: 100, riskPercent: 1 },
  ] }
  const amount = brokerRiskAmount(context)
  assert(amount === 50, '使用当前阶段已生效的风险基准')
  const plan = prepareBrokerReconciliationPlan([{ kind: 'create', strategyId: base.strategyId, evidence }], context)
  const trade = plan.batches[0]!.records[0]!.after
  assert(trade.rMultiple === 0.304 && !trade.openingRisk && trade.resultSource === 'imported', '按净额换算，不伪造开仓风险')
  assert(trade.session === 'New York' && trade.initialStopLoss === 1.088 && trade.stopLoss === 1.088 &&
    trade.stopLossPips === 22.3 && initialStopDistance(trade).value === 223, '使用开仓单止损，不使用止损平仓价')
  const legacy: Trade = { ...trade, stopLoss: null, initialStopLoss: null, stopLossPips: null, session: undefined,
    rMultiple: null, resultSource: 'pnl' }
  const [row] = reconcileBrokerWeek([evidence], [legacy], scope, amount)
  assert(row?.state === 'changed', '原有成交相同时仍须检查缺少的字段')
  const preview = previewBrokerCorrection(legacy, evidence, scope.startHour, amount)
  const updated = prepareBrokerReconciliationPlan([{ kind: 'update', trade: legacy, evidence }],
    { ...context, trades: [legacy] }).batches[0]!.records[0]!.after
  assert(JSON.stringify(preview.after) === JSON.stringify(updated) && updated.rMultiple === 0.304 &&
    updated.stopLoss === trade.stopLoss && updated.session === trade.session, '补齐结果与预览一致')
  assert(reconcileBrokerWeek([evidence], [updated], scope, amount)[0]?.state === 'same', '重复对账无新增或变更')
  assert(reconcileBrokerWeek([evidence], [updated], scope, 100)[0]?.state === 'changed', '仅 R 口径变化也需要提示')
  const manual = { ...updated, stopLoss: 1.081, stopLossPips: 20, session: 'London',
    openingRisk: { confirmedAt: base.openedAt, amountUsd: 100 } }
  const checked = applyBrokerResult(manual, evidence, 6, amount)
  assert(checked.rMultiple === 0.152 && checked.session === 'London' && checked.stopLossPips === 20 &&
    checked.stopLoss === 1.081 && checked.initialStopLoss === 1.088, '保留单笔风险、移动止损、手动距离和时段')
}

export function testBrokerDoesNotInferStopsFromClosingFills() {
  const [evidence] = readBrokerReport(makeBrokerReportCsv(combinedRows.map(row => ({ ...row, '止损价': '' })))).results
  assert(evidence, '可以还原开平仓')
  const trade = applyBrokerResult(base, evidence, 6, 50)
  assert(trade.stopLoss == null && trade.initialStopLoss == null && trade.stopLossPips == null,
    '即使平仓原因是止损也不能用成交价猜测初始止损')
}
