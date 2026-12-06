import assert from 'node:assert/strict'
import { acknowledgeFeedback, feedbackDraftFromQuestion, feedbackOpening, feedbackStopOrder, matchedFeedbackOpening, selectFeedbackMemory } from './feedbackMemory'
import { filterModelFinancialClaims } from './verifiedAgentFacts'

export function testFeedbackDraftAndSelectionKeepScopeAndRevocation() {
  const trade = { symbol: 'EURUSD', ref: 'TRD-9911' }
  const symbols = ['EURUSD', 'GBPUSD']
  const draft = feedbackDraftFromQuestion('刚才顺序反了。以后先报实际止损，再报计划止损。', trade, symbols)
  assert.deepEqual(draft, { text: '先报实际止损，再报计划止损。', scope: { kind: 'symbol', symbol: 'EURUSD' }, sourceRef: 'TRD-9911' })
  assert.equal(feedbackDraftFromQuestion('刚才是先成交再止损吗？', trade, symbols), null)
  assert.equal(feedbackDraftFromQuestion('以后 EURUSD 和 GBPUSD 都先报实际止损。', trade, symbols), null)
  assert.equal(feedbackDraftFromQuestion('以后怎么判断止损是不是太近？', trade, symbols), null)
  assert.equal(feedbackDraftFromQuestion('以后复盘都按这条规则提醒我', trade, symbols), null)
  const general = feedbackDraftFromQuestion('以后所有品种先给结论。', trade, symbols)
  assert.deepEqual(general?.scope, { kind: 'library' })
  if (!draft || !general) throw new Error('缺少反馈样例')
  const first = { ...draft, id: 'symbol', revision: 1, active: true }
  const second = { ...general, id: 'library', revision: 1, active: true }
  const inactive = { ...draft, id: 'revoked', revision: 3, active: false }
  const candidates = ['金额保留两位', '先报时段', '日期带年份', '止损按 ticks 展示'].map(text => ({ ...first, text }))
  assert.equal(selectFeedbackMemory(candidates, 'EURUSD', '这笔止损多少？')[0].text, candidates[3].text)
  const matched = selectFeedbackMemory([inactive, second, first], 'eurusd', '复盘这笔')
  assert.deepEqual(matched.map(item => item.id), ['symbol', 'library'])
  assert.equal(feedbackStopOrder(matched)?.actualFirst, true)
  assert.deepEqual(acknowledgeFeedback(matched, ['M1', 'M1', 'M99']).map(item => item.id), ['symbol'])
  assert.deepEqual(selectFeedbackMemory([first, second], 'GBPUSD', '复盘这笔').map(item => item.id), ['library'])
  assert.deepEqual(selectFeedbackMemory([first, second], 'EURUSD', '这次忽略反馈记忆'), [])
}

export function testFinancialVerificationPreservesAnOpeningActuallyUsedByTheModel() {
  const memory = {
    id: 'scope', revision: 1, text: '执行核对首句用【先校执行】开头。', scope: { kind: 'library' } as const,
  }
  const opening = feedbackOpening(memory)
  assert.equal(opening, '【先校执行】')
  if (!opening) throw new Error('缺少固定开头')
  const text = '**【先校执行】** 这笔实际亏损 70 美元。当前图表资料不足。'
  const actualOpening = matchedFeedbackOpening(text, opening)
  assert.equal(actualOpening, '【先校执行】')
  const answer = filterModelFinancialClaims({ text, evidence: [] }, [], actualOpening)
  assert.equal(answer.text, '【先校执行】 当前图表资料不足。')
  assert.equal(matchedFeedbackOpening('这里只是在后面提及【先校执行】。', opening), undefined)
}
