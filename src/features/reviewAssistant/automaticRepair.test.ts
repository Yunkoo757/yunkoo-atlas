import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { readOandaOpeningOrders, readBrokerReport, previewBrokerCorrection } from '@/lib/brokerReconciliation'
import { makeBrokerReportCsv } from '@/lib/fixtures/brokerReport'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import { snapshotToRuntimeState } from '@/storage/snapshotToRuntimeState'
import { getStorage } from '@/storage/provider'
import { useStore } from '@/store/useStore'
import { planAutomaticRepair } from './automaticRepair'
import type { RecordRepairField } from './recordRepairIntent'
import { planAssistantQuestion } from './assistantQuestion'
import { buildAssistantContext } from './conversationEvidence'
import { verifiedAutofill } from './verifiedAutofill'
import { saveRecordRepairs } from './recordRepair'

const openTime = '2026-12-02T12:00:00.000Z'
const closeTime = '2026-12-02T12:01:00.000Z'
const opening = { '记录类型': '订单历史', '品种': 'BROKER:BTCUSD', '订单编号': 'O1', '状态': '已成交',
  '时间（UTC）': openTime, '方向': '卖出', '成交数量': '0.2', '成交均价': '60000', '佣金': '-3', '止损价': '60300' }
const fixture = snapshotToRuntimeState(createFullPersistedSnapshotFixture())
const seeded: Trade = {
  ...fixture.trades.find(trade => trade.tradeKind === 'live')!,
  ref: 'TRD-1', symbol: 'BTCUSDT', side: 'short', status: 'loss', entry: 60000, size: .2, exit: 60307,
  openedAt: openTime, closedAt: closeTime, closedTradingDayKey: '2026-12-02',
  pnl: -67.4, rMultiple: -1.348, resultSource: 'imported', cashCurrency: 'USD', stopLoss: null, initialStopLoss: null,
  note: '<p><img src="journal-asset://chart"></p>',
  settlement: { source: 'oanda', symbol: 'BTCUSD', currency: 'USD', net: -67.4, gross: -61.4, commission: 6,
    executions: [
      { kind: 'open', id: 'O1', at: openTime, price: 60000, quantity: .2, commission: 3 },
      { kind: 'close', id: 'D1', at: closeTime, price: 60307, quantity: .2, commission: 3, reason: 'Stop Loss' },
    ] },
}
const orders = readOandaOpeningOrders(makeBrokerReportCsv([opening]))
function plan(trades: Trade[], active = trades, evidence = orders, field: RecordRepairField | 'all' = 'initialStop') {
  return planAutomaticRepair({ request: { librarySession: 93, rows: active.map(trade => ({ id: trade.id, gaps: [] })),
    ...(field === 'all' ? {} : { intent: { field, targetText: '' } }) },
    trades, strategies: fixture.strategies, orders: evidence, startHour: 6 })
}

export function testUsesAttachedOpeningOrderPriceInsteadOfStopFillOrTriggerColumn() {
  assert.equal(orders[0].attachedStopPrice, 60300)
  const draft = plan([seeded]).previews[0]
  assert.equal(draft.after.initialStopLoss, 60300)
  assert.equal(draft.after.stopLoss, 60300)
  assert.equal(draft.after.settlement?.executions[0].attachedStopPrice, 60300)
  assert.equal(draft.after.settlement?.executions[1].price, 60307)
  assert.equal(draft.after.rMultiple, seeded.rMultiple)
  assert.equal(draft.after.note, seeded.note)
  assert.match(draft.changes[0].source ?? '', /O1/)
  const local = plan([seeded], [seeded], [])
  assert.equal(local.previews.length, 0)
  assert.deepEqual(local.pending.find(gap => gap.field === '初始止损价')?.refs, ['TRD-1'])
  assert.deepEqual(local.stops[0], { ref: 'TRD-1', initial: null, proposed: null, needsEvidence: true, actual: 60307, hasClose: true,
    plannedDistance: null, actualDistance: 3070, unit: 'ticks' })
  assert.equal(readOandaOpeningOrders(makeBrokerReportCsv([{ ...opening, '止损价': '', '触发价': '60295' }])).length, 0)
}

export function testAmbiguousOrdersOrExistingValidPlansAreNotReplaced() {
  const wrongTime = { ...orders[0], at: closeTime }
  assert.match(plan([seeded], [seeded], [wrongTime]).pending.find(gap => gap.field === '初始止损价')?.detail ?? '', /不匹配/)
  assert.deepEqual(readOandaOpeningOrders(makeBrokerReportCsv([opening, opening])), [])
  const duplicatedTrade = { ...seeded, id: 'other', ref: 'TRD-2' }
  assert.equal(plan([seeded, duplicatedTrade]).previews.length, 0)
  const existing = { ...seeded, initialStopLoss: 60100, stopLoss: 60100 }
  assert.equal(plan([existing]).previews.length, 0)
}

export function testOandaPreviewRepairsBothMirroredFieldsAndKeepsTheBrokerFill() {
  const fx: Trade = { ...seeded, ref: 'TRD-TEST-366', symbol: 'EURUSD', entry: 1.08561,
    initialStopLoss: 44, stopLoss: 44, stopLossPips: 4.5,
    settlement: { ...seeded.settlement!, symbol: 'EURUSD', executions: [
      { ...seeded.settlement!.executions[0], price: 1.08561 },
      { ...seeded.settlement!.executions[1], price: 1.08608 },
    ] } }
  const evidence = [{ ...orders[0], symbol: 'EURUSD', price: 1.08561, attachedStopPrice: 1.08606 }]
  const pending = plan([fx], [fx], [])
  assert.equal(pending.previews.length, 0)
  assert.equal(pending.stops[0].plannedDistance, null)
  assert.equal(pending.stops[0].actualDistance, 47)
  assert.equal(pending.pending[0].acceptsOrderHistory, true)
  const result = plan([fx], [fx], evidence)
  const [preview] = result.previews
  assert.deepEqual(preview.changes, [
    { label: '初始止损价', before: '44', after: '1.08606', source: 'OANDA 开仓订单 O1' },
    { label: '记录止损价', before: '44', after: '1.08606', source: 'OANDA 开仓订单 O1' },
  ])
  assert.equal(preview.after.settlement, fx.settlement)
  assert.equal(preview.after.stopLossPips, fx.stopLossPips)
  assert.equal(preview.after.pnl, fx.pnl)
  assert.equal(preview.after.rMultiple, fx.rMultiple)
  assert.equal(fx.initialStopLoss, 44)
  const wrong = plan([fx], [fx], [{ ...evidence[0], attachedStopPrice: 1.08616 }])
  assert.equal(wrong.previews.length, 0)
  assert.match(wrong.pending[0].detail, /核对/)
}

export function testCompletesLocalFieldsBeforeOfferingSupplementalEvidence() {
  const opening = { ...seeded.settlement!.executions[0], attachedStopPrice: 60300 }
  const incomplete: Trade = { ...seeded, size: 0, openedAt: '2026-12-02', closedAt: null,
    settlement: { ...seeded.settlement!, source: 'ctrader', executions: [opening, seeded.settlement!.executions[1]] } }
  const result = plan([incomplete], [incomplete], [{ ...orders[0], attachedStopPrice: 60307 }], 'all')
  assert.deepEqual(result.previews[0].changes.map(change => change.label), ['登记仓位', '开仓时间', '平仓时间', '初始止损距离'])
  assert.equal(result.previews[0].after.initialStopLoss, null)
  assert.equal(result.stops[0].actual, 60307)
  assert.equal(result.pending.some(gap => gap.acceptsOrderHistory), false)

  const existingOanda = { ...incomplete, settlement: { ...incomplete.settlement!, source: 'oanda' as const } }
  assert.equal(plan([existingOanda], [existingOanda], [{ ...orders[0], attachedStopPrice: 60307 }])
    .previews[0].after.initialStopLoss, 60300)

  const unresolved = plan([{ ...incomplete, settlement: undefined }], undefined, [], 'all')
  assert.deepEqual(unresolved.pending.filter(gap => gap.field !== '复盘正文').map(gap => gap.field),
    ['初始止损距离', '登记仓位', '开仓时间', '平仓时间'])
  assert.equal(unresolved.pending.some(gap => gap.acceptsOrderHistory), false)
}

export function testFxStopPipsUseTheOpeningOrderAndKeepPriceAndExecutionSeparate() {
  const fx: Trade = { ...seeded, ref: 'TRD-365', symbol: 'EURUSD', entry: 1.08537, exit: 1.08587,
    initialStopLoss: 1.08583, stopLoss: 1.08583,
    settlement: { ...seeded.settlement!, symbol: 'EURUSD', executions: [
      { ...seeded.settlement!.executions[0], price: 1.08537, attachedStopPrice: 1.08583 },
      { ...seeded.settlement!.executions[1], price: 1.08587 },
    ] } }
  const result = plan([fx], [fx], [], 'stopPips')
  const draft = result.previews[0]
  assert.deepEqual(draft.changes.map(({label, before, after}) => ({label, before, after})), [
    { label: '初始止损距离', before: '未登记', after: '46 ticks' },
  ])
  assert.deepEqual(draft.after, { ...fx, stopLossPips: 4.6 })
  assert.equal(result.stops[0].actualDistance, 50)
  assert.equal(result.stops[0].plannedDistance, 46)
  assert.equal(result.stops[0].unit, 'ticks')
  assert.equal(plan([{ ...fx, stopLossPips: 12 }], undefined, [], 'stopPips').previews.length, 0)
  const fillsOnly: Trade = { ...fx, settlement: { ...fx.settlement!, executions: [
    { ...fx.settlement!.executions[0], attachedStopPrice: undefined }, fx.settlement!.executions[1],
  ] } }
  const pending = plan([fillsOnly], [fillsOnly], [], 'stopPips')
  assert.equal(pending.previews.length, 0)
  assert.equal(pending.stops[0].actualDistance, 50)
  assert.deepEqual(pending.pending.find(gap => gap.field === '初始止损距离')?.refs, ['TRD-365'])
  assert.equal(plan([seeded], [seeded], [], 'stopPips').previews.length, 0)
}

export function testOnlyVerifiedOpeningEvidenceAutofillsMissingJournalPips() {
  const trade: Trade = { ...seeded, id: 'local-eur', ref: 'TRD-368', symbol: 'EURUSD', entry: 1.08568, exit: 1.08603,
    initialStopLoss: 1.086, stopLoss: 1.086, settlement: { ...seeded.settlement!, symbol: 'EURUSD', executions: [
      { ...seeded.settlement!.executions[0], price: 1.08568, attachedStopPrice: 1.086 },
      { ...seeded.settlement!.executions[1], price: 1.08603 },
    ] } }
  const target = { librarySession: 93, stageId: fixture.currentLiveStageId, weekStart: '2026-11-30' }
  const evaluate = (record: Trade, question: string) => {
    const scope = { kind: 'record', tradeId: record.id, librarySession: 93 } as const
    const plan = planAssistantQuestion({ scope, currentWeek: target, question, symbolCatalog: ['EURUSD'],
      symbolsFor: () => ['EURUSD'], findRecord: ref => ref === record.ref ? record : undefined })
    const context = buildAssistantContext(plan.scope, [record], '2026-12-05', 6, undefined, new Map(), '', plan)!
    return verifiedAutofill(plan, context, { librarySession: 93, trades: [record], strategies: fixture.strategies, orders: [], startHour: 6 })
  }
  const question = '检查下这笔哪些信息没补全'
  assert.deepEqual(evaluate(trade, question)[0]?.after, { ...trade, stopLossPips: 3.2 })
  assert.deepEqual(evaluate(trade, question + '，只检查，别写入'), [])
  assert.deepEqual(evaluate(trade, '这笔止损点数改成 3.2 pips'), [])
  assert.deepEqual(evaluate({ ...trade, stopLossPips: 4 }, question), [])
  assert.deepEqual(evaluate({ ...trade, initialStopLoss: 17, stopLoss: 17 }, question), [])
  assert.deepEqual(evaluate({ ...trade, tradeKind: 'paper' }, question), [])
}

export function testBtcAutofillKeepsQuotePointsAndActualExecutionSeparate() {
  const record: Trade = { ...seeded, ref: 'TRD-370', entry: 60842.39, exit: 61053.08,
    initialStopLoss: 61046.59, stopLoss: 61046.59, settlement: { ...seeded.settlement!, executions: [
      { ...seeded.settlement!.executions[0], price: 60842.39, attachedStopPrice: 61046.59 },
      { ...seeded.settlement!.executions[1], price: 61053.08 },
    ] } }
  const plan = planAssistantQuestion({ scope: {kind:'record',tradeId:record.id,librarySession:93},
    currentWeek: { stageId:fixture.currentLiveStageId, weekStart:'2026-11-30', librarySession:93 },
    question: '止损点数能帮我录入一下吗', symbolCatalog: ['BTCUSDT'], symbolsFor: () => ['BTCUSDT'],
    findRecord: ref => ref === record.ref ? record : undefined })
  const context = buildAssistantContext(plan.scope, [record], '2026-12-05', 6, undefined, new Map(), '', plan)!
  const result = verifiedAutofill(plan, context, { librarySession: 93, trades: [record], strategies: fixture.strategies, orders: [], startHour: 6 })
  assert.deepEqual(result[0]?.after, { ...record, stopLossPoints: 204.2 })
  assert.equal(result[0]?.changes[0].after, '2042 ticks')
  assert.deepEqual(context.records[0].prices?.quoteStopPoints, { registered: null, planned: 204.2, actual: 210.69 })
  assert.deepEqual(verifiedAutofill(plan, context, { librarySession: 93, trades: [{ ...record, stopLossPips: 805 }],
    strategies: fixture.strategies, orders: [], startHour: 6 }), [])
}

export function testNormalReconciliationPreservesOpeningStopEvidenceForLaterUse() {
  const closing = { ...opening, '订单编号': 'O2', '时间（UTC）': closeTime, '方向': '买入', '成交均价': '60307', '止损价': '' }
  const deal = { '记录类型': '仓位历史', '品种': 'BTCUSD', '成交编号': 'D1', '时间（UTC）': closeTime,
    '已实现盈亏': '-61.40', '平仓数量': '0.2', '平仓价': '60307', '平仓方向': '卖出', '平仓原因': '止损' }
  const csv = makeBrokerReportCsv([opening, closing, deal])
  const report = readBrokerReport(csv)
  assert.deepEqual(readOandaOpeningOrders(csv), orders)
  assert.equal(report.results[0]?.settlement.executions[0].attachedStopPrice, 60300)
  const evidence = report.results[0]
  const preview = previewBrokerCorrection(seeded, evidence, 6)
  assert.deepEqual(preview.fields, ['executions'])
  assert.deepEqual(preview.executionChanges, [{
    action: 'updated', execution: { kind: 'open', id: 'O1' },
    fields: [{ field: 'attachedStopPrice', before: null, after: 60300 }],
  }])
  assert.equal(preview.after.initialStopLoss, null)
  assert.equal(plan([preview.after], [preview.after], []).previews[0]?.after.initialStopLoss, 60300)
}

export async function testBatchSaveRechecksAllRowsBeforeWritingAnything() {
  const second = { ...seeded, id: 'other', ref: 'TRD-2', entry: 60000, stopLoss: 805, initialStopLoss: 805,
    settlement: { ...seeded.settlement!, executions: seeded.settlement!.executions.map((fill, index) =>
      index === 0 ? { ...fill, id: 'O2' } : { ...fill, id: 'D2' }) } } as Trade
  const previews = plan([seeded, second], [seeded, second], [orders[0], { ...orders[0], id: 'O2' }]).previews
  assert.equal(previews.length, 2)
  const saved = useStore.getState()
  useStore.setState({ ...fixture, trades: [seeded, { ...second, timeframe: '1H' }], librarySession: 93 })
  const storage = getStorage()
  const originalSave = storage.saveSnapshot
  let writes = 0
  storage.saveSnapshot = async () => { writes++ }
  try {
    await assert.rejects(saveRecordRepairs(previews), /已变化/)
    assert.equal(writes, 0)
    useStore.setState({ trades: [seeded, second] })
    await saveRecordRepairs(previews)
    assert.equal(writes, 1)
    assert.deepEqual(useStore.getState().trades.map(trade => trade.initialStopLoss), [60300, 60300])
    assert.equal(useStore.getState().undo(), true)
    assert.deepEqual(useStore.getState().trades.map(trade => trade.initialStopLoss), [null, 805])
  } finally {
    storage.saveSnapshot = originalSave
    useStore.setState(saved,true)
  }
}
