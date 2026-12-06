import assert from 'node:assert/strict'
import type { QuickNote } from '@/data/quickNotes'
import type { Strategy } from '@/data/strategies'
import type { Trade } from '@/data/trades'
import type { WeeklyReview } from '@/data/weeklyReviews'
import { sanitizeAgentMessages } from '../../../electron/reviewAssistant/deepseek'
import { planAssistantQuestion } from './assistantQuestion'
import { planMissingReviewTag, planNamedAssistantOperation, planRecordOperations, missingPlannedOperations } from './assistantBatchIntent'
import { useStore } from '@/store/useStore'
import { executeAssistantTool, type ToolExecutionEnv, type ToolExecutionSideEffects } from './assistantTools'
import { executeAgentActionPlan, undoAgentActionPlan, type AgentActionItem, type AgentActionPayload } from './agentActionPlan'
import { runReviewAgentLoop } from './agentLoop'
import { buildAssistantContext, type AssistantContext } from './conversationEvidence'
import { resolveAssistantDestination } from './assistantNavigation'
import { buildManualReviewAnswer, requestedManualReview } from './manualReviewEvidence'
import type { RichReviewAnswer } from './agentContracts'

const strategies: Strategy[] = [
  { id: 's1', name: '导航1', icon: 'target', color: '#5e6ad2' },
  { id: 's4', name: '导航4', icon: 'target', color: '#5e6ad2' },
]

function makeTrade(n: number, overrides: Partial<Trade> = {}): Trade {
  return {
    id: `t-${n}`,
    ref: `TRD-${n}`,
    tradeKind: 'live',
    liveStageId: 'stage-1',
    symbol: n % 2 === 0 ? 'EURUSD' : 'BTCUSDT',
    side: n % 2 === 0 ? 'long' : 'short',
    status: n % 3 === 0 ? 'loss' : 'win',
    strategyId: n % 2 === 0 ? 's1' : 's4',
    session: n % 2 === 0 ? 'London' : 'New York',
    entry: 1.1,
    exit: 1.11,
    size: 1,
    pnl: n % 3 === 0 ? -50 : 120,
    rMultiple: n % 3 === 0 ? -1 : 2,
    resultSource: 'imported',
    cashCurrency: 'USD',
    openedAt: '2026-12-02T10:00:00.000Z',
    closedAt: '2026-12-02T10:30:00.000Z',
    closedTradingDayKey: '2026-12-02',
    tags: [],
    mistakeTags: n % 3 === 0 ? ['提前进场'] : [],
    note: n === 1 ? '<p>结构确认入场</p><img src="journal-asset://img-1">' : '',
    ...overrides,
  } as Trade
}

const trades: Trade[] = [
  ...Array.from({ length: 42 }, (_, i) => makeTrade(i + 1)),
  makeTrade(901, {
    id: 'c-1',
    ref: 'CAS-1',
    tradeKind: 'case',
    symbol: 'EURUSD',
    strategyId: 's1',
    mistakeTags: ['提前进场'],
    note: '<p>标准案例：等待无 IDM 扫流动性后再进场</p>',
  }),
]

const weeklyReviews: WeeklyReview[] = [{
  id: 'wr-1',
  liveStageId: 'stage-1',
  weekStart: '2026-11-23',
  status: 'completed',
  commitmentText: '连亏 2 笔后当日停做，且每笔平仓后补写复盘正文',
  commitmentCriteria: '停做后新增开仓为 0，空白正文为 0',
  contentHtml: '<p>上周执行偏急</p>',
  createdAt: '2026-11-29T12:00:00.000Z',
  updatedAt: '2026-11-29T12:00:00.000Z',
} as unknown as WeeklyReview]

const quickNotes: QuickNote[] = [{
  id: 'qn-1',
  title: '纽约开盘观察',
  titleMode: 'manual',
  contentHtml: '<p>伦敦尾盘扫流动性后等 M15 确认</p>',
  pinned: true,
  createdAt: '2026-12-04T08:00:00.000Z',
  updatedAt: '2026-12-04T08:00:00.000Z',
}]

const env: ToolExecutionEnv = {
  trades,
  strategies,
  weeklyReviews,
  quickNotes,
  backtestProjects: [],
  tagPresets: ['顺势', '流动性扫荡'],
  mistakeTagPresets: ['提前进场', '扛单'],
  selectedIds: ['t-1', 't-2'],
  librarySession: 7,
  stageId: 'stage-1',
  currentTradingDayKey: '2026-12-05',
  startHour: 6,
  legacyCurrency: null,
}

function emptySideEffects(): ToolExecutionSideEffects {
  return { charts: [], actionItems: [], referencedTrades: [] }
}

export function testToolsQueryBeyond36ComputeChartsVerifyCommitmentsAndProposeDrafts() {
  const effects = emptySideEffects()

  const queried = JSON.parse(executeAssistantTool('query_trades', JSON.stringify({ status: 'closed', limit: 40 }), env, effects))
  assert.equal(queried.totalMatched, 42)
  assert.equal(queried.returned, 40)

  const selected = JSON.parse(executeAssistantTool('query_trades', JSON.stringify({ selectedOnly: true }), env, effects))
  assert.equal(selected.totalMatched, 2)
  assert.deepEqual(selected.trades.map((t: { ref: string }) => t.ref).sort(), ['TRD-1', 'TRD-2'])

  const metrics = JSON.parse(executeAssistantTool('compute_metrics', JSON.stringify({ groupBy: 'strategy' }), env, effects))
  assert.equal(metrics.overall.closed, 42)
  assert.equal(metrics.groups.length, 2)
  assert.equal(effects.charts.length, 1)
  assert.equal(effects.charts[0].dimension, 'strategy')

  const detail = JSON.parse(executeAssistantTool('get_trade_detail', JSON.stringify({ ref: 'TRD-1' }), env, effects))
  assert.equal(detail.imageCount, 1)
  assert.match(detail.noteText, /结构确认入场/)

  const reviews = JSON.parse(executeAssistantTool('get_weekly_reviews', JSON.stringify({ limit: 4 }), env, effects))
  assert.equal(reviews.reviews.length, 1)
  assert.equal(reviews.reviews[0].nextWeekVerification.closed, 42)

  const cases = JSON.parse(executeAssistantTool('find_similar_cases', JSON.stringify({ symbol: 'EURUSD', keyword: '提前进场' }), env, effects))
  assert.equal(cases.matchedCases[0].ref, 'CAS-1')

  const notes = JSON.parse(executeAssistantTool('query_quick_notes', JSON.stringify({ keyword: '流动性' }), env, effects))
  assert.equal(notes.notes.length, 1)
  assert.equal(notes.notes[0].title, '纽约开盘观察')

  const meta = JSON.parse(executeAssistantTool('inspect_tags_and_backtests', JSON.stringify({}), env, effects))
  assert(meta.tagPresets.includes('顺势'))
  assert(meta.mistakeTagPresets.includes('提前进场'))

  const route = JSON.parse(executeAssistantTool('control_workspace', JSON.stringify({
    label: '查看亏损单', target: 'trades', status: 'loss', strategyName: '导航1', period: 'this-week',
  }), env, effects))
  const ref = effects.navigation!.find(item => item.token === route.reference)!
  const href = resolveAssistantDestination(ref.destination, env)!.href!
  assert.equal(href.split('?')[0], '/list')
  assert.deepEqual(Object.fromEntries(new URLSearchParams(href.split('?')[1])), {
    status: 'loss', strategyId: 's1', period: 'this-week',
  })

  // Self-correction hint when strategy name doesn't exist
  const badStrat = JSON.parse(executeAssistantTool('plan_update_trades', JSON.stringify({
    refs: ['TRD-1'],
    strategyName: '不存在的策略',
  }), env, effects))
  assert.match(badStrat.error, /未找到名为/)
  assert.deepEqual(badStrat.availableStrategies, ['导航1', '导航4'])

  // Plan multiple mutations
  const upd = JSON.parse(executeAssistantTool('plan_update_trades', JSON.stringify({
    refs: ['TRD-1', 'TRD-2'],
    addTags: ['顺势'],
    starred: true,
  }), env, effects))
  assert.equal(upd.ok, true)

  const created = JSON.parse(executeAssistantTool('plan_create_trade', JSON.stringify({
    symbol: 'xauusd',
    side: 'long',
    status: 'missed',
    strategyName: '导航1',
    missReason: 'hesitation',
  }), env, effects))
  assert.equal(created.ok, true)

  const wr = JSON.parse(executeAssistantTool('plan_fill_weekly_review', JSON.stringify({
    weekStart: '2026-12-01',
    commitmentText: '伦敦盘前 15 分钟不做逆势单',
    commitmentCriteria: '逆势单笔数为 0',
  }), env, effects))
  assert.equal(wr.ok, true)

  const qn = JSON.parse(executeAssistantTool('plan_create_quick_note', JSON.stringify({
    title: '盘后反思',
    contentMarkdown: '- 保持耐心',
    pinned: true,
  }), env, effects))
  assert.equal(qn.ok, true)

  const trash = JSON.parse(executeAssistantTool('plan_move_to_trash', JSON.stringify({
    refs: ['TRD-3'],
    reason: '重复录入',
  }), env, effects))
  assert.equal(trash.ok, true)

  const pb = JSON.parse(executeAssistantTool('plan_update_playbook', JSON.stringify({
    mode: 'append',
    content: '- 纽约盘连亏 2 笔立即离场',
  }), env, effects))
  assert.equal(pb.ok, true)

  assert.equal(effects.actionItems.length, 6)
  assert.equal(effects.actionItems[0].risk, 'L1')
  assert.equal(effects.actionItems[1].risk, 'L2')
  assert.equal(effects.actionItems[4].risk, 'L2')
}

export async function testExecuteAndUndoAgentActionPlanRestoresStoreState() {
  const prevSnapshot = useStore.getState()
  const activeStageId = prevSnapshot.currentLiveStageId
  const widenedStages = prevSnapshot.liveStages.map(stage =>
    stage.id === activeStageId ? { ...stage, startsOn: '2026-01-01' } : stage,
  )
  const seededTrades = [
    makeTrade(1, { liveStageId: activeStageId, tags: ['系统内正常亏损', 'no idm A'] }),
    makeTrade(2, { liveStageId: activeStageId, tags: ['系统内正常亏损'] }),
  ]
  const localEnv: ToolExecutionEnv = {
    ...env,
    trades: seededTrades,
    tagPresets: ['顺势', '系统内正常亏损', 'no idm A'],
    stageId: activeStageId,
  }
  useStore.setState({
    librarySession: 7,
    liveStages: widenedStages,
    trades: seededTrades,
    tagPresets: ['顺势', '系统内正常亏损', 'no idm A'],
    mistakeTagPresets: ['提前进场'],
    weeklyReviews: [],
    quickNotes: [],
    starredIds: [],
  })

  try {
    const effects = emptySideEffects()
    executeAssistantTool('plan_update_trades', JSON.stringify({
      refs: ['TRD-1'],
      addTags: ['顺势'],
      starred: true,
    }), localEnv, effects)
    const delRes = JSON.parse(executeAssistantTool('plan_delete_tag', JSON.stringify({
      tag: '系统内正常亏损',
      reason: '用户认为该标签没有意义',
    }), localEnv, effects))
    assert.equal(delRes.ok, true)
    assert.equal(delRes.affectedTrades, 2)
    assert.equal(delRes.inPreset, true)

    executeAssistantTool('plan_create_trade', JSON.stringify({
      symbol: 'XAUUSD',
      side: 'long',
      status: 'missed',
      strategyName: '导航1',
      missReason: 'hesitation',
    }), localEnv, effects)
    executeAssistantTool('plan_create_quick_note', JSON.stringify({
      title: '测试随记',
      contentMarkdown: '- 一条复盘随记',
      pinned: true,
    }), localEnv, effects)
    executeAssistantTool('plan_fill_weekly_review', JSON.stringify({
      weekStart: '2026-12-01',
      commitmentText: '只做顺势',
      commitmentCriteria: '逆势为 0',
    }), localEnv, effects)

    const plan = { id: 'plan-test-1', librarySession: 7, items: effects.actionItems }
    const receipt = await executeAgentActionPlan(plan, plan.items.map(i => i.id), { autoExecuted: false })
    assert.equal(receipt.executedCount, 5)
    assert.equal(receipt.createdTradeIds.length, 1)
    assert.equal(receipt.createdQuickNoteIds.length, 1)

    const after = useStore.getState()
    const t1 = after.trades.find(t => t.id === 't-1')
    const t2 = after.trades.find(t => t.id === 't-2')
    assert(t1?.tags?.includes('顺势'))
    assert(!t1?.tags?.includes('系统内正常亏损'))
    assert(!t2?.tags?.includes('系统内正常亏损'))
    assert(!after.tagPresets.includes('系统内正常亏损'))
    assert(after.starredIds.includes('t-1'))
    assert.equal(after.trades.length, 3)
    assert.equal(after.quickNotes.length, 1)
    assert.equal(after.weeklyReviews.length, 1)
    assert.equal(after.weeklyReviews[0].executionScore, null)
    assert.equal(after.weeklyReviews[0].contentHtml, '')

    useStore.getState().updateNote('t-1', '<p>执行后补记。</p>')
    useStore.getState().setTags('t-2', ['用户后来修改的标签'])
    await assert.rejects(undoAgentActionPlan(receipt), /后来有改动/)
    assert.equal(useStore.getState().quickNotes.length, 1)
    assert.deepEqual(useStore.getState().trades.find(trade => trade.id === 't-2')?.tags, ['用户后来修改的标签'])
    useStore.getState().setTags('t-2', [])
    await undoAgentActionPlan(receipt)
    const restored = useStore.getState()
    assert.equal(restored.trades.length, 2)
    assert.equal(restored.trades.find(trade => trade.id === 't-1')?.note, '<p>执行后补记。</p>')
    assert.deepEqual(restored.trades.find(t => t.id === 't-1')?.tags, ['系统内正常亏损', 'no idm A'])
    assert.deepEqual(restored.trades.find(t => t.id === 't-2')?.tags, ['系统内正常亏损'])
    assert(restored.tagPresets.includes('系统内正常亏损'))
    assert.deepEqual(restored.starredIds, [])
    assert.equal(restored.quickNotes.length, 0)
    assert.equal(restored.weeklyReviews.length, 0)
  } finally {
    useStore.setState({
      librarySession: prevSnapshot.librarySession,
      currentLiveStageId: prevSnapshot.currentLiveStageId,
      liveStages: prevSnapshot.liveStages,
      trades: prevSnapshot.trades,
      tagPresets: prevSnapshot.tagPresets,
      mistakeTagPresets: prevSnapshot.mistakeTagPresets,
      weeklyReviews: prevSnapshot.weeklyReviews,
      quickNotes: prevSnapshot.quickNotes,
      starredIds: prevSnapshot.starredIds,
    })
  }
}

export async function testAgentLoopExecutesMultiStepToolsAndAutoLightPolicy() {
  const prevSnapshot = useStore.getState()
  const seededTrades = [makeTrade(1), makeTrade(2)]
  useStore.setState({
    librarySession: 7,
    currentLiveStageId: 'stage-1',
    trades: seededTrades,
    weeklyReviews: [],
    quickNotes: [],
    starredIds: [],
  })

  const baseContext: AssistantContext = {
    summary: {
      type: 'workbench', kind: 'journal', total: 2, closed: 2, missed: 0, usdNet: 240, averageR: 2,
      readiness: {
        checked: 2, affected: 1, provisional: 0,
        counts: {
          screenshotOnly: 0, emptyNote: 1, missingStop: 0, missingStopPips: 0,
          invalidPlannedStop: 0, missingSession: 0, missingOpenTime: 0, missingCloseTime: 0, pendingResult: 0,
        },
      },
    },
    records: [],
    tradesByAlias: {},
    eligibleCount: 2,
  }

  try {
    let round = 0
    const progressSteps: string[] = []
    const { answer } = await runReviewAgentLoop({
      requestId: 'agent-loop-auto-light',
      question: '把勾选的 TRD-1 标星并加上顺势标签',
      scopeLabel: '当前阶段实盘',
      context: baseContext,
      history: [],
      playbook: '只做伦敦和纽约盘。',
      thinkingMode: 'deep',
      executionMode: 'auto-light',
      env: { ...env, trades: seededTrades },
      isAborted: () => false,
      onProgress: label => progressSteps.push(label),
      callStep: async step => {
        round++
        assert.equal(step.thinkingMode, 'deep')
        if (round === 1) {
          assert.match(String(step.messages[0].content), /只做伦敦和纽约盘/)
          assert.match(String(step.messages[0].content), /TRD-1/)
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [
              {
                id: 'c1',
                type: 'function',
                function: {
                  name: 'plan_update_trades',
                  arguments: JSON.stringify({ refs: ['TRD-1'], addTags: ['顺势'], starred: true }),
                },
              },
            ],
          }
        }
        return {
          content: JSON.stringify({
            blocks: [{ title: '已完成标注', text: '已为 TRD-1 标星并补充「顺势」标签。', evidence: ['TRD-1'] }],
            actions: [],
            followUps: ['查看所有星标记录'],
          }),
          finishReason: 'stop',
          toolCalls: [],
        }
      },
    })
    const rich = (answer as RichReviewAnswer).rich
    assert.equal(round, 2)
    assert(progressSteps.some(s => s.includes('规划批量属性与标签修改')))
    assert.equal(rich?.actionPlan?.items.length, 1)
    assert.equal(rich?.executionReceipt?.autoExecuted, true)
    assert.equal(rich?.executionReceipt?.executedCount, 1)
    assert(useStore.getState().starredIds.includes('t-1'))

    // Confirm mode keeps plan pending
    let round2 = 0
    const confirmRun = await runReviewAgentLoop({
      requestId: 'agent-loop-confirm',
      question: '给 TRD-2 加上顺势标签',
      scopeLabel: '当前阶段实盘',
      context: baseContext,
      history: [],
      executionMode: 'confirm',
      env: { ...env, trades: seededTrades },
      isAborted: () => false,
      onProgress: () => {},
      callStep: async () => {
        round2++
        if (round2 === 1) {
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [{
              id: 'c2',
              type: 'function',
              function: { name: 'plan_update_trades', arguments: JSON.stringify({ refs: ['TRD-2'], addTags: ['顺势'] }) },
            }],
          }
        }
        return {
          content: '已规划为 TRD-2 补充「顺势」标签，请在下方确认执行。',
          finishReason: 'stop',
          toolCalls: [],
        }
      },
    })
    const rich2 = (confirmRun.answer as RichReviewAnswer).rich
    assert.equal(rich2?.actionPlan?.items.length, 1)
    assert.equal(rich2?.executionReceipt, undefined)
  } finally {
    useStore.setState({
      librarySession: prevSnapshot.librarySession,
      currentLiveStageId: prevSnapshot.currentLiveStageId,
      trades: prevSnapshot.trades,
      weeklyReviews: prevSnapshot.weeklyReviews,
      quickNotes: prevSnapshot.quickNotes,
      starredIds: prevSnapshot.starredIds,
    })
  }
}

export async function testLegacyProtectedReviewActionsAreRejectedBeforeAnyWrite() {
  const original = useStore.getState()
  const seed = makeTrade(1)
  useStore.setState({ trades: [seed], weeklyReviews, librarySession: 7 })
  const blocked: AgentActionPayload[] = [
    { kind: 'append_trade_note', tradeId: seed.id, tradeRef: seed.ref, noteMarkdown: '杜撰正文' },
    { kind: 'update_trades', tradeIds: [seed.id], tradeRefs: [seed.ref], patch: { reviewStatus: 'reviewed' } },
    { kind: 'update_trades', tradeIds: [seed.id], tradeRefs: [seed.ref], patch: { reviewStatus: 'focus' } },
    { kind: 'create_trade', symbol: 'EURUSD', side: 'short', status: 'missed', strategyId: 's1', noteMarkdown: '杜撰正文' },
    { kind: 'create_case', sourceTradeId: seed.id, sourceRef: seed.ref, title: '案例', noteMarkdown: '杜撰案例正文' },
    ...(['contentMarkdown', 'executionScore', 'riskScore', 'emotionScore', 'mistakeTags'] as const).map(field => ({
      kind: 'fill_weekly_review' as const, weekStart: '2026-11-23', stageId: 'stage-1',
      [field]: field === 'contentMarkdown' ? '杜撰周判断' : field === 'mistakeTags' ? ['杜撰归因'] : 4,
    })),
  ]
  const allowed: AgentActionItem = {
    id: 'allowed', risk: 'L1', title: '补标签', summary: '', diffs: [],
    payload: { kind: 'update_trades', tradeRefs: [seed.ref], tradeIds: [seed.id], patch: { addTags: ['可独立执行'] } },
  }
  try {
    for (const payload of blocked) {
      const plan = JSON.parse(JSON.stringify({ id: 'historical', librarySession: 7,
        items: [allowed, { id: 'old', risk: 'L1', title: '旧计划', summary: '', diffs: [], payload }] }))
      await assert.rejects(executeAgentActionPlan(plan, ['allowed', 'old'], { autoExecuted: true }), /由你填写/)
      assert.equal(useStore.getState().trades[0], seed)
      assert.equal(useStore.getState().weeklyReviews, weeklyReviews)
    }
    const effects = emptySideEffects()
    for (const [name, args] of [
      ['plan_update_trades', { refs: [seed.ref], reviewStatus: 'focus' }],
      ['plan_fill_weekly_review', { executionScore: 5, commitmentText: '可独立建议' }],
      ['plan_append_trade_note', { ref: seed.ref, noteMarkdown: '杜撰正文' }],
      ['propose_note_draft', { ref: seed.ref, kind: 'review-case', noteMarkdown: '杜撰正文' }],
    ] as const) {
      const response = JSON.parse(executeAssistantTool(name, JSON.stringify(args), env, effects))
      assert.match(response.error, /由你填写/)
    }
    assert.equal(effects.actionItems.length, 0)
    await executeAgentActionPlan({ id: 'allowed', librarySession: 7, items: [allowed] }, ['allowed'])
    assert(useStore.getState().trades[0].tags.includes('可独立执行'))
    assert.equal(useStore.getState().trades[0].note, seed.note)
  } finally {
    useStore.setState(original, true)
  }
}

export function testManualReviewOnlyRemindsForEmptyOrScreenshotRecordsAndKeepsSourcesForWrittenNotes() {
  const execute = makeTrade(20, { note: '<p>本人记录的判断。</p>', settlement: {
    source: 'oanda', symbol: 'EURUSD', currency: 'USD', net: 120, gross: 122, commission: 2, executions: [],
  } })
  const linked = makeTrade(21, { tradeKind: 'case', sourceTradeId: execute.id, ref: 'CAS-21' })
  const scope = { kind: 'record' as const, tradeId: execute.id, librarySession: 7 }
  const question = '帮我复盘 TRD-20。'
  const plan = { question, scope, topic: { kind: 'general' as const, question }, refs: [execute.ref],
    symbols: [], facets: { strategyIds: [], sessions: [] } }
  assert.equal(requestedManualReview(plan), undefined)
  assert.equal(requestedManualReview({ ...plan, question: '补充这笔复盘证据' }), 'note')
  assert.equal(requestedManualReview({ ...plan, question: '对照相似案例' }), undefined)
  for (const [note, state] of [['', 'missing'], ['<img src="journal-asset://chart">', 'screenshots'],
    ['<p>HTF 背景：</p><p>复盘结论：</p>', 'missing'], [execute.note, 'supplement']] as const) {
    const source = { ...execute, note }
    const records = [source, linked]
    const context = buildAssistantContext(scope, records, '2026-12-05', 0, null, new Map([['s1', '导航1']]))!
    const result = buildManualReviewAnswer(context, records, 'note')
    assert.equal(result.answer.reviewRecord?.state, state)
    assert.deepEqual(result.answer.actions, [])
    if (state === 'supplement') {
      const broker = result.answer.blocks.find(block => block.title === 'OANDA 券商账单')!
      assert.equal(result.context.tradesByAlias[broker.sourceRef!].id, execute.id)
      const related = result.answer.blocks.find(block => block.title === '关联案例')!
      assert.equal(result.context.tradesByAlias[related.sourceRef!].id, linked.id)
    } else {
      assert.equal(result.answer.blocks.length, 1)
      assert.equal(result.answer.blocks[0].facts, undefined)
      assert.equal(result.context.tradesByAlias[result.answer.reviewRecord!.original].id, execute.id)
    }
  }
}

export async function testAssistantFullResultSetAndCompoundTag() {
  const rows = Array.from({ length: 100 }, (_, index) => makeTrade(index + 2))
  const scopedEnv = { ...env, trades: rows }
  const effects: ToolExecutionSideEffects = { charts: [], actionItems: [], referencedTrades: [] }
  const query = JSON.parse(executeAssistantTool('query_trades', '{"limit":40,"missingNoteOnly":true}', scopedEnv, effects))
  assert.equal(query.totalMatched, 100)
  assert.equal(query.returned, 40)
  assert.equal(query.nextOffset, 40)
  const bad = JSON.parse(executeAssistantTool('plan_update_trades',
    JSON.stringify({ refs: [rows[0].ref, 'TRD-9999'], addTags: ['待补'] }), scopedEnv, effects))
  assert(bad.error)
  assert.equal(effects.actionItems.length, 0)
  for (const targets of [{ resultSet: query.resultSet }, { refs: rows.map(row => row.ref) }]) {
    const result = JSON.parse(executeAssistantTool('plan_update_trades',
      JSON.stringify({ ...targets, addTags: ['待补'] }), scopedEnv, effects))
    assert.equal(result.queuedCount, 100)
  }
  const target = { librarySession: env.librarySession, stageId: env.stageId, weekStart: '2026-11-30' }
  const scope = { kind: 'week', target, mode: 'weekly-trades', symbol: '' } as const
  const question = '帮我找出本周缺复盘正文的交易，给它们加上“待补”标签，正文我自己写。'
  const plan = planAssistantQuestion({
    question, scope, currentWeek: target, symbolCatalog: ['EURUSD', 'BTCUSDT'], symbolsFor: () => ['EURUSD', 'BTCUSDT'],
    findRecord: ref => rows.find(row => row.ref === ref),
  })
  const context = buildAssistantContext(plan.scope, rows, env.currentTradingDayKey, env.startHour, null,
    new Map(strategies.map(strategy => [strategy.id, strategy.name])), '', plan)!
  assert.equal(requestedManualReview(plan), undefined)
  const answer = planMissingReviewTag(plan, context, scopedEnv)
  const batch = answer?.rich?.actionPlan
  assert(batch)
  const payload = batch.items[0].payload
  assert(payload.kind === 'update_trades')
  assert.deepEqual(new Set(payload.tradeIds), new Set(rows.map(row => row.id)))

  const before = useStore.getState()
  try {
    useStore.setState({ librarySession: env.librarySession, trades: rows, starredIds: [] })
    const receipt = await executeAgentActionPlan(batch, [batch.items[0].id])
    assert.match(receipt.summaryLines.join(), /已修改 100 条/)
    assert(useStore.getState().trades.every(trade => trade.tags.includes('待补') && !trade.note))
    await undoAgentActionPlan(receipt)
    assert(useStore.getState().trades.every(trade => !trade.tags.includes('待补')))
  } finally {
    useStore.setState(before)
  }
}

export async function testAssistantFailedCompoundRetryDoesNotDuplicateWrites() {
  const before = useStore.getState()
  const completed = weeklyReviews[0]
  const session = 701
  const plan = {
    id: 'test-' + crypto.randomUUID(), librarySession: session, items: [
      { id: 'note', risk: 'L1', title: '记一条随记', summary: '', diffs: [],
        payload: { kind: 'create_quick_note', title: '隔离随记', contentMarkdown: '仅用于回归' } },
      { id: 'review', risk: 'L2', title: '更新周行动', summary: '', diffs: [],
        payload: { kind: 'fill_weekly_review', weekStart: completed.weekStart, stageId: completed.liveStageId!, commitmentText: '下一周的行动' } },
    ] satisfies AgentActionItem[],
  }
  try {
    useStore.setState({ librarySession: session, quickNotes: [], weeklyReviews: [completed] })
    for (let i = 0; i < 2; i++) {
      await assert.rejects(executeAgentActionPlan(plan, ['note', 'review']), /周复盘已完成/)
      assert.equal(useStore.getState().quickNotes.length, 0)
    }
    const draft: WeeklyReview = { ...completed, status: 'draft' }
    useStore.setState({ weeklyReviews: [draft] })
    const results = await Promise.all([
      executeAgentActionPlan(plan, ['review', 'note']),
      executeAgentActionPlan(plan, ['note', 'review']),
    ])
    assert.equal(results[0].createdQuickNoteIds[0], results[1].createdQuickNoteIds[0])
    await executeAgentActionPlan(plan, ['note'])
    assert.equal(useStore.getState().quickNotes.length, 1)
    assert.equal(useStore.getState().weeklyReviews[0].commitmentText, '下一周的行动')
  } finally {
    useStore.setState(before)
  }
}

export async function testTimingMarkPlanRejectsWrongScopeAndConcurrentReplayIsIdempotent() {
  const {planTimingMarks} = await import('./assistantBatchIntent')
  const initial=useStore.getState()
  const rows=[1,2,3].map(i=>makeTrade(i,{tags:[]}))
  const ids=[rows[2].id,rows[0].id]
  const fixture={...env,trades:rows,librarySession:807}
  const question='把刚才那两笔标出来'
  const plan=planTimingMarks(question,ids,fixture)?.rich?.actionPlan
  assert(plan)
  assert(!planTimingMarks('把刚才那三笔标出来',ids,fixture)?.rich?.actionPlan)
  assert(!planTimingMarks(question,ids,{...fixture,trades:rows.slice(0,2)})?.rich?.actionPlan)
  const itemIds=plan.items.map(item=>item.id)
  try {
    useStore.setState({librarySession:808,trades:rows})
    await assert.rejects(executeAgentActionPlan(plan,itemIds))
    assert.deepEqual(useStore.getState().trades.map(t=>t.tags),[[],[],[]])
    useStore.setState({librarySession:807})
    await Promise.all([executeAgentActionPlan(plan,itemIds),executeAgentActionPlan(plan,itemIds)])
    assert.deepEqual(useStore.getState().trades.map(t=>t.tags),[['挂单提前'],[],['挂单提前']])
  } finally {useStore.setState(initial)}
}

export function testNamedTagActionsKeepSelectionAndGlobalScopeDistinct() {
  const rows = [makeTrade(1, { tags: ['冲动'] }), makeTrade(2, { tags: ['冲动'] })]
  const scopedEnv = { ...env, trades: rows, tagPresets: ['冲动'], selectedIds: [rows[0].id] }
  const selected = planNamedAssistantOperation('把勾选记录上的“冲动”标签去掉', scopedEnv)?.rich?.actionPlan?.items[0]
  assert(selected?.payload.kind === 'update_trades')
  assert.equal(selected.risk, 'L1')
  assert.deepEqual(selected.payload.tradeIds, [rows[0].id])
  const global = planNamedAssistantOperation('从标签库删除“冲动”', scopedEnv)?.rich?.actionPlan?.items[0]
  assert(global?.payload.kind === 'delete_tag')
  assert.equal(global.risk, 'L2')
  assert.deepEqual(global.payload.affectedTradeIds, rows.map(row => row.id))
  assert.equal(global.payload.removeFromPresets, true)
  const denied = executeAssistantTool('plan_delete_tag', '{"tag":"冲动"}', {
    ...scopedEnv, writePolicy: { readOnly: false, globalTagChanges: false },
  }, emptySideEffects())
  assert.match(JSON.parse(denied).error, /全库操作/)
  const noTargets = planNamedAssistantOperation('把勾选记录上的“冲动”标签去掉', { ...scopedEnv, selectedIds: [] })
  assert.equal(noTargets?.rich?.actionPlan, undefined)
}

export function testNamedNoteAndPlaybookActionsAskWhenTheSourceIsAmbiguous() {
  const question = '把这个想法记成随记'
  const clarify = planNamedAssistantOperation(question, env)
  assert.equal(clarify?.rich?.actionPlan, undefined)
  assert.equal(planNamedAssistantOperation('本周净盈亏是多少', env, question, clarify?.blocks[0].text), undefined)
  const note = planNamedAssistantOperation('伦敦盘后做复核', env, question, clarify?.blocks[0].text)
  assert.equal(note?.rich?.actionPlan?.items[0].payload.kind, 'create_quick_note')
  const reminder = '以后复盘都按这条规则提醒我'
  assert.equal(planNamedAssistantOperation(reminder, env, '我的想法：伦敦盘做复核')?.rich?.actionPlan, undefined)
  const ruleClarification = planNamedAssistantOperation(reminder, env)
  assert.equal(planNamedAssistantOperation('那伦敦盘的净盈亏呢？', env, reminder, ruleClarification?.blocks[0].text), undefined)
  const rule = planNamedAssistantOperation(reminder, env, '我的规则：只做结构确认后的顺势单')
  assert.equal(rule?.rich?.actionPlan?.items[0].payload.kind, 'update_playbook')
  assert.equal(rule?.rich?.actionPlan?.items[0].risk, 'L1')
}

export async function testAgentSelectionOfTenThousandSurvivesIpcAndUsesWholeResultSet() {
  const rows = Array.from({ length: 10_001 }, (_, index) => makeTrade(10_000 + index))
  const ids = rows.map(trade => trade.id)
  const selectedIds = ids.slice(0, 10_000)
  const scope = { kind: 'workbench' as const, mode: 'journal' as const, visibleIds: ids,
    librarySession: env.librarySession, key: 'stress', label: '隔离批量' }
  const context = buildAssistantContext(scope, rows, env.currentTradingDayKey, env.startHour, null, new Map())!
  const toolCall = (name: string, args: object) => ({ id: name, type: 'function' as const,
    function: { name, arguments: JSON.stringify(args) } })
  let resultSet: string | undefined
  let round = 0
  const { answer } = await runReviewAgentLoop({
    requestId: 'stress-selection', question: '给所有勾选记录加上隔离批量标签', scopeLabel: scope.label, scope, context,
    history: [], env: { ...env, trades: rows, selectedIds }, onProgress: () => {}, isAborted: () => false,
    callStep: async step => {
      sanitizeAgentMessages(step.messages)
      const system = step.messages[0].content
      assert.equal(typeof system, 'string')
      assert.match(String(system), /已勾选 10000 条/)
      assert(!String(system).includes('TRD-19999'), '完整选择应留在本地')
      if (round++ === 0) return { content: '', toolCalls: [
        toolCall('plan_update_trades', { refs: [rows[0].ref], addTags: ['隔离批量'] }),
        toolCall('query_trades', { selectedOnly: true, limit: 20 }),
      ], finishReason: 'tool_calls' }
      const outputs = step.messages.flatMap(message => message.role === 'tool' ? [JSON.parse(message.content)] : [])
      assert.match(outputs[0].error, /完整结果集/)
      assert.equal(outputs[1].totalMatched, 10_000)
      assert.equal(outputs[1].returned, 20)
      if (!resultSet) {
        resultSet = outputs[1].resultSet
        return { content: '', toolCalls: [toolCall('plan_update_trades', { resultSet, addTags: ['隔离批量'] })], finishReason: 'tool_calls' }
      }
      return { content: '请核对计划。', toolCalls: [], finishReason: 'stop' }
    },
  })
  const item = (answer as RichReviewAnswer).rich?.actionPlan?.items[0]
  assert(item?.payload.kind === 'update_trades')
  assert.deepEqual(item.payload.tradeIds, selectedIds)
  assert.equal(item.payload.tradeRefs.length, 14)
}

export function testToolRejectsInvalidFiltersBeforeIssuingResultSet() {
  const effects = emptySideEffects()
  for (const args of [
    { missingNoteOnly: 'true' }, { selected_only: true }, { fromDay: '2026-02-30' },
    { fromDay: '2026-12-05', toDay: '2026-12-04' }, { status: 'missing' },
  ]) {
    const result = JSON.parse(executeAssistantTool('query_trades', JSON.stringify(args), env, effects))
    assert.equal(typeof result.error, 'string')
    assert.equal(result.resultSet, undefined)
  }
  assert.equal(effects.resultSets, undefined)
  assert.equal(effects.actionItems.length, 0)
  const visibleCases = JSON.parse(executeAssistantTool('query_trades', '{}', {
    ...env, readScope: { recordIds: ['c-1'] },
  }, effects))
  assert.equal(visibleCases.totalMatched, 1)
  assert.equal(visibleCases.trades[0].ref, 'CAS-1')
}

export async function testAgentMetricsUseEligibleDatesAndMoneyAndExposeVerifiedFacts() {
  const rows = [
    makeTrade(1, { pnl: 8, rMultiple: 0.5 }),
    makeTrade(2, { pnl: 9000, closedTradingDayKey: '2027-01-04' }),
    makeTrade(4, { pnl: 8000, closedTradingDayKey: '2026-99-99' }),
    makeTrade(5, { pnl: 7, cashCurrency: 'EUR', rMultiple: 1.5 }),
    makeTrade(6, { pnl: null, rMultiple: null, resultSource: 'pnl' }),
  ]
  const local = { ...env, trades: rows }
  const effects = emptySideEffects()
  const result = JSON.parse(executeAssistantTool('compute_metrics', '{}', local, effects)).overall
  assert.equal(result.netUsd, 8)
  assert.equal(result.averageR, 1)
  assert.equal(result.evaluated, 2)
  assert.equal(result.usdCount, 1)
  assert.equal(result.future, 1)
  assert.equal(result.missingOrInvalidDay, 1)
  assert.equal(result.pending, 1)
  assert.equal(result.best.ref, rows[0].ref)

  const target = { librarySession: env.librarySession, stageId: env.stageId, weekStart: '2026-11-30' }
  const scope = { kind: 'week', target, mode: 'weekly-trades', symbol: '' } as const
  const context = buildAssistantContext(scope, rows, env.currentTradingDayKey, env.startHour, null, new Map())!
  let round = 0
  const { answer } = await runReviewAgentLoop({
    requestId: 'verified-metric-facts', question: '请分析绩效和执行差异', scopeLabel: '隔离样本', scope, context,
    history: [], env: local, onProgress: () => {}, isAborted: () => false,
    callStep: async () => round++ === 0 ? {
      content: '', finishReason: 'tool_calls', toolCalls: [{
        id: 'metrics', type: 'function', function: { name: 'compute_metrics', arguments: '{}' },
      }],
    } : { content: '净盈亏是 $99999。', finishReason: 'stop', toolCalls: [] },
  })
  assert(!JSON.stringify(answer.blocks).includes('99999'))
  const facts = answer.blocks.find(block => block.title === 'Atlas 绩效核算')
  assert(facts?.verified)
  assert.deepEqual(facts.facts?.map(fact => fact.value), ['+$8（1 笔）', '100%（2 笔）', '+1.0R（2 笔）'])
}

export async function testAssistantCannotCreateOpenTradeOrPartiallyApplyForgedPlan() {
  const effects = emptySideEffects()
  const response = JSON.parse(executeAssistantTool('plan_create_trade', '{"symbol":"EURUSD","side":"short","status":"open"}', env, effects))
  assert.match(response.error, /planned、missed/)
  assert.equal(effects.actionItems.length, 0)
  const before = useStore.getState()
  const kind = { kind: 'create_trade', status: 'open', symbol: 'EURUSD', side: 'short', strategyId: 's1' } as unknown as AgentActionPayload
  try {
    useStore.setState({ librarySession: env.librarySession, quickNotes: [], trades: [] })
    const plan = { id: 'guard-open-' + crypto.randomUUID(), librarySession: env.librarySession, items: [
      { id: 'note', risk: 'L1' as const, title: '新建随记', summary: '', diffs: [],
        payload: { kind: 'create_quick_note' as const, title: '隔离说明', contentMarkdown: '不应落盘' } },
      { id: 'trade', risk: 'L2' as const, title: '试图创建持仓', summary: '', diffs: [], payload: kind },
    ] }
    await assert.rejects(executeAgentActionPlan(plan, ['note', 'trade']), /只能创建计划或错过机会/)
    assert.equal(useStore.getState().quickNotes.length, 0)
    assert.equal(useStore.getState().trades.length, 0)
  } finally {
    useStore.setState(before)
  }
}

export async function testAgentFinishesWithPartialFeedbackBeforeIpcMessageLimit() {
  const subject = { kind: 'record', tradeId: trades[0].id, librarySession: env.librarySession } as const
  const context = buildAssistantContext(subject, trades, env.currentTradingDayKey, env.startHour, null, new Map())!
  let round = 0
  let maxMessages = 0
  const { answer } = await runReviewAgentLoop({
    requestId: 'tool-heavy-evaluation', question: '解释该记录的核对结果', scopeLabel: '隔离样本', scope: subject, context,
    history: Array.from({ length: 5 }, (_, index) => ({ question: '先前查询 ' + index, answer: '核对完成。' })),
    env, onProgress: () => {}, isAborted: () => false,
    callStep: async step => {
      sanitizeAgentMessages(step.messages)
      maxMessages = Math.max(maxMessages, step.messages.length)
      if (!step.tools?.length) return { content: '已核对部分记录。', finishReason: 'stop', toolCalls: [] }
      const start = round++ * 8
      return {
        content: '', finishReason: 'tool_calls',
        toolCalls: Array.from({ length: 8 }, (_, index) => ({
          id: 'call-' + (start + index), type: 'function' as const,
          function: { name: 'query_trades', arguments: JSON.stringify({ offset: start + index }) },
        })),
      }
    },
  })
  assert.equal(round, 5)
  assert.equal(maxMessages, 57)
  assert(answer.blocks.some(block => block.verified && block.text.includes('本轮工具调用已到上限')))
}

export function testRecordCompoundKeepsEveryGoalAndNoteBoundary() {
  const plan = (question: string) => planRecordOperations(question, trades[0], env)?.rich?.actionPlan?.items.map(item => item.payload)
  const edits = plan('给这笔加上「待核」标签，并把这笔加入星标。')
  assert.deepEqual(edits?.map(edit => edit.kind === 'update_trades' && [edit.tradeIds, edit.patch]), [
    [[trades[0].id], { addTags: ['待核'] }], [[trades[0].id], { starred: true }],
  ])
  const notes = plan('新建随记：等待确认。然后给这笔加上「待核」标签。')
  assert.equal(notes?.length, 2)
  assert.equal(notes?.[0].kind === 'create_quick_note' && notes[0].contentMarkdown, '等待确认')
  assert.equal(plan('给这笔加上「待核」标签，并删除所有记录。'), undefined)
}

export function testModelPlanCoverageNamesTheMissingGoal() {
  const question = '给这笔加上「待核」标签，并把这笔加入星标。'
  const items = planRecordOperations(question, trades[0], env)!.rich!.actionPlan!.items
  assert.deepEqual(missingPlannedOperations(question, items.slice(0, 1)), ['加入星标'])
  assert.deepEqual(missingPlannedOperations(question, items), [])
}

export function testVerifiedResultSetMetricsNeverBroadenAndNewSnapshotsRefreshIndexes() {
  const first = makeTrade(1, { pnl: 5 })
  const other = makeTrade(2, { cashCurrency: 'EUR', pnl: 6000 })
  const linked = makeTrade(3, { ref: 'CAS-3', tradeKind: 'case', sourceTradeId: first.id, pnl: 9999 })
  const orphan = makeTrade(4, { ref: 'CAS-4', tradeKind: 'case', pnl: 9999 })
  const local = { ...env, trades: [first, other, linked, orphan] }
  const effects = emptySideEffects()
  const call = (name: string, args: object) => JSON.parse(executeAssistantTool(name, JSON.stringify(args), local, effects))
  const rows = call('query_trades', { tradeKind: 'all', sortBy: 'pnl_desc' }).trades
  assert.deepEqual(rows.map((r: {netUsd: number | null}) => r.netUsd), [5, 5, null, null])
  const selected = call('query_trades', { selectedOnly: true, limit: 1 })
  assert.equal(selected.returned, 1)
  assert.equal(call('compute_metrics', { resultSet: selected.resultSet }).overall.usdCount, 1)
  assert.equal(call('compute_metrics', { resultSet: selected.resultSet }).overall.total, 2)
  assert(call('compute_metrics', { resultSet: 'expired' }).error)
  assert.equal(call('get_trade_detail', { ref: first.ref }).netUsd, 5)
  assert.equal(JSON.parse(executeAssistantTool('get_trade_detail', JSON.stringify({ref:first.ref}),
    {...local, trades:[{...first, pnl:7}]},emptySideEffects())).netUsd, 7)
}

export async function testTimingCompoundUsesDisplayedOrderRejectsStaleEvidenceAndKeepsUnknownSeparate() {
  const {planTimingMarks} = await import('./assistantBatchIntent')
  const rows = [1,2,3].map(i => makeTrade(i, {tags:[]}))
  const before = useStore.getState()
  const fixture = {...env, trades:rows, librarySession:971}
  const ids = [rows[2].id, rows[0].id]
  const source = {drill:{focus:'unknown' as const, conflicts:ids}, byAlias:Object.fromEntries(rows.map(t => [t.ref,t])), starredIds:[]}
  const question = '给刚才两笔时序冲突的交易加上「待核」标签，第一笔加入星标。'
  const plan = planTimingMarks(question,ids,fixture,source)?.rich?.actionPlan
  assert(plan && plan.items.length === 2)
  assert(!planTimingMarks('把刚才那两笔标出来',ids,fixture,source)?.rich?.actionPlan)
  assert(!planTimingMarks(question.replace('第一笔','第三笔'),ids,fixture,source)?.rich?.actionPlan)
  assert(!planTimingMarks(question,ids,{...fixture,trades:rows.map(t => ({...t, note:'新证据'}))},source)?.rich?.actionPlan)
  const selected = plan.items.map(item => item.id)
  try {
    useStore.setState({librarySession:971,trades:rows.map(t => ({...t, note:'已修改复盘正文'})),starredIds:[]})
    await assert.rejects(executeAgentActionPlan(plan,selected), /重新调查/)
    assert(useStore.getState().trades.every(row => !row.tags.length))
    useStore.setState({trades:rows})
    const receipt = await executeAgentActionPlan(plan,selected)
    assert.deepEqual(useStore.getState().starredIds,[ids[0]])
    assert.deepEqual(useStore.getState().trades.map(t=>t.tags),[['待核'],[],['待核']])
    useStore.setState(state => ({trades:state.trades.map(t=>({...t,note:'用户后来补的复盘正文'}))}))
    await undoAgentActionPlan(receipt)
    assert.deepEqual(useStore.getState().starredIds,[])
    assert(useStore.getState().trades.every(t => !t.tags.length && t.note === '用户后来补的复盘正文'))
  } finally {useStore.setState(before)}
}
