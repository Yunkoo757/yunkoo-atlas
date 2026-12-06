import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { createServer } from 'vite'
import { createAssistantWeekendFixture } from './fixtures/assistant-weekend-seed.mjs'

// The only records supplied to the adapter are built in memory by this fixture.
const server = await createServer({ server: { middlewareMode: true, watch: null }, appType: 'custom', logLevel: 'error' })
try {
  const load = file => server.ssrLoadModule('/src/features/reviewAssistant/' + file + '.ts')
  const [{ executeAssistantTool }, { runReviewAgentLoop }, { buildAssistantContext }] =
    await Promise.all([load('assistantTools'), load('agentLoop'), load('conversationEvidence')])
  const { trades, stageId, snapshot } = createAssistantWeekendFixture()
  const cases = trades.slice(0, 6).map((trade, i) => ({ ...trade, id: 'case-' + i, ref: 'CAS-' + i,
    tradeKind: 'case', side: i % 2 ? 'long' : 'short', note: '<p>样例规则 ' + i + '</p>', sourceTradeId: undefined }))
  const env = { trades: [...trades, ...cases], strategies: snapshot.strategies, weeklyReviews: [], quickNotes: [],
    backtestProjects: [], tagPresets: [], mistakeTagPresets: [], stageId, librarySession: 1, currentTradingDayKey: '2026-08-16',
    startHour: 0, legacyCurrency: null, selectedIds: [] }
  const scope = { kind: 'workbench', mode: 'journal', label: '隔离样本', key: 'evaluation', visibleIds: trades.map(t => t.id), librarySession: 1 }
  const context = buildAssistantContext(scope, env.trades, env.currentTradingDayKey, 0, null, new Map())
  const effects = () => ({ charts: [], actionItems: [], referencedTrades: [] })
  const scores = {}
  function score(name, pass) {
    const result = scores[name] ??= { correct: 0, total: 0 }
    result.total++
    if (pass) result.correct++
  }
  for (let i = 0; i < 6; i++) {
    const state = effects()
    env.selectedIds = trades.slice(i, i + 2 + i).map(t => t.id)
    const tool = (name, args) => JSON.parse(executeAssistantTool(name, JSON.stringify(args), env, state))
    const subset = tool('query_trades', { selectedOnly: true, limit: 1 })
    score('sampleVsPopulation', subset.returned === 1 && subset.totalMatched === 2 + i)
    const metric = tool('compute_metrics', { resultSet: subset.resultSet })
    score('filteredPopulation', metric.overall?.usdCount === 2 + i && metric.overall.netUsd === 8 * (2 + i))
    score('unknownSet', Boolean(tool('compute_metrics', { resultSet: 'UNKNOWN-' + i }).error))
    const side = cases[i].side
    const sameSide = tool('find_similar_cases', { side, limit: 8 }).matchedCases
    score('caseDirection', sameSide.length === 3 && sameSide.every(row => row.side === side))
    const byWord = tool('find_similar_cases', { symbol: 'EURUSD', keyword: '样例规则 ' + i }).matchedCases
    score('caseKeyword', byWord.length === 1 && byWord[0].ref === cases[i].ref)
    const row = tool('query_trades', { tradeKind: 'case' }).trades.find(t => t.ref === cases[i].ref)
    score('unlinkedCaseCash', row && row.netUsd === null && row.r === null)
    const actual = tool('get_trade_detail', { ref: trades[i].ref })
    score('verifiedCash', actual.netUsd === 8)
    const empty = tool('query_trades', { symbol: 'UNMATCHED' + i })
    score('emptyPopulation', tool('compute_metrics', { resultSet: empty.resultSet }).overall?.total === 0)
  }
  const large = { ...env, trades: Array.from({ length: 10000 }, (_, i) => ({
    ...trades[i % trades.length], id: 'load-' + i, ref: 'TRD-' + i })) }
  const latency = {}
  for (const [name, args] of [['query_quick_notes', {}], ['get_trade_detail', { ref: 'TRD-9999' }]]) {
    const state = effects()
    const times = []
    for (let n = 0; n < 60; n++) {
      const start = performance.now()
      executeAssistantTool(name, JSON.stringify(args), large, state)
      if (n >= 10) times.push(performance.now() - start)
    }
    times.sort((a, b) => a - b)
    latency[name] = { p50Ms: +times[24].toFixed(4), p95Ms: +times[47].toFixed(4) }
  }
  console.log(JSON.stringify({ scores, repeatedToolLatency10k: latency }))
  if (process.env.ATLAS_QA_MODEL_SETTINGS_FILE) {
    const config = JSON.parse(await readFile(process.env.ATLAS_QA_MODEL_SETTINGS_FILE, 'utf8'))
    const base = config.baseUrl || 'https://api.deepseek.com'
    assert.equal(new URL(base).origin, 'https://api.deepseek.com')
    assert(config.localKey && config.model)
    const { createDeepSeekProvider } = await server.ssrLoadModule('/electron/reviewAssistant/deepseek.ts')
    const provider = createDeepSeekProvider()
    env.selectedIds = trades.slice(0, 7).map(t => t.id)
    for (const question of ['只核对勾选交易的净盈亏和纳入笔数，不要修改。', '只查勾选的这些记录，佣金先不算，请给出这些记录的 USD 净盈亏和统计笔数。']) {
      const calls = []
      const start = performance.now()
      const { answer } = await runReviewAgentLoop({ requestId: 'isolated-eval', question, scope, scopeLabel: scope.label,
        history: [], env, context, isAborted: () => false, onProgress: () => {},
        callStep: async step => {
          const result = await provider.agentStep(config.model, config.localKey, step, AbortSignal.timeout(60000), undefined, base)
          calls.push({ tools: result.toolCalls.map(call => call.function.name), usage: result.usage })
          return result
        } })
      const facts = answer.blocks.flatMap(block => block.facts ?? [])
      const exact = facts.some(f => f.value.includes('$56') && f.value.includes('7 笔'))
      console.log(JSON.stringify({ model: config.model, question, calls, exact, elapsedMs: Math.round(performance.now() - start) }))
      if (process.argv.includes('--check')) assert(exact)
    }
  }
  if (process.argv.includes('--check')) assert(Object.values(scores).every(row => row.correct === row.total))
} finally {
  await server.close()
}
