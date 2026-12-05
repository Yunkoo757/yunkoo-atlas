import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { createServer } from 'vite'
import { createAssistantWeekendFixture } from './fixtures/assistant-weekend-seed.mjs'

const output = process.argv[2]
const server = await createServer({ server: { middlewareMode: true, watch: null }, appType: 'custom', logLevel: 'error' })
const load = name => server.ssrLoadModule('/src/' + name + '.ts')
const assistant = file => load('features/reviewAssistant/' + file)
const samples = 25

try {
  const [broker, reviews, loop, resolution, tools, actions, store, memory] = await Promise.all([
    load('lib/brokerReconciliation'), load('data/weeklyReviews'), assistant('agentLoop'), assistant('conversationEvidence'),
    assistant('assistantTools'), assistant('agentActionPlan'), load('store/useStore'), assistant('traderMemory'),
  ])
  const current = existsSync('src/features/reviewAssistant/weekendReview.ts') ? await assistant('weekendReview') : null
  const { snapshot, stageId, startHour, weekStart, nextWeek, scope, trades, nextTrades, csv } = createAssistantWeekendFixture()
  const [a, b] = trades
  const initSideEffects = () => ({ charts: [], actionItems: [], referencedTrades: [] })
  const env = { trades, strategies: snapshot.strategies, weeklyReviews: [], quickNotes: [], backtestProjects: [],
    tagPresets: [], mistakeTagPresets: [], librarySession: 1, stageId, currentTradingDayKey: '2026-08-16', startHour, legacyCurrency: null }
  const strategyNames = new Map(snapshot.strategies.map(x => [x.id, x.name]))
  const subjectScope = { kind: 'record', tradeId: a.id, librarySession: 1 }
  const subject = resolution.buildAssistantContext(subjectScope, trades, env.currentTradingDayKey, startHour, null, strategyNames)
  const ask = async (question, response) => {
    let calls = 0
    const result = await loop.runReviewAgentLoop({
      requestId: 'weekend-benchmark', question, scopeLabel: '隔离单笔', context: subject, history: [], env,
      isAborted: () => false, onProgress: () => {},
      callStep: async () => {
        calls++
        return { content: response, toolCalls: [], finishReason: 'stop' }
      },
    })
    return { ...result, calls }
  }
  const percentile = (values, percentile) => {
    const sorted = [...values].sort((a, b) => a - b)
    return +sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * percentile) - 1)].toFixed(3)
  }
  const measure = async task => {
    for (let i = 0; i < 4; i++) await task()
    const elapsed = []
    let result
    for (let i = 0; i < samples; i++) {
      const start = performance.now()
      result = await task()
      elapsed.push(performance.now() - start)
    }
    return { p50Ms: percentile(elapsed, 0.5), p95Ms: percentile(elapsed, 0.95), result }
  }

  const numbers = await measure(async () => {
    const { answer, calls } = await ask(a.ref + ' 的净盈亏是多少？', a.ref + ' 净盈亏 +$99。')
    const exact = answer.blocks.flatMap(block => block.facts ?? []).some(item => item.label === '净盈亏' && item.value === '+$8')
    return { exact, exposedWrongValue: JSON.stringify(answer.blocks).includes('+$99'), modelRounds: calls }
  })
  const references = await measure(async () => {
    const { answer, mergedContext } = await ask('分析这笔交易的执行过程', a.ref + ' 的计划需要核对。' + b.ref + ' 支持这个判断。')
    const refs = answer.blocks.flatMap(block => block.evidence).map(id => mergedContext.tradesByAlias[id]?.ref)
    return { retainsObserved: refs.includes(a.ref), rejectsUnseen: !refs.includes(b.ref) }
  })
  const undo = await measure(async () => {
    const { useStore } = store
    useStore.setState({ trades: [a, b], librarySession: 1, weeklyReviews: [], quickNotes: [], starredIds: [], tagPresets: [], mistakeTagPresets: [] })
    const receipt = await actions.executeAgentActionPlan({ id: 'benchmark', librarySession: 1, items: [{
      id: 'add', risk: 'L1', title: '标记样例', summary: '', diffs: [],
      payload: { kind: 'update_trades', tradeRefs: [a.ref], tradeIds: [a.id], patch: { addTags: ['评测样例'] } },
    }] }, ['add'])
    const manualNote = '<p>执行后新写的样例复盘。</p>'
    useStore.setState(state => ({ trades: state.trades.map(row => ({ ...row, note: manualNote })) }))
    await actions.undoAgentActionPlan(receipt)
    const after = useStore.getState().trades
    return { laterNotesPreserved: after.every(t => t.note === manualNote), agentTagUndone: !after[0].tags.includes('评测样例') }
  })
  const weekend = await measure(() => {
    const report = broker.readBrokerReport(csv)
    const rows = broker.reconcileBrokerWeek(report.results, trades, scope)
    const corrected = rows.flatMap(row => row.state === 'changed' && row.trade
      ? [broker.previewBrokerCorrection(row.trade, row.evidence, startHour).after] : [])
    assert.equal(corrected.length, 3)
    const after = trades.map(trade => corrected.find(record => record.id === trade.id) ?? trade)
    const metrics = reviews.buildWeeklyReviewMetrics(after, [])
    const review = { ...reviews.createWeeklyReview(weekStart, stageId), status: 'completed',
      commitmentText: '补齐每笔已平仓交易的复盘正文', commitmentCriteria: '本周无缺少复盘正文的平仓交易' }
    if (!current) {
      const observations = memory.verifyRecentCommitments({ trades: nextTrades, weeklyReviews: [review], stageId,
        currentTradingDayKey: '2026-08-23', startHour })
      assert.equal(observations[0].followUpStats.emptyNotes, 1)
      return { checked: rows.length, differences: corrected.length, exactNet: metrics.totalPnl === 800,
        integratedDraft: false, followUpMissingNotes: observations[0].followUpStats.emptyNotes }
    }
    const draft = current.prepareWeekendReviewDraft(review, metrics, { matched: rows.length, pending: 0, saved: corrected.length })
    const followUp = current.evaluateWeekendReviewCommitment({ ...review, ...draft }, nextWeek, nextTrades, startHour, '2026-08-24')
    return { checked: rows.length, differences: corrected.length, exactNet: metrics.totalPnl === 800,
      integratedDraft: Boolean(draft.contentHtml), followUpMissingNotes: followUp.missing.length, followUpResult: followUp.result }
  })
  if (current) {
    assert.deepEqual(numbers.result, { exact: true, exposedWrongValue: false, modelRounds: 0 })
    assert.deepEqual(references.result, { retainsObserved: true, rejectsUnseen: true })
    assert.deepEqual(undo.result, { laterNotesPreserved: true, agentTagUndone: true })
    assert.deepEqual(weekend.result, { checked: 100, differences: 3, exactNet: true, integratedDraft: true,
      followUpMissingNotes: 1, followUpResult: 'partial' })
  }
  const result = { revision: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
    date: new Date().toISOString(), implementation: current ? 'candidate' : 'baseline', samples,
    timed: 'local processing only; mocked model with zero network; isolated in-memory records', numbers, references, undo, weekend }
  if (output) await writeFile(output, JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify(result, null, 2))
} finally {
  await server.close()
}
