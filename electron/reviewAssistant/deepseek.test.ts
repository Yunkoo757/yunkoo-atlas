import assert from 'node:assert/strict'
import { createDeepSeekProvider, extractStreamingPreview, readDiagnosisEvidence, readReentryEvidence } from './deepseek'
import { readReviewQuestion } from './questionWire'
import { STOP_LINE_DRAFT } from '../../src/features/reviewAssistant/stopLinePolicy'
import { REVIEW_GAP_KEYS } from '../../src/features/reviewAssistant/contracts'

const evidence = readReentryEvidence({
  type: 'loss-reentry', weekStart: '2026-11-30', closed: 10, fast: 3, afterStop: 3, tradingDayStartHour: 6,
  note: 'secret note', apiKey: 'secret API key',
  episodes: [{ day: '2026-12-02', symbol: 'EURUSD', triggerTime: '23:00:19',
    fastIntervalsSeconds: [98,222], openingsAfterStop: 3, orderId: 'private ID' }],
})
const valid = { observation: '回看停做后的重进。', action: '记下停做时间。', criteria: '逐笔核对触发后的开仓。' }

export async function testWeeklyReadinessReachesTheModelWithoutNotesOrImages() {
  const counts = Object.fromEntries(REVIEW_GAP_KEYS.map(key => [key, key === 'screenshotOnly' ? 1 : 0]))
  const summary = {
    type: 'weekly-trades', weekStart: '2026-11-30', closed: 10, missed: 1, usdNet: 322.97, usdCount: 10,
    averageR: 0.65, rCount: 10, unresolved: 0, largestLossR: -2.29, reentry: evidence,
    readiness: { checked: 11, affected: 1, provisional: 0, counts, note: 'private note' },
  }
  const request = readReviewQuestion({
    id: 'weekly-readiness-01', prompt: 'weekly-trades', question: '诊断这周交易情况', history: [], summary,
    records: [{
      ref: 'E1', displayRef: 'TRD-368', symbol: 'EURUSD', side: 'short', status: 'loss',
      opened: null, closed: null, netUsd: -83.2, r: -1.66, feeUsd: null, plannedRiskUsd: null,
      afterStop: false, gapSeconds: null, reviewGaps: ['screenshotOnly', 'private image'], note: 'private note', prices: null,
    }],
  }, readDiagnosisEvidence)
  assert.throws(() => readDiagnosisEvidence({ ...summary, readiness: { ...summary.readiness, affected: 12 } }))
  const provider = createDeepSeekProvider(async (_url, options) => {
    const { messages } = JSON.parse(String(options?.body))
    const payload = JSON.parse(messages.at(-1).content)
    assert.deepEqual(payload.summary.readiness.counts, counts)
    assert.deepEqual(payload.records[0].reviewGaps, ['screenshotOnly'])
    assert(!JSON.stringify(messages).includes('private'))
    assert(messages[0].content.includes('仅有截图 1 条'))
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      blocks: [{ text: '执行原因还有待当时判断核对。', evidence: [] }], actions: [],
    }) } }] })
  })
  await provider.ask('deepseek-flash', 'fake-key', request, new AbortController().signal)
}

export async function testDeepSeekUsesOnlyProjectFieldsAndReturnsPlainDraft() {
  assert(!JSON.stringify(evidence).includes('secret'))
  assert(!JSON.stringify(evidence).includes('private ID'))
  const mock: typeof fetch = async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions')
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer mock-secret-key')
    assert.equal(options?.method, 'POST')
    const body = JSON.parse(String(options?.body))
    assert.deepEqual(JSON.parse(body.messages[1].content), evidence)
    assert.deepEqual(body.response_format, { type: 'json_object' })
    assert(!String(options?.body).includes('mock-secret-key'))
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(valid) } }] })
  }
  const draft = await createDeepSeekProvider(mock).generate('deepseek-flash', 'mock-secret-key', evidence)
  assert.deepEqual(draft, { ...valid, ...STOP_LINE_DRAFT })
}

export async function testDeepSeekHandlesAuthAndInvalidOutputWithoutLeakingSecrets() {
  const auth = createDeepSeekProvider(async () => new Response('server echoes mock-secret-key', { status: 401 }))
  await assert.rejects(auth.generate('deepseek-flash', 'mock-secret-key', evidence), error =>
    error instanceof Error && /密钥/.test(error.message) && !error.message.includes('mock-secret-key'))
  const invalid = createDeepSeekProvider(async () => Response.json({ choices: [{ message: { content: '   ' } }] }))
  await assert.rejects(invalid.generate('deepseek-flash', 'mock-secret-key', evidence), /未返回可用草稿/)
  const models = createDeepSeekProvider(async (url) => {
    assert.equal(url,'https://api.deepseek.com/models')
    return Response.json({ data:[{ id:'deepseek-flash' }] })
  })
  await models.test('deepseek-flash','mock-secret-key')
  await assert.rejects(models.test('removed-model','mock-secret-key'),/不在/)
}

export async function testDiagnosisPromptsReachTheModelWithOnlyAllowedEvidence() {
  const weekly = readDiagnosisEvidence({
    type: 'weekly-trades', weekStart: '2026-11-30', closed: 10, missed: 1, usdNet: 322.97, usdCount: 10,
    averageR: 0.65, rCount: 10, unresolved: 0, largestLossR: -2.29, reentry: evidence,
    trades: [{ id: 'private order' }],
  })
  const tradeFacts = {
    type: 'single-trade', kind: 'live', status: 'loss', side: 'short', opened: true, closed: true, settlement: true,
    confirmedRiskUsd: 50, netUsd: -83.2, resultR: -1.66, reentry: { gapSeconds: 98, afterStop: true },
    note: 'private original note',
  }
  const single = readDiagnosisEvidence({ ...tradeFacts, excerpt: '用户确认过的文字摘录' })
  assert(!JSON.stringify(weekly).includes('private'))
  assert(!JSON.stringify(single).includes('private'))
  assert(!JSON.stringify(readDiagnosisEvidence(tradeFacts)).includes('excerpt'))
  assert.throws(() => readDiagnosisEvidence({ ...tradeFacts, excerpt: 'x'.repeat(801) }), /摘要格式/)
  assert.throws(() => readDiagnosisEvidence({ ...tradeFacts, type: 'single-case' }), /摘要格式/)
  const custom = '解读写两条，再给一条行动。'
  const provider = createDeepSeekProvider(async (_url, options) => {
    const request = JSON.parse(String(options?.body))
    assert(request.messages[0].content.endsWith(custom))
    assert(request.messages[0].content.includes('只返回 JSON'))
    assert(request.messages[0].content.includes('已明确这笔开仓发生在停做线触发之后'))
    assert(request.messages[0].content.includes('不能评价用户是否写过'))
    assert.deepEqual(JSON.parse(request.messages[1].content), single)
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(valid) } }] })
  })
  assert.deepEqual(await provider.generate('deepseek-flash', 'mock-secret-key', single, custom), { ...valid, ...STOP_LINE_DRAFT })
  const weeklyModel = createDeepSeekProvider(async (_url, options) => {
    const { messages } = JSON.parse(String(options?.body))
    assert(messages[0].content.includes('错过机会 1 笔'))
    assert(messages[0].content.includes('列出 2 次快速重进，列出的间隔 98、222 秒；同日触发后开仓 3 笔'))
    return Response.json({ choices: [{ message: { content: JSON.stringify(valid) } }] })
  })
  assert.deepEqual(await weeklyModel.generate('deepseek-flash', 'mock-secret-key', weekly, custom), { ...valid, ...STOP_LINE_DRAFT })
}

export async function testQuestionPreservesFollowUpContextAndChecksEvidenceReferences() {
  const input = {
    id: 'question-reentry-01', prompt: 'loss-reentry',
    question: 'TRD-368 为什么算重进？', history: [{ question: '哪笔需要回看？', answer: '先核对连亏后的开仓。' }],
    summary: evidence,
    records: [{
      ref: 'E1', displayRef: 'TRD-368', symbol: 'EURUSD', side: 'short', status: 'loss', opened: '2026-12-02 23:01:57',
      closed: '2026-12-02 23:07:45', netUsd: -83.2, r: -1.66, feeUsd: 10.4, plannedRiskUsd: null,
      position: { recorded: 2.08, opened: 2.08 }, strategyName: '导航4', session: '纽约盘',
      journal: { timeframe: '4H', psychology: 'FOMO', violations: '操作失误', note: 'private note' },
      afterStop: true, gapSeconds: 98, accountId: 'private account', note: 'private note',
    }],
  }
  const question = readReviewQuestion(input, readDiagnosisEvidence)
  assert.deepEqual(question.records[0].position, { recorded: 2.08, opened: 2.08 })
  assert.equal(question.records[0].strategyName, '导航4')
  assert.equal(question.records[0].session, '纽约盘')
  assert.deepEqual(question.records[0].journal, { timeframe: '4H', psychology: 'FOMO', violations: '操作失误' })
  const mock: typeof fetch = async (_url, options) => {
    const message = JSON.parse(String(options?.body)).messages
    assert(message[0].content.includes('TRD-368 对应 E1'))
    assert.equal(message[1].content, input.history[0].question)
    assert.equal(message[2].content, input.history[0].answer)
    assert.deepEqual(JSON.parse(message[3].content).records, question.records)
    assert(!message[3].content.includes('private'))
    const content = JSON.stringify({
      blocks: [{ text: '信号来自 98 秒的间隔。', evidence: ['E1', 'E100', 'E1'] }],
      actions: [{ action: '记下触发时间。', criteria: '触发后新增开仓 0 笔。', evidence: ['E1', 'E7'] }],
    })
    return Response.json({ choices: [{ message: { content } }] })
  }
  const answer = await createDeepSeekProvider(mock).ask('deepseek-flash', 'fake-key', question, new AbortController().signal)
  assert.deepEqual(answer.blocks[0]?.evidence, ['E1'])
  assert.deepEqual(answer.actions[0]?.evidence, ['E1'])
  assert.throws(() => readReviewQuestion({ ...input, records: [...input.records, input.records[0]] }, readDiagnosisEvidence))
  assert.throws(() => readReviewQuestion({ ...input, prompt: 'single-case' }, readDiagnosisEvidence))
  assert.throws(() => readReviewQuestion({ ...input, question: 'TRD-999 的记录？' }, readDiagnosisEvidence), /不在本次证据范围/)
  const incorrect = createDeepSeekProvider(async () => Response.json({ choices: [{
    message: { content: JSON.stringify({ blocks: [{ text: '另一笔交易。', evidence: ['E2'] }], actions: [] }) },
  }] }))
  await assert.rejects(incorrect.ask('deepseek-flash', 'fake-key', question, new AbortController().signal), /没有引用/)

  const controller = new AbortController()
  const transport: typeof fetch = async (_url, options) => await new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
  })
  const pending = createDeepSeekProvider(transport).ask('deepseek-flash', 'fake-key', question, controller.signal)
  controller.abort()
  await assert.rejects(pending, /已取消本次提问/)
}

export async function testStreamingAskExtractsPreviewAutoCitesMentionedRefsAndSkipsThinkingForReasoner() {
  const input = {
    id: 'question-stream-01', prompt: 'loss-reentry',
    question: '结合 TRD-368 诊断一下执行情况', history: [],
    summary: evidence,
    records: [{
      ref: 'E1', displayRef: 'TRD-368', symbol: 'EURUSD', side: 'short', status: 'loss',
      opened: '2026-12-02 23:01:57', closed: '2026-12-02 23:07:45',
      netUsd: -83.2, r: -1.66, feeUsd: 10.4, plannedRiskUsd: null,
      afterStop: true, gapSeconds: 98, prices: null,
    }],
  }
  const question = readReviewQuestion(input, readDiagnosisEvidence)
  const payloadJson = JSON.stringify({
    blocks: [
      { title: '结论摘要', text: 'TRD-368 在连亏后开仓，样本仅一周需继续观察。', evidence: [] },
      { title: '第二段', text: '记录已核对。', evidence: [] },
      { title: '第三段', text: '交易时段待核对。', evidence: [] },
      { title: '第四段', text: '仓位口径一致。', evidence: [] },
      { title: '第五段', text: '无额外费用异常。', evidence: [] },
      { title: '第六段', text: '用户自定义六段格式也能完整保留。', evidence: [] },
    ],
    actions: [],
  })
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const mid = Math.floor(payloadJson.length / 2)
      const chunk1 = `data: ${JSON.stringify({ choices: [{ delta: { content: payloadJson.slice(0, mid) } }] })}\n\n`
      const chunk2 = `data: ${JSON.stringify({ choices: [{ delta: { content: payloadJson.slice(mid) }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`
      controller.enqueue(encoder.encode(chunk1))
      controller.enqueue(encoder.encode(chunk2))
      controller.close()
    },
  })
  const events: string[] = []
  const provider = createDeepSeekProvider(async (_url, options) => {
    const body = JSON.parse(String(options?.body))
    assert.equal(body.stream, true)
    assert.equal('thinking' in body, false)
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const answer = await provider.ask('deepseek-reasoner', 'fake-key', question, new AbortController().signal, undefined, event => {
    events.push(`${event.phase}:${event.previewText ?? ''}`)
  })
  assert(events.some(item => item.startsWith('connecting:')))
  assert(events.some(item => item.startsWith('streaming:')))
  // 正文提及 TRD-368 自动补齐 E1，且 6 段完整保留不崩溃
  assert(answer.blocks.some(block => block.evidence.includes('E1')))
  assert(answer.blocks.some(block => block.text.includes('用户自定义六段格式')))
  assert.match(extractStreamingPreview('{"blocks":[{"title":"先看结论","text":"第一段内容'), /先看结论\n\n第一段内容/)
}

export async function testAgentStepStreamsToolCallsAndRespectsCustomBaseUrl() {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const lines = [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'compute_metrics', arguments: '{"group' } }] } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'By":"strategy"}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`,
        'data: [DONE]\n\n',
      ]
      for (const line of lines) controller.enqueue(encoder.encode(line))
      controller.close()
    },
  })
  const provider = createDeepSeekProvider(async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
    const body = JSON.parse(String(options?.body))
    assert.equal(body.stream, true)
    assert.equal('thinking' in body, false)
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const result = await provider.agentStep(
    'google/gemini-2.5-flash',
    'fake-key',
    { id: 'agent-step-01', messages: [{ role: 'user', content: '对比策略' }] },
    new AbortController().signal,
    () => {},
    'https://openrouter.ai/api/v1',
  )
  assert.equal(result.finishReason, 'tool_calls')
  assert.deepEqual(result.toolCalls, [{
    id: 'call_1',
    type: 'function',
    function: { name: 'compute_metrics', arguments: '{"groupBy":"strategy"}' },
  }])
}

export async function testAgentKeepsShortAnswerAfterVerboseStreamMetadata() {
  const encoder = new TextEncoder()
  const overhead = encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '测试用传输占位'.repeat(700) } }] })}\n\n`)
  assert(overhead.byteLength * 70 > 128 * 1024 * 6)
  let frames = 0
  let cancelled = false
  const provider = createDeepSeekProvider(async () => new Response(new ReadableStream({
    pull(controller) {
      if (frames++ < 70) controller.enqueue(overhead)
      else controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"已核对证据。"},"finish_reason":"stop"}]}\n\n'))
    },
    cancel() { cancelled = true },
  }), { headers: { 'Content-Type': 'text/event-stream' } }))
  const previews: string[] = []
  const result = await provider.agentStep('mock-vision', 'fake-key', {
    id: 'agent-stream-budget', messages: [{ role: 'user', content: '核对证据' }], thinkingMode: 'deep',
  }, new AbortController().signal, event => { if (event.previewText) previews.push(event.previewText) })
  assert.equal(result.content, '已核对证据。')
  assert.deepEqual(previews, ['已核对证据。'])
  assert(cancelled, 'finished stream does not wait for a gateway to close')
}

export async function testAgentRetriesOversizedStepOnceWithoutReturningPartialTools() {
  const bodies: Array<{ stream: boolean; max_tokens: number; messages: Array<{ content: string }> }> = []
  const provider = createDeepSeekProvider(async (_url, options) => {
    const body = JSON.parse(String(options?.body))
    bodies.push(body)
    if (bodies.length > 1) return Response.json({ choices: [{ message: { content: '保留当前证据并给出简短结论。' }, finish_reason: 'stop' }] })
    const partial = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'discarded', function: { name: 'plan_update_trades', arguments: '{}' } }] } }] }
    const oversized = { choices: [{ delta: { content: 'x'.repeat(25_000) } }] }
    return new Response([partial, oversized].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const result = await provider.agentStep('deepseek-chat', 'fake-key', {
    id: 'agent-compact-retry', thinkingMode: 'deep', messages: [{ role: 'system', content: '核对权限与范围。' },
      { role: 'user', content: '按本笔证据复盘' }],
  }, new AbortController().signal, () => {})
  assert.deepEqual(bodies.map(body => [body.stream, body.max_tokens]), [[true, 3600], [false, 1200]])
  assert.match(bodies[1].messages[0].content, /^核对权限与范围。/)
  assert.equal(bodies[1].messages[1].content, bodies[0].messages[1].content)
  assert.deepEqual(result.toolCalls, [])
  assert.equal(result.content, '保留当前证据并给出简短结论。')
}

export async function testAgentStopsAfterOneFailedCompactRetry() {
  let calls = 0
  const provider = createDeepSeekProvider(async () => {
    calls++
    return Response.json({ choices: [{ message: { content: '部分回答' }, finish_reason: 'length' }] })
  })
  await assert.rejects(provider.agentStep('mock', 'fake-key', {
    id: 'agent-length-twice', messages: [{ role: 'user', content: '核对证据' }],
  }, new AbortController().signal), /缩小核对范围或切换到快速模式/)
  assert.equal(calls, 2)
}
