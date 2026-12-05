import assert from 'node:assert/strict'
import type { ReviewAnswer, ReviewEvidenceItem, ReviewQuestion } from '../../src/features/reviewAssistant/contracts'
import { stopLineDraft } from '../../src/features/reviewAssistant/stopLinePolicy'
import { groundModelAnswer } from './answerEvidence'

const trade: ReviewEvidenceItem = {
  ref: 'E1', displayRef: 'TRD-368', symbol: 'EURUSD', side: 'short', status: 'loss',
  opened: '2026-12-02 23:01:57', closed: '2026-12-02 23:07:45',
  netUsd: -83.2, r: -1.66, feeUsd: 10.4, plannedRiskUsd: null,
  afterStop: true, stopLineAt: '2026-12-02 23:00:19', gapSeconds: 98,
  prices: { brokerEntry: 1.08568, brokerExit: 1.08603, brokerStopExit: 1.08603,
    recordedEntry: 1.08568, initialStop: null, recordedStop: 1.0861, actualStopDistance: 0.00035, actualStopPips: 3.5 },
}
const request: ReviewQuestion = {
  id: 'reentry-evidence-01', prompt: 'loss-reentry', question: '结合 TRD-368 诊断连亏重进，给一条行动。',
  records: [trade], history: [],
  summary: { type: 'loss-reentry', weekStart: '2026-11-30', closed: 10, fast: 3, afterStop: 3, tradingDayStartHour: 6, episodes: [] },
}
const raw: ReviewAnswer = {
  blocks: [
    { title: '止损触发后 98 秒重进', text: '止损触发后重进 TRD-368。', evidence: ['E1'] },
    { title: '下周行动与验收', text: '停做线触发后，当日不再开仓。样本只有一周 10 笔。', evidence: [] },
    { title: '证据', text: '建议下次记下触发时间。', evidence: ['E1'] },
  ],
  actions: [{ action: '停做后等待 300 秒。', criteria: '300 秒内同品种不重进。', evidence: ['E1'] }],
}

export function testSeparatesTheRiskThresholdFromTheActualStopFillAndIsolatesDraft() {
  const answer = groundModelAnswer(request, raw, ['E1'])
  const text = answer.blocks.map(block => `${block.title ?? ''}\n${block.text}`).join('\n')
  assert.match(text, /23:00:19.*第二笔连续净亏平仓，触发停做线/)
  assert.match(text, /23:01:57 开仓，距上一笔净亏平仓 98 秒/)
  assert.match(text, /另有止损成交，均价 1\.08603.*3\.5 pips/)
  assert.match(text, /样本只有一周/)
  assert.doesNotMatch(text, /止损触发|下周行动|不再开仓|建议下次|\b0 笔/)
  assert.deepEqual(answer.actions, [stopLineDraft(['E1'])])
  assert.doesNotMatch(JSON.stringify(answer), /300/)
}

export function testDoesNotAttributeStopFillWithoutBrokerEvidenceOrTreatGapAsStopLineInterval() {
  const answer = groundModelAnswer({ ...request, records: [
    { ...trade, stopLineAt: '2026-12-02 22:55:00', prices: null },
  ] }, raw, ['E1'])
  const evidence = answer.blocks[0]
  assert.match(evidence.text, /22:55:00.*停做线/)
  assert.match(evidence.text, /距上一笔净亏平仓 98 秒/)
  assert.doesNotMatch(evidence.text, /止损|距停做线/)
}

export function testSuppressesUnverifiedStopLineAndStopFillClaims() {
  const answer = groundModelAnswer({
    ...request, records: [{ ...trade, afterStop: false, stopLineAt: null, gapSeconds: null, prices: null }],
  }, { ...raw, blocks: [{ title: '停做线触发', text: '这笔有止损成交。TRD-368 为做空。', evidence: ['E1'] }] }, ['E1'])
  assert.deepEqual(answer.blocks, [{ text: 'TRD-368 为做空。', evidence: ['E1'] }])
}

export function testRiskPrescriptionsStayOutOfTheConclusionAndSuggestedQuestion() {
  const answer = groundModelAnswer(request, {
    blocks: [{ text: '重进必须等待 300 秒。样本只有一周。', evidence: [] }],
    followUps: ['重进阈值应该是 300 秒吗？'],
    actions: [],
  }, ['E1'])
  assert.doesNotMatch(JSON.stringify(answer), /300/)
  assert.deepEqual(answer.actions, [stopLineDraft(['E1'])])
}

export function testStopRegistrationDoesNotInheritTheReentryTopicFromScopeOrResponse() {
  const answer = groundModelAnswer({ ...request, question: '本周的11笔交易哪个没有登记止损' }, {
    blocks: [
      { title: '止损登记情况', text: 'TRD-368 没有 initialStop 或 recordedStop。', evidence: ['E1'] },
      { title: '停做线后的重进', text: 'TRD-368 开在停做线触发之后。', evidence: ['E1'] },
    ],
    actions: [{ action: '触发停做线后停止开仓。', criteria: '0 笔。', evidence: ['E1'] }],
  }, [])
  assert.deepEqual(answer.blocks, [{ title: '止损登记情况', text: 'TRD-368 没有 初始止损价 或 记录止损价。', evidence: ['E1'] }])
  assert.deepEqual(answer.actions, [])
}
