import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { buildDashboardStats } from '@/lib/dashboardStats'
import { buildWeeklyReviewTradeSelection } from '@/data/weeklyReviews'
import { buildPerformanceReport, performanceAnswer } from './tradePerformance'
import { assistantScopeKey, buildAssistantContext, type AssistantContext, type AssistantScope } from './conversationEvidence'
import { planAssistantQuestion } from './assistantQuestion'
import { answerAssistantQuestion } from './groundedAnswers'
import { useShortcutStore } from '@/store/shortcutStore'
import { assistantPageScope } from './pageScope'

const strategies = [
  { id: 'breakout', name: '导航1', icon: 'target', color: '#cccccc' },
  { id: 'scalp', name: '导航4', icon: 'target', color: '#cccccc' },
] as const
const names = new Map(strategies.map(strategy => [strategy.id, strategy.name]))
const row = (number: number, values: Partial<Trade> = {}) => ({
  id: String(number), ref: `TRD-${number}`, tradeKind: 'live', liveStageId: 'stage',
  symbol: 'BTCUSDT', size: 1, status: 'win', strategyId: 'scalp', side: 'long', session: 'New York',
  tags: [], mistakeTags: [], note: '', pnl: 10, rMultiple: 1, resultSource: 'imported', cashCurrency: 'USD',
  openedAt: '2026-12-02T10:00:00.000Z', closedAt: '2026-12-02T10:30:00.000Z',
  closedTradingDayKey: '2026-12-02', ...values,
} as Trade)
const currentWeek = { stageId: 'stage', weekStart: '2026-11-30', librarySession: 1 }
const scope = { kind: 'week', mode: 'weekly-trades', target: currentWeek, symbol: '' } as const
const noFacets = { strategyIds: [], sessions: [] }

function run(question: string, trades: Trade[], activeScope: AssistantScope = scope) {
  const plan = planAssistantQuestion({ question, currentWeek, scope: activeScope, strategies, symbolCatalog: ['EURUSD', 'BTCUSDT'],
    symbolsFor: () => ['EURUSD', 'BTCUSDT'], findRecord: ref => trades.find(trade => trade.ref === ref) })
  const context = buildAssistantContext(plan.scope, trades, '2026-12-05', 6, null, names, '', plan)!
  return { context, answer: answerAssistantQuestion(context, plan, true) }
}

export function testWorkbenchFollowsThePublishedFilterAcrossListAndBoard() {
  const list = { listPath: '/list', listSearch: '?period=this-week', orderedIds: ['1'], visibleIds: ['1', '2'],
    filter: { type: 'all' as const } }
  const base = { week: currentWeek, list, today: '2026-12-05', hideClosed: false }
  const journal = assistantPageScope({ ...base, location: { pathname: '/list', search: list.listSearch } })
  assert.equal(journal.kind, 'workbench')
  if (journal.kind !== 'workbench') return
  assert.equal(journal.label, '交易日志 · 本周')
  assert.deepEqual(journal.visibleIds, ['1', '2'])
  const board = assistantPageScope({ ...base, location: { pathname: '/board', search: list.listSearch } })
  assert.equal(assistantScopeKey(journal), assistantScopeKey(board))
  const listWithoutFilter = assistantPageScope({ ...base, location: { pathname: '/list', search: '' } })
  assert(listWithoutFilter.kind === 'workbench' && listWithoutFilter.visibleIds === null)
  assert.notEqual(assistantScopeKey(journal), assistantScopeKey(listWithoutFilter))
  assert.equal(assistantPageScope({ ...base, location: { pathname: '/trade/TRD-2', search: '' }, record: { id: '2' } }).kind, 'record')

  const trades = [row(1), row(2, { status: 'loss', pnl: -4, rMultiple: -0.4 }), row(3, { pnl: 99 })]
  const question = '本周纽约盘导航4的 BTC 胜率、净盈亏和平均 R'
  const result = run(question, trades, journal)
  assert.deepEqual(result.answer?.blocks[0].facts?.map(fact => fact.value), ['50%（1 胜 1 负 / 2 笔）', '+$6（2 笔）', '+0.3R（2 笔）'])
  assert.deepEqual(result.context.records.map(item => item.displayRef), ['TRD-1', 'TRD-2'])
  assert.equal(run('TRD-3 的仓位', trades, journal).answer?.blocks[0].title, '当前范围查不到指定记录')
  assert.equal(run('上周有多少条交易记录？', trades, journal).context.eligibleCount, 0)
}

export function testCaseWorkbenchCountsCasesAndKeepsOriginalTradeAsEvidence() {
  const original = row(1)
  const example = row(2, { ref: 'CAS-2', tradeKind: 'case', sourceTradeId: original.id })
  const caseScope: AssistantScope = { kind: 'workbench', mode: 'cases', librarySession: 1, key: 'examples', label: '案例库', visibleIds: [example.id] }
  const { context, answer } = run('当前范围有多少个案例？', [original, example], caseScope)
  assert.equal(answer?.blocks[0].title, '当前范围有 1 个案例')
  assert.equal(context.summary.type === 'workbench' && context.summary.usdNet, null)
  assert.equal(context.records[0].displayRef, example.ref)
  assert.equal(context.records[0].netUsd, 10)
  assert.equal(run('当前范围的净盈亏是多少？', [original, example], caseScope).answer?.blocks[0].title, '当前范围是案例库')
}

export function testStrategyRatesUseDashboardOutcomeRulesAndReportTies() {
  const trades = [row(1, { strategyId: 'breakout' }), row(2, { strategyId: 'breakout', status: 'breakeven', pnl: 0, rMultiple: 0 }),
    row(3), row(4, { status: 'loss', pnl: -10, rMultiple: -1 }), row(5, { status: 'missed', pnl: null })]
  const selection = buildWeeklyReviewTradeSelection(trades, currentWeek.weekStart, 6, '2026-12-05')
  const report = buildPerformanceReport(selection, 1, { dimension: 'strategy', metrics: ['winRate'], order: 'highest' }, noFacets, new Set(), names)
  const dashboard = buildDashboardStats(trades, [...strategies], selection.eligibleMetricIds, 6, selection.pnlIds)
  assert.deepEqual(report.groups.map(group => group.stats.winRate), dashboard.strategies.map(group => group.winRate))
  const answer = performanceAnswer({ performance: report, records: [] } as unknown as AssistantContext)
  assert.equal(answer?.blocks[0].title, '导航1、导航4并列最高')
  assert.match(answer?.blocks[0].facts?.[0].value ?? '', /50%（1 胜 0 负 1 保本 \/ 2 笔）/)
  assert.deepEqual(answer?.actions, [])
}

export function testCombinedFilterUsesCanonicalSelectionForEachMetricAndKeepsFullPrecision() {
  const trades = [row(1, { session: 'New York Open', pnl: 3.33, rMultiple: 1.2345 }),
    row(2, { session: undefined, tags: ['纽约收盘'], pnl: -2.12, status: 'loss', rMultiple: -0.225 }),
    row(3, { pnl: 11, cashCurrency: 'EUR', rMultiple: null, resultSource: 'pnl' }),
    row(4, { session: 'London', pnl: 500 }), row(5, { strategyId: 'breakout', pnl: 600 }),
    row(6, { symbol: 'EURUSD', pnl: 700 }), row(7, { status: 'missed', pnl: null, rMultiple: 4 }),
    row(8, { status: 'loss', pnl: null, rMultiple: null }),
    row(9, { pnl: 800, closedTradingDayKey: '2026-11-22' })]
  const { context, answer } = run('这周纽约盘导航4的BTC胜率、净盈亏和平均 R', trades)
  assert.deepEqual(context.performance?.groups[0].refs, ['TRD-1', 'TRD-2', 'TRD-3', 'TRD-8'])
  assert.deepEqual(answer?.blocks[0].facts?.map(fact => fact.value), ['66.67%（2 胜 1 负 / 3 笔）', '+$1.21（2 笔）', '+0.5R（2 笔）'])
  assert.equal(context.records.find(item => item.displayRef === 'TRD-1')?.r, 1.2345)
  assert.equal(context.records.find(item => item.displayRef === 'TRD-3')?.netUsd, null)
  assert.match(context.records.find(item => item.displayRef === 'TRD-3')?.journal?.recordedPnl ?? '', /€11|EUR.11/)
  assert.match(run('TRD-3 净盈亏是多少？', trades).answer?.blocks[0]?.facts?.[0]?.value ?? '', /€11|EUR.11/)
  const open = run('纽约开盘的胜率', trades)
  assert.deepEqual(open.context.performance?.groups[0].refs, ['TRD-1'])
  const empty = run('伦敦盘导航1胜率和净盈亏', trades)
  assert.match(empty.answer?.blocks[0].text ?? '', /没有可计入/)
}

export function testTradeMetadataAndMetricsBeyondEvidenceLimitCanBeRead() {
  const trades = Array.from({ length: 41 }, (_, index) => row(index + 1, { pnl: index === 40 ? 200 : 1 }))
  trades[0] = { ...trades[0], timeframe: 'H4', psychology: 'FOMO', narrative: 'Bearish', tags: ['无 IDM'], mistakeTags: ['操作失误'] }
  const metadata = run('TRD-1 的周期、心理状态、叙事、普通标签和错误标签', trades)
  assert.deepEqual(metadata.answer?.blocks[0].facts?.map(fact => fact.value), ['4H', '看跌', 'FOMO', '操作失误', '无 IDM'])
  const metrics = run('本周净盈亏和平均 R', trades)
  assert.equal(metrics.context.records.length, 36)
  assert.deepEqual(metrics.answer?.blocks[0].facts?.map(fact => fact.value), ['+$240（41 笔）', '+1.0R（41 笔）'])
}

export function testHistoricalSessionFollowUpUsesClosingDayAndKeepsPublishedListFilter() {
  const previous = {
    openedAt: '2026-11-20T10:00:00.000Z', closedAt: '2026-11-23T10:00:00.000Z', closedTradingDayKey: '2026-11-23',
  }
  const trades = [
    row(1, { ...previous, pnl: 80, session: 'New York Open' }),
    row(2, { ...previous, pnl: 35, session: 'London Open' }),
    row(3, { ...previous, pnl: 500, session: 'London Close' }),
    row(4, { pnl: 700, session: 'London' }),
    row(5, { ...previous, pnl: 900, session: 'London', liveStageId: 'other' }),
  ]
  const filtered: AssistantScope = {
    kind: 'workbench', mode: 'journal', label: '交易日志 · 已筛选', key: 'published-filter',
    visibleIds: ['1', '2', '4'], librarySession: 1,
  }
  for (const [activeScope, london] of [[scope, '+$535（2 笔）'], [filtered, '+$35（1 笔）']] as const) {
    const ask = (question: string, previous?: ReturnType<typeof planAssistantQuestion>) => {
      const plan = planAssistantQuestion({
        question, scope: activeScope, currentWeek, strategies, symbolCatalog: ['BTCUSDT'], symbolsFor: () => ['BTCUSDT'],
        findRecord: ref => trades.find(trade => trade.ref === ref), previous,
      })
      const context = buildAssistantContext(plan.scope, trades, '2026-12-05', 6, null, names, '', plan)!
      return { plan, answer: answerAssistantQuestion(context, plan, true) }
    }
    const first = ask('上周纽约盘的净盈亏是多少？')
    assert.equal(first.answer?.blocks[0].facts?.[0].value, '+$80（1 笔）')
    const follow = ask('那伦敦盘呢？', first.plan)
    assert.equal(follow.answer?.blocks[0].facts?.[0].value, london)
  }
}

export function testListContextPublishesSelectionWithoutChangingFilters() {
  const state = useShortcutStore.getState()
  const previous = state.listContext
  const context = {
    listPath: '/list', listSearch: '?tag=QA', filter: { type: 'all' as const },
    orderedIds: ['1', '2'], visibleIds: ['1', '2'],
  }
  try {
    state.setListContext(context)
    state.setListContext({ ...context, selectedIds: ['1'] })
    assert.deepEqual(useShortcutStore.getState().listContext?.selectedIds, ['1'])
    state.setListContext({ ...context, selectedIds: ['2'] })
    assert.deepEqual(useShortcutStore.getState().listContext?.selectedIds, ['2'])
    state.setListContext(context)
    assert.equal(useShortcutStore.getState().listContext?.selectedIds, undefined)
  } finally {
    state.setListContext(previous)
  }
}
