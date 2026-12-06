import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import type { AssistantContext } from './conversationEvidence'
import { answerAssistantQuestion, answerTradingViewStopDistance, STOP_LINE_REVIEW_QUESTION } from './groundedAnswers'
import { planAssistantQuestion } from './assistantQuestion'
import { stopLineDraft } from './stopLinePolicy'

const context: AssistantContext = {
  summary: {
    type: 'weekly-trades', weekStart: '2026-11-30', closed: 1, missed: 1,
    usdNet: -83.20, usdCount: 1, averageR: -1.66, rCount: 1, unresolved: 0, largestLossR: -1.66,
    reentry: {
      type: 'loss-reentry', weekStart: '2026-11-30', closed: 1,
      afterStop: 1, fast: 1, tradingDayStartHour: 6, episodes: [],
    },
  },
  records: [{
    ref: 'E1', displayRef: 'TRD-368', symbol: 'EURUSD', side: 'short', status: 'loss',
    opened: '2026-12-02 23:01:57', closed: '2026-12-02 23:10:14',
    netUsd: -83.20, r: -1.66, feeUsd: 10.40, plannedRiskUsd: 50,
    afterStop: true, gapSeconds: 98,
    prices: {
      brokerEntry: 1.08568, brokerExit: 1.08603, brokerStopExit: 1.08603,
      recordedEntry: 1.08568, initialStop: null, recordedStop: 1.08610,
      actualStopDistance: 0.00035, actualStopPips: 3.5,
    },
  }],
  tradesByAlias: {},
  eligibleCount: 1,
}

function answerGroundedQuestion(context: AssistantContext, question: string, openedRef?: string) {
  const currentWeek = { weekStart: '2026-11-30', stageId: 'stage', librarySession: 1 }
  const plan = planAssistantQuestion({ question, openedRef, currentWeek,
    scope: { kind: 'week', mode: 'weekly-trades', target: currentWeek, symbol: '' },
    symbolCatalog: ['EURUSD', 'BTCUSD'], symbolsFor: () => ['EURUSD', 'BTCUSD'],
    findRecord: ref => ref === 'TRD-368' ? { ref, id: '368' } as Trade : undefined })
  return answerAssistantQuestion(plan.scope.kind === 'record' ? { ...context, stopRegistration: undefined } : context, plan, true)
}

export function testAnswersFactsWithTradeEvidenceAndLeavesInterpretationToModel() {
  const answer = answerGroundedQuestion(context, 'TRD-368 实际止损多少点？')
  assert.deepEqual(answer?.blocks[0]?.evidence, ['E1'])
  assert.deepEqual(answer?.blocks[0]?.facts?.map(fact => fact.value), ['1.08568', '1.08603', '0.00035', '35 ticks'])
  assert.match(answerGroundedQuestion(context, '刚才这笔重进间隔多久？', 'TRD-368')?.blocks[0]?.text ?? '', /1 分 38 秒/)
  assert.equal(answerGroundedQuestion(context, 'TRD-368 的止损为什么这么近？'), undefined)
  const wrongDirection = { ...context, records: context.records.map(row => ({
    ...row, prices: { ...row.prices!, initialStop: 1.08 },
  })) }
  assert.equal(answerGroundedQuestion(wrongDirection, 'TRD-368 计划止损多少点？')?.blocks[0]?.title,
    '计划止损方向待核对')
}

export function testTradingViewComparisonSeparatesRegisteredStopFromFill() {
  const single = { ...context, summary: { type: 'single-trade' }, records: [{ ...context.records[0], prices: {
    recordedEntry: 1.08633, initialStop: null, recordedStop: 1.08653,
    registeredStopPips: 2, brokerStopExit: 1.08655, actualStopDistance: 0.00022, actualStopPips: 2.2,
  } }] } as AssistantContext
  const currentWeek = { weekStart: '2026-11-30', stageId: 'stage', librarySession: 1 }
  const plan = planAssistantQuestion({ question: '我tradingview显示的都是20pips', currentWeek,
    scope: { kind: 'record', tradeId: '368', librarySession: 1 }, symbolCatalog: ['EURUSD'],
    symbolsFor: () => ['EURUSD'], findRecord: () => undefined })
  const block = answerTradingViewStopDistance(single, plan)?.blocks[0]
  assert.deepEqual(block?.facts?.map(fact => fact.value), ['1.08633', '1.08653', '20 ticks', '0.0002', '2 pips', '1.08655', '22 ticks'])
  assert.deepEqual(block?.evidence, ['E1'])
}

export function testNavigationQuestionReadsTheRegisteredStrategyLocally() {
  const recorded = { ...context, records: context.records.map(row => ({ ...row, strategyName: '导航4' })) }
  const answer = answerGroundedQuestion(recorded, '这单是导航几', 'TRD-368')
  assert.deepEqual(answer?.blocks[0]?.facts?.map(fact => fact.value), ['导航4'])
  assert.deepEqual(answer?.blocks[0]?.evidence, ['E1'])
  assert.equal(answerGroundedQuestion(recorded, '为什么这单是导航4？', 'TRD-368'), undefined)
}

export function testWeekQuestionsUsePeriodEvenAfterOpeningATrade() {
  const answer = answerGroundedQuestion(context, '本周净盈亏和平均 R 是多少？', 'TRD-368')
  assert.equal(answer?.blocks[0]?.title, '交易结果')
  assert.deepEqual(answer?.blocks[0]?.facts?.slice(-2).map(fact => fact.value), ['1 笔', '1 笔'])
  assert.equal(answer?.blocks[0]?.facts?.[0].private, true)
  assert.deepEqual(answerGroundedQuestion(context, '哪笔交易的亏损最大？')?.blocks[0]?.evidence, ['E1'])
}

export function testStopLineReviewSuppliesEstablishedDraftAndKeepsTradeCountInConclusion() {
  const answer = answerGroundedQuestion(context, STOP_LINE_REVIEW_QUESTION)
  assert.equal(answer?.blocks[0].title, '停做线触发后开仓 1 笔')
  assert.deepEqual(answer?.blocks[0].evidence, ['E1'])
  assert.deepEqual(answer?.actions, [stopLineDraft(['E1'])])
  assert.equal(answerGroundedQuestion(context, '为什么触发停做线？请分析并给一条行动。'), undefined)
}

export function testStopRegistrationSeparatesMissingEntriesFromBrokerFillsAndKeepsExactCounts() {
  const seed = context.records[0]
  const closed = { ...seed, prices: { ...seed.prices!, brokerStopExit: 1.08603, actualStopPips: 3.5,
    recordedStop: null, initialStop: null } }
  const full = {
    ...context, records: [closed], eligibleCount: 41,
    stopRegistration: { checked: 40, missed: 1,
      missing: [{ displayRef: 'TRD-368', brokerStop: true }, { displayRef: 'TRD-369', brokerStop: false }] },
  }
  const answer = answerGroundedQuestion(full, '本周的11笔交易哪个没有登记止损', 'TRD-370')
  assert.equal(answer?.blocks[0]?.title, '2 笔未登记止损价')
  assert.match(answer?.blocks[0]?.text ?? '', /40 笔已平仓交易，1 笔错过机会未计入/)
  assert.deepEqual(answer?.blocks.slice(1), [
    { title: '券商账单有止损成交', text: 'TRD-368', evidence: ['E1'] },
    { title: '账单未见止损成交', text: 'TRD-369', evidence: [] },
  ])
  const single = answerGroundedQuestion(full, 'TRD-368 有没有登记初始止损？')
  assert.deepEqual(single?.blocks[0]?.facts?.map(row => [row.label, row.value]),
    [['初始止损价', '未登记'], ['券商止损成交价', '1.08603']])
  assert.equal(answerGroundedQuestion(full, '为什么没登记止损？'), undefined)
}

export function testAnalyticalQuestionsOverMetricsDelegateToModelWhenAvailable() {
  const withAvg: AssistantContext = {
    ...context,
    weeklyAverage: {
      metric: 'stop',
      groups: [{ label: 'EURUSD', unit: 'pips', total: 1, samples: [{ ref: 'TRD-368', value: 3.5 }] }],
    },
  }
  const currentWeek = { weekStart: '2026-11-30', stageId: 'stage', librarySession: 1 }
  const plan = planAssistantQuestion({
    question: '分析一下本周 EURUSD 的平均止损为什么偏小，有什么建议？',
    currentWeek,
    scope: { kind: 'week', mode: 'weekly-trades', target: currentWeek, symbol: '' },
    symbolCatalog: ['EURUSD'],
    symbolsFor: () => ['EURUSD'],
    findRecord: () => undefined,
  })
  assert.equal(answerAssistantQuestion(withAvg, plan, true), undefined)
  assert.notEqual(answerAssistantQuestion(withAvg, plan, false), undefined)
}

export function testActionCorrectionAndOpinionPhrasesNeverHijackedByLocalFieldRegexes() {
  const withTags: AssistantContext = {
    ...context,
    records: [{
      ...context.records[0],
      journal: { tags: '系统内正常亏损、no idm B', psychology: '冷静', timeframe: '4H' },
    }],
  }
  const phrases = [
    '能不能把系统内正常亏损的标签去掉，感觉没有意义',
    '我是让你去掉标签',
    '把这几笔的心理状态改一下，我觉得最近太急躁了',
    '这个周期是不是太小了，要不要换大一点',
    '帮我清理掉没意义的标签',
  ]
  for (const phrase of phrases) {
    assert.equal(answerGroundedQuestion(withTags, phrase), undefined, `should not hijack: ${phrase}`)
  }
}
