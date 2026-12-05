import type { Trade } from '@/data/trades'
import { appendBrokerReportFiles, applyBrokerResult, previewBrokerCorrection, readBrokerReports, reconcileBrokerWeek } from '@/lib/brokerReconciliation'
import { prepareBrokerReconciliationPlan } from '@/lib/brokerReconciliationPlan'
import { migrateLegacySettlement } from '@/lib/tradeSettlement'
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

const orders = [
  '商品代码,买/卖,状态,订单编号,更新时间,已成交数量,成交均价,佣金',
  'EURUSD,卖出,已成交,101,2026-12-02 15:11:27,2.08,1.08577,-5.20',
  'EURUSD,买入,已成交,102,2026-12-02 15:20:26,0.6,1.08522,-1.50',
  'EURUSD,买入,已成交,103,2026-12-02 15:22:45,1.48,1.08582,-3.70',
].join('\n')
const deals = [
  '商品代码,买/卖,单位,价格,获利,Deal ID,时间,原因,融资',
  'EURUSD,sell,0.6,1.08522,33,901,"Wed, 02 Dec 2026 15:20:26 GMT",Market Close,',
  'EURUSD,sell,1.48,1.08582,-7.4,902,"Wed, 02 Dec 2026 15:22:45 GMT",Market Close,',
].join('\n')
const scope = { stageId: 'stage', weekStart: '2026-11-30', weekEnd: '2026-12-06', startHour: 6 }

export function testOandaReportsCanBeSelectedOneAtATimeInEitherOrder() {
  const files = [{ name: 'deals.csv', text: deals }, { name: 'orders.csv', text: orders }]
  for (const [first, missing, second] of [[0, 'oanda-orders', 1], [1, 'oanda-deals', 0]] as const) {
    const waiting = appendBrokerReportFiles([], [files[first]!])
    assert(waiting.missingOanda === missing && waiting.files[0]?.name === files[first]!.name && waiting.report === null,
      '先记住选中的报表，并返回具体缺少的类型')
    const ready = appendBrokerReportFiles(waiting.files, [files[second]!])
    assert(ready.missingOanda === null && ready.files.length === 2 && ready.report?.results[0]?.settlement.net === 15.2,
      '第二份到齐后使用同一核对规则')
  }
  assert(appendBrokerReportFiles([], files).report?.results.length === 1, '仍支持一次选择两份报表')
}

export function testOandaReportReplacementKeepsTheOtherSelection() {
  const waiting = appendBrokerReportFiles([], [{ name: 'first.csv', text: deals }])
  const replacement = appendBrokerReportFiles(waiting.files, [{ name: 'replacement.csv', text: deals }])
  assert(replacement.files[0]?.name === 'replacement.csv' && replacement.missingOanda === 'oanda-orders',
    '选择同类文件只是更换该类型')
  try {
    appendBrokerReportFiles(replacement.files, [{ name: 'wrong.csv', text: 'wrong,columns' }])
    throw new Error('未拒绝不支持的报表')
  } catch (error) {
    assert(error instanceof Error && error.message.includes('无法识别报表') && replacement.files[0]?.name === 'replacement.csv',
      '无效报表不会丢失前一次的选择')
  }
  const ready = appendBrokerReportFiles(replacement.files, [{ name: 'orders.csv', text: orders }])
  const reselected = appendBrokerReportFiles(ready.files, [{ name: 'last.csv', text: deals }])
  assert(reselected.files.some(file => file.name === 'orders.csv') && reselected.report?.results.length === 1,
    '更换其中一份保留另一份并重新核对')
}

export function testOandaUsesOpeningCommissionOnceAcrossPartialExits() {
  const report = readBrokerReports([deals, orders])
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
  const report = readBrokerReports([deals, orders])
  const [evidence] = report.results
  assert(evidence, '测试来源有效')
  const rows = reconcileBrokerWeek([evidence, { ...evidence, id: 'other' }], [base], scope)
  assert(rows.every(row => row.state === 'unmatched'), '多个候选应等待人工核验')
}

export function testCTraderNetIsAlreadyNetAndTimeUsesExportedOffset() {
  const raw = [
    '交易', '交易品种,开仓方向,平仓时间 (UTC+8),建仓价,平仓价格,平仓数量,净盈利 USD,余额 USD',
    'EURUSD,卖出,02 12 月 2026 23:22:45.000,1.08577,1.08582,2.08 手,15.20,1000',
    ',,,,,,15.20,', '概览', '已实现盈亏', '15.20',
  ].join('\n')
  const [evidence] = readBrokerReports([raw]).results
  assert(evidence?.settlement.net === 15.2 && evidence.settlement.commission === null, '净额直读，缺少费用保留为缺失')
  assert(evidence.closedAt === '2026-12-02T15:22:45.000Z' && evidence.openedAt === null, '保留绝对时间且不造开仓日期')
  assert(reconcileBrokerWeek([evidence], [base], scope)[0]?.trade?.id === base.id, '可关联已有交易')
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
  const verified = readBrokerReports([deals, orders]).results[0]!
  const reconciled = applyBrokerResult(trade, verified, 6)
  const manual = prepareTradeClose(trade, {
    outcome: 'win', resultMode: 'pnl', pnl: 15.2, rMultiple: null, closedAt: '2026-12-02',
  })
  assert(manual.ok && manual.patch.rMultiple === 0.304 && reconciled.rMultiple === 0.304, '同一风险分母生成同一已实现 R')
}

export function testBrokerPreviewShowsTheSameChangesTheSaveWillApply() {
  const evidence = readBrokerReports([deals, orders]).results[0]!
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
  assert(preview.executions.updated === 1, '逐笔变更要显示实际受影响的成交数')
  assert(preview.after.pnl === saved.pnl && preview.after.closedAt === saved.closedAt &&
    preview.after.rMultiple === null && saved.rMultiple === null && saved.reviewStatus === 'unreviewed' &&
    preview.after.reviewStatus === saved.reviewStatus && saved.note === current.note, '保存和预览使用相同的结果与复盘规则')
}

const secondOrders = [
  'EURUSD,卖出,已成交,104,2026-12-02 15:40:00,0.5,1.086,-1',
  'EURUSD,买入,已成交,105,2026-12-02 15:50:00,0.5,1.0862,-1',
].join('\n')
const secondDeal = 'EURUSD,sell,0.5,1.0862,-6,903,"Wed, 02 Dec 2026 15:50:00 GMT",Stop Loss,'

function independentResults() {
  const report = readBrokerReports([deals + '\n' + secondDeal, orders + '\n' + secondOrders])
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
  const ambiguousOrders = orders.replace('15:11:27', '15:10:27') + '\n' +
    secondOrders.replace('15:40:00', '15:11:27')
  const report = readBrokerReports([deals + '\n' + secondDeal, ambiguousOrders])
  assert(report.results.length === 0 && report.unmatched.length > 0, '无法区分重叠开仓时不得按推测拆分')
}
