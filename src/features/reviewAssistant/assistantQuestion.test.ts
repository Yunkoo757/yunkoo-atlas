import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { planAssistantQuestion } from './assistantQuestion'
import type { AssistantScope } from './conversationEvidence'

const currentWeek = { weekStart: '2026-11-30', stageId: 'stage', librarySession: 1 }
const selected: AssistantScope = { kind: 'week', mode: 'weekly-trades', target: currentWeek, symbol: 'EURUSD' }
const record = { kind: 'record', tradeId: '368', librarySession: 1 } satisfies AssistantScope
const symbols = ['BTCUSD', 'BTCUSDT', 'EURUSD', 'ETHUSDT']

function plan(question: string, overrides: Partial<Parameters<typeof planAssistantQuestion>[0]> = {}) {
  return planAssistantQuestion({ question, scope: selected, currentWeek, symbolCatalog: symbols,
    symbolsFor: target => target.weekStart === currentWeek.weekStart ? ['BTCUSDT', 'EURUSD'] : ['EURUSD'],
    findRecord: ref => ref === 'TRD-368' ? { ref, id: record.tradeId } as Trade : undefined, ...overrides })
}

export function testMetricAndScopeWinOverPreviouslyOpenedTrade() {
  for (const question of ['本周btc的平均止损点数多少啊', '这周的比特币止损距离均值', '这个礼拜ＢＴＣ实际止损一般多少点']) {
    const result = plan(question, { scope: record, openedRef: 'TRD-368' })
    assert.equal(result.scope.kind, 'week', question)
    assert.deepEqual(result.symbols, ['BTCUSDT'], question)
    assert.deepEqual(result.topic, { kind: 'average', metric: 'stop' }, question)
    assert.deepEqual(result.refs, [])
  }
}

export function testFollowUpsCarryOnlyTheRelevantScopeAndMetric() {
  const first = plan('本周 BTC 平均实际止损点数？')
  const planned = plan('那计划的呢？', { previous: first })
  assert.deepEqual(planned.topic, { kind: 'average', metric: 'plannedStop' })
  assert.deepEqual(planned.symbols, ['BTCUSDT'])
  const fees = plan('那上周的手续费呢？', { previous: planned })
  assert.deepEqual(fees.topic, { kind: 'average', metric: 'commission' })
  assert.deepEqual(fees.symbols, ['BTCUSDT'])
  assert.equal(fees.scope.kind === 'week' && fees.scope.target.weekStart, '2026-11-23')
  const switched = plan('那 EURUSD 呢？', { previous: fees })
  assert.deepEqual(switched.topic, fees.topic)
  assert.deepEqual(switched.symbols, ['EURUSD'])
  assert.equal(switched.scope.kind === 'week' && switched.scope.target.weekStart, '2026-11-23')
  const everything = plan('那全部品种呢？', { previous: switched, openedRef: 'TRD-368' })
  assert.deepEqual(everything.topic, fees.topic)
  assert.deepEqual(everything.symbols, [])
  assert.deepEqual(everything.refs, [])
  const audit = plan('哪些没有登记交易时段？', { previous: planned })
  assert.deepEqual(audit.topic, { kind: 'readiness', filter: 'session' })
  assert.deepEqual(audit.symbols, ['EURUSD'])
  assert.deepEqual(plan('本周有哪些交易没登记止损呢？', { previous: first }).symbols, ['EURUSD'])
}

export function testFieldAuditsAndGeneralReviewsHaveSeparateIntent() {
  assert.deepEqual(plan('本周的11笔交易哪个没有登记止损', { openedRef: 'TRD-368' }).topic,
    { kind: 'stop-registration', field: 'registered' })
  assert.deepEqual(plan('哪些只有截图，哪些漏了开仓时间和止损？').topic, { kind: 'readiness', filter: 'all' })
  assert.deepEqual(plan('这周做得怎么样，看看整体交易情况').topic, { kind: 'diagnosis' })
  assert.equal(plan('帮我看看本周净盈亏和平均 R').topic.kind, 'performance')
  assert.equal(plan('为什么这些交易没登记止损？').topic.kind, 'general')
  const single = plan('这笔有哪些字段漏填？', { openedRef: 'TRD-368' })
  assert.deepEqual(single.scope, record)
  assert.deepEqual(single.topic, { kind: 'readiness', filter: 'all' })
}

export function testExplicitInstrumentDoesNotFallBackToAnUnrelatedSelection() {
  assert.deepEqual(plan('SOLUSDT 的平均 R 呢？').symbols, ['SOLUSDT'])
  assert.deepEqual(plan('BTCUSD 的平均止损点数').symbols, ['BTCUSD'])
  assert.deepEqual(plan('对比 BTC 和 EURUSD 平均止损距离').symbols, ['BTCUSDT', 'EURUSD'])
  const reentry = plan('刚才这笔重进间隔多久？', { openedRef: 'TRD-368' })
  assert.deepEqual(reentry.scope, record)
  assert.deepEqual(reentry.refs, ['TRD-368'])
}

export function testPositionQuestionsAndCorrectionsResolveToQuantityInsteadOfRisk() {
  const first = plan('平均仓位大小多少', { openedRef: 'TRD-368' })
  assert.deepEqual(first.topic, { kind: 'average', metric: 'recordedSize' })
  assert.deepEqual(first.refs, [])
  const corrected = plan('我登记了btc的仓位啊', { previous: first })
  assert.deepEqual(corrected.topic, first.topic)
  assert.deepEqual(corrected.symbols, ['BTCUSDT'])
  const filled = plan('那实际成交的呢？', { previous: corrected })
  assert.deepEqual(filled.topic, { kind: 'average', metric: 'openedSize' })
  assert.deepEqual(filled.symbols, ['BTCUSDT'])
  assert.deepEqual(plan('这笔仓位多少', { openedRef: 'TRD-368' }).topic, { kind: 'position', metric: 'recordedSize' })
  assert.deepEqual(plan('平均开仓计划风险是多少？').topic, { kind: 'average', metric: 'riskUsd' })
}

export function testWinRateRoutesUseStoredStrategiesAndSessionAliases() {
  const strategies = [{ id: 'first', name: '导航1' }, { id: 'fourth', name: '导航4' }]
  const ranking = plan('这周的交易我的几个策略哪个策略的胜率最高', { strategies })
  assert.deepEqual(ranking.topic, { kind: 'performance', request: { dimension: 'strategy', metrics: ['winRate'], order: 'highest' } })
  const ny = plan('那纽约盘的胜率咋样呢本周的', { previous: ranking, strategies })
  assert.deepEqual(ny.topic, { kind: 'performance', request: { dimension: 'session', metrics: ['winRate'], order: undefined } })
  assert.deepEqual(ny.facets.sessions, ['纽约盘'])
  assert.deepEqual(plan('那伦敦开盘呢？', { previous: ny, strategies }).facets.sessions, ['伦敦开盘'])
  assert.deepEqual(plan('导航 4 的胜率', { strategies }).topic,
    { kind: 'performance', request: { dimension: 'strategy', metrics: ['winRate'], order: undefined } })
  assert.deepEqual(plan('纽约盘里哪个策略的胜率最高？', { strategies }).topic,
    { kind: 'performance', request: { dimension: 'strategy', metrics: ['winRate'], order: 'highest' } })
}

export function testCombinedPerformanceKeepsEachDimensionAcrossMetricAndFilterFollowUps() {
  const strategies = [{ id: 'first', name: '导航1' }, { id: 'fourth', name: '导航4' }]
  const initial = plan('本周纽约盘、导航4的 EURUSD 胜率、净盈亏和平均 R', { strategies })
  assert.deepEqual(initial.topic, { kind: 'performance', request: {
    dimension: 'strategy', metrics: ['winRate', 'netUsd', 'averageR'], order: undefined,
  } })
  assert.deepEqual(initial.facets, { strategyIds: ['fourth'], sessions: ['纽约盘'] })
  assert.deepEqual(initial.symbols, ['EURUSD'])
  const byMetric = plan('那净盈亏呢？', { strategies, previous: initial })
  assert.deepEqual(byMetric.topic, { kind: 'performance', request: { dimension: 'strategy', metrics: ['netUsd'], order: undefined } })
  const bySymbol = plan('那 BTC 呢？', { strategies, previous: initial })
  assert.deepEqual(bySymbol.facets, initial.facets)
  assert.deepEqual(bySymbol.symbols, ['BTCUSDT'])
  assert.deepEqual(bySymbol.topic, initial.topic)
  const acrossSessions = plan('那全部时段呢？', { strategies, previous: initial })
  assert.deepEqual(acrossSessions.facets, { strategyIds: ['fourth'], sessions: [] })
  assert.deepEqual(plan('本周净盈亏呢？', { strategies, previous: initial }).facets, { strategyIds: [], sessions: [] })
}

export function testPreviousWeekSessionFollowUpKeepsDateForWeeklyAndWorkbench() {
  const historical = { ...selected, target: { ...currentWeek, stageId: 'previous-stage' } }
  const workbench: AssistantScope = { kind: 'workbench', mode: 'journal', key: 'filtered', label: '筛选交易', visibleIds: ['t1', 't2'], librarySession: 1 }
  for (const scope of [historical, workbench]) {
    const first = plan('上周纽约盘的净盈亏是多少？', { scope })
    const second = plan('那伦敦盘呢？', { scope, previous: first })
    assert.deepEqual(second.facets.sessions, ['伦敦盘'])
    assert.equal(second.topic.kind, 'performance')
    assert.deepEqual(second.topic.kind === 'performance' && second.topic.request.metrics, ['netUsd'])
    if (second.scope.kind === 'week') {
      assert.equal(second.scope.target.stageId, 'previous-stage')
      assert.equal(second.scope.target.weekStart, '2026-11-23')
    } else {
      assert.equal(second.workbenchWeek, '2026-11-23')
      assert.deepEqual(second.scope.kind === 'workbench' && second.scope.visibleIds, ['t1', 't2'])
    }
  }
}

export function testStopInspectionHasNoRepairIntentAndDistinguishesPriceFromDistance() {
  assert.deepEqual(plan('只看这几笔缺不缺止损点数').topic, { kind: 'stop-registration', field: 'pips' })
  assert.deepEqual(plan('只看这几笔缺不缺初始止损价').topic, { kind: 'stop-registration', field: 'initial' })
  const fill = plan('把这几笔缺的止损点数补上')
  assert.equal(fill.topic.kind === 'repair' && fill.topic.intent.field, 'stopPips')
}

export function testFollowupReusesSelectedPopulationInsideTheSameVisibleList() {
  const scope = { kind: 'workbench', key: 'list', mode: 'journal', label: '交易日志', librarySession: 1,
    visibleIds: ['a','b','c'] } satisfies AssistantScope
  const previous = plan('勾选交易的净盈亏', { scope: { ...scope, selectedSubset: true, visibleIds: ['a','b'] } })
  const follow = plan('那按品种呢？', { scope: { ...scope, visibleIds: ['b','c'] }, previous })
  assert.deepEqual(follow.topic, { kind: 'performance', request: { metrics: ['netUsd'], dimension: 'symbol', order: undefined } })
  assert(follow.scope.kind === 'workbench')
  assert.deepEqual(follow.scope.visibleIds, ['b'])
  for (const next of [{...scope, key:'other'}, {...scope, librarySession:2}]) {
    assert.deepEqual(plan('那按品种呢？', { scope: next, previous }).scope, next)
  }
  assert.deepEqual(plan('那全部记录的胜率呢？', { scope, previous }).scope, scope)
}
