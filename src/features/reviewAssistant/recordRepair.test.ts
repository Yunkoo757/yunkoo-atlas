import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import { getStorage } from '@/storage/provider'
import { snapshotToRuntimeState } from '@/storage/snapshotToRuntimeState'
import type { PersistedSnapshot } from '@/storage/types'
import { useStore } from '@/store/useStore'
import { planAssistantQuestion } from './assistantQuestion'
import { planRecordRepair, saveRecordRepair } from './recordRepair'
import { parseRecordRepair } from './recordRepairIntent'

const fixture = snapshotToRuntimeState(createFullPersistedSnapshotFixture())
const base = {
  ...fixture.trades.find(trade => trade.tradeKind === 'live')!, ref: 'TRD-362', symbol: 'BTCUSDT',
  entry: 60_033.33, stopLoss: 805, initialStopLoss: 805, side: 'short', status: 'win',
  pnl: 227.88, rMultiple: 4.56, resultSource: 'imported',
} as Trade

export function testRepairRequestsKeepThePreviousScopeAndTreatNoteAsLiteralText() {
  const currentWeek = { weekStart: '2026-11-30', stageId: 's', librarySession: 4 }
  const input = { currentWeek, scope: { kind: 'week', mode: 'weekly-trades', target: currentWeek, symbol: '' } as const,
    symbolCatalog: ['BTCUSDT', 'EURUSD'], symbolsFor: () => ['BTCUSDT', 'EURUSD'],
    findRecord: (ref: string) => ref === base.ref ? base : undefined }
  const audit = planAssistantQuestion({ ...input, question: '有btc的案例信息没补全的吗' })
  assert.equal(audit.topic.kind, 'readiness')
  const repair = planAssistantQuestion({ ...input, question: '你能直接帮我补齐吗', previous: audit })
  assert.equal(repair.topic.kind, 'repair')
  assert.deepEqual(repair.symbols, ['BTCUSDT'])
  const fromRecord = planAssistantQuestion({ ...input,
    scope: { kind: 'record', tradeId: base.id, librarySession: 4 },
    question: '帮我通过已有信息自动补录', previous: audit, openedRef: base.ref })
  assert.equal(fromRecord.scope.kind, 'week')
  assert.deepEqual(fromRecord.symbols, ['BTCUSDT'])
  const singleRecord = planAssistantQuestion({ ...input,
    question: '帮我自动补录这笔', previous: audit, openedRef: base.ref })
  assert.equal(singleRecord.scope.kind, 'record')
  const note = planAssistantQuestion({ ...input, question: '帮我为 TRD-362 补写复盘：对比 TRD-365 的止损，待看截图原计划。' })
  assert.deepEqual(note.refs, ['TRD-362'])
  assert.equal(note.topic.kind === 'repair' && note.topic.intent.value, '对比 TRD-365 的止损，待看截图原计划。')
  assert.equal(parseRecordRepair('本周有哪些交易需要补齐记录'), undefined)
}

export function testConversationalRepairRequestsOpenTheSelectedRecordPreview() {
  const currentWeek = { weekStart: '2026-11-30', stageId: 's', librarySession: 4 }
  const record = { ...base, ref: 'TRD-365', symbol: 'EURUSD' }
  const input = { currentWeek, scope: { kind: 'record', tradeId: record.id, librarySession: 4 } as const,
    symbolCatalog: ['BTCUSDT', 'EURUSD'], symbolsFor: () => ['BTCUSDT', 'EURUSD'],
    findRecord: (ref: string) => ref === record.ref ? record : undefined }
  const previous = planAssistantQuestion({ ...input, question: '本周 BTC 哪些记录有缺项？' })
  assert.equal(previous.scope.kind, 'week')
  for (const [question, field] of [
    ['止损能补进去么', 'stopPips'],
    ['止损能补吗', 'stopPips'],
    ['止损价补一下', 'initialStop'],
    ['把这笔止损补进去', 'stopPips'],
    ['止损点数可以补进去吗', 'stopPips'],
    ['能把这笔止损价补上吗', 'initialStop'],
    ['交易时段可以填进去吗', 'session'],
    ['帮我把仓位补一下', 'position'],
    ['复盘正文可以补到日志吗', 'note'],
  ] as const) {
    const plan = planAssistantQuestion({ ...input, previous, question })
    assert.deepEqual(plan.scope, input.scope, question)
    assert.equal(plan.topic.kind, 'repair', question)
    assert.equal(plan.topic.intent.field, field, question)
    assert.equal(plan.topic.intent.value, undefined, question)
  }
  const weekly = planAssistantQuestion({ ...input, question: '本周 BTC 止损能补进去吗' })
  assert.equal(weekly.scope.kind, 'week')
  assert.deepEqual(weekly.symbols, ['BTCUSDT'])
  assert.equal(parseRecordRepair('把这笔止损改成 1.08583')?.value, '1.08583')
  assert.equal(parseRecordRepair('把这笔止损改成 4.6 pips')?.field, 'stopPips')
  for (const question of ['止损已经补进去了吗', '不用帮我补录止损', '怎么补止损比较好', '实际止损成交价能补进去吗']) {
    assert.equal(parseRecordRepair(question), undefined, question)
  }
}

export function testRepairPreviewShowsInitialAndMirroredStopAndKeepsBrokerFacts() {
  const preview = planRecordRepair(base, 1, 'initialStop', '61,020.75', fixture.strategies)
  assert.deepEqual(preview.changes.map(change => change.label), ['初始止损价', '登记止损价'])
  assert.equal(preview.after.stopLoss, 61020.75)
  assert.equal(preview.after.rMultiple, 4.56)
  assert.equal(preview.after.pnl, 227.88)
  assert.equal(preview.after.settlement, base.settlement)
  assert.throws(() => planRecordRepair(base, 1, 'initialStop', '59000', fixture.strategies), /高于登记入场价/)
  const priceBased = { ...base, resultSource: 'price', exit: 59500, initialStopLoss: 60300, stopLoss: 60200, pnl: null } as Trade
  const priced = planRecordRepair(priceBased, 1, 'initialStop', '60500', fixture.strategies)
  assert.equal(priced.after.stopLoss, 60200)
  assert(priced.changes.some(change => change.label === 'R 倍数'))
  const fx = { ...base, symbol: 'EURUSD' }
  const points = planRecordRepair(fx, 1, 'stopPips', '4.6 pips', fixture.strategies)
  assert.deepEqual(points.changes, [{ label: '止损点数', before: '未登记', after: '4.6 pips' }])
  assert.deepEqual(points.after, { ...fx, stopLossPips: 4.6 })
  const btc = planRecordRepair(base, 1, 'stopPips', '204.2 点', fixture.strategies)
  assert.deepEqual(btc.after, { ...base, stopLossPoints: 204.2 })
}

export function testRepairProtectsExistingScreenshotsAndTreatsUserTextAsPlainText() {
  const trade = { ...base, note: '<p>旧记录</p><img src="journal-asset://chart">' } as Trade
  const draft = planRecordRepair(trade, 1, 'note', '当时看了结构\nA < B & C', fixture.strategies)
  assert.equal(draft.after.note, trade.note + '\n<p>当时看了结构<br>A &lt; B &amp; C</p>')
  assert.equal(draft.noteAddition, '当时看了结构\nA < B & C')
}

export async function testSavingRepairRejectsStaleRecordAndAddsUndoOnlyAfterPersisting() {
  const saved = useStore.getState()
  useStore.setState({ ...fixture, trades: [base, ...fixture.trades.filter(trade => trade.id !== base.id)], librarySession: 72,
    undoStack: [], redoStack: [] })
  const storage = getStorage()
  const originalSave = storage.saveSnapshot
  const writes: PersistedSnapshot[] = []
  storage.saveSnapshot = async snapshot => { writes.push(snapshot) }
  try {
    const preview = planRecordRepair(base, 72, 'initialStop', '61000', fixture.strategies)
    const newer = { ...base, timeframe: '1H' }
    useStore.setState(state => ({ trades: state.trades.map(trade => trade.id === base.id ? newer : trade) }))
    await assert.rejects(saveRecordRepair(preview), /已变化/)
    assert.equal(writes.length, 0)
    const replacement = planRecordRepair(newer, 72, 'initialStop', '61000', fixture.strategies)
    await saveRecordRepair(replacement)
    assert.equal(writes.at(-1)?.trades.find(trade => trade.id === base.id)?.initialStopLoss, 61000)
    assert.equal(useStore.getState().trades.find(trade => trade.id === base.id)?.timeframe, '1H')
    assert.equal(useStore.getState().undoStack.at(-1)?.label, '助手补录与修正')
    assert.equal(useStore.getState().undo(), true)
    assert.equal(useStore.getState().trades.find(trade => trade.id === base.id)?.initialStopLoss, 805)
  } finally {
    storage.saveSnapshot = originalSave
    useStore.setState(saved,true)
  }
}

export function testAnalyticalSentenceWithColonDoesNotTriggerRepairIntent() {
  assert.equal(parseRecordRepair('分析一下为什么这笔止损需要修改：当时看到假突破'), undefined)
  assert.equal(parseRecordRepair('诊断一下为什么这单仓位要调整：情绪偏急'), undefined)
}
