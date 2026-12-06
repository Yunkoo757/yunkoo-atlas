import assert from 'node:assert/strict'
import { isSystemReviewQuestion, readSystemReviewAnswer, requestedSystemNavigation } from './systemReview'
import { indexSystemRules, type SystemRuleVersion } from './systemRules'

const handbook = [
  '# 隔离样例', '## 报价', '| XAUUSD | `TEST:XAUUSD` |',
  ...[1, 2, 3, 4, 5].flatMap(number => [`### 导航 ${number}`, `核对本导航示例 ${number}。`]),
  '## 附录', '等待实际依据。',
].join('\n')
const version: SystemRuleVersion = { id: 'version-a', label: '样例版', fileName: '隔离.md', markdown: handbook }
const index = indexSystemRules(handbook)
const evidence = [
  { id: 'E0', label: '记录' },
  { id: 'I1', label: '4H 原图', assetId: 'image-4h' },
  { id: 'I2', label: '15M 原图', assetId: 'image-15m' },
  { id: 'I3', label: '1M 原图', assetId: 'image-1m' },
  { id: 'I4', label: '5M 原图', assetId: 'image-5m' },
]
const context = { version, index, evidence, trade: { id: 'record-a', symbol: 'XAUUSD' },
  executionKnown: true, expectedQuote: 'TEST:XAUUSD' }
const positive = {
  navigation: 2, status: '符合', condition: 'standard', reason: '对应标注明确。',
  ruleIds: [index.excerpts.find(rule => rule.navigation === 2)!.id],
  executionRef: 'E0', quote: 'TEST:XAUUSD',
  observations: ['4H', '15M', '1M'].map((timeframe, index) => ({ id: `I${index + 1}`, timeframe, when: 'by-decision', detail: '模拟证据' })),
}

export function testTradingSystemQuestionAndAllNavigationOriginals() {
  assert(isSystemReviewQuestion('按我的交易系统核对这笔'))
  assert(isSystemReviewQuestion('按导航 4 核对这笔'))
  assert(isSystemReviewQuestion('用我的交易系统导航3复盘当前记录'))
  assert(!isSystemReviewQuestion('按我的交易系统核对这笔并整理本周标签'))
  assert.equal(requestedSystemNavigation('查看我的交易系统导航 4'), 4)
  assert.equal(index.navigations.size, 5)
  assert.equal(index.quotes.get('XAUUSD'), 'TEST:XAUUSD')
  for (const rule of index.excerpts) assert.equal(handbook.split('\n')[rule.line - 1], rule.text)
  assert.throws(() => indexSystemRules(handbook + '\n### 导航 2\n重复'))
}

export function testTradingSystemRejectsWrongRuleQuoteAndLaterEvidence() {
  const answer = (result: unknown, options = context) => readSystemReviewAnswer(JSON.stringify(result), options)
  const pass = answer(positive)
  assert.equal(pass.blocks[0].title, '符合 · 导航 2')
  assert.equal(pass.systemReview?.versionId, 'version-a')
  assert.equal(pass.systemReview?.evidence?.[0].assetId, 'image-4h')
  assert.equal(pass.actions.length, 0)
  const later = { ...positive, observations: positive.observations.map(row => row.id === 'I1' ? { ...row, when: 'after' } : row) }
  assert.match(answer(later).blocks[0].text, /4H/)
  for (const invalid of [{ condition: undefined }, { condition: 'unknown' }, { quote: 'OTHER:XAUUSD' }, { ruleIds: [...positive.ruleIds, 'R9999'] }, { executionRef: 'I1' }]) {
    assert.equal(answer({ ...positive, ...invalid }).blocks[0].title, '证据不足 · 导航 2')
  }
}

export function testNavigationFiveNeedsItsOwnEvidenceAndDeviationNeedsAnAction() {
  const result = { ...positive, navigation: 5, ruleIds: [index.excerpts.find(rule => rule.navigation === 5)!.id] }
  const partial = readSystemReviewAnswer(JSON.stringify(result), context)
  assert.match(partial.blocks[0].text, /5M/)
  const deviation = { ...result, status: '偏离', decisiveFrame: '5M', observations: [{ id: 'I4', timeframe: '5M', when: 'by-decision', detail: '模拟暂停状态' }] }
  assert.equal(readSystemReviewAnswer(JSON.stringify(deviation), context).blocks[0].title, '偏离 · 导航 5')
  assert.equal(readSystemReviewAnswer(JSON.stringify(deviation), { ...context, executionKnown: false }).blocks[0].title, '证据不足 · 导航 5')
}

export function testNavigationTwoAndFiveVerdictsDependOnDecisionEvidence() {
  for (const navigation of [2, 5]) {
    const base = { ...positive, navigation, ruleIds: [index.excerpts.find(rule => rule.navigation === navigation)!.id],
      observations: [...positive.observations, { id: 'I4', timeframe: '5M', when: 'by-decision', detail: '参考周期的当时结构。' }] }
    const title = (changes: Record<string, unknown>) => readSystemReviewAnswer(JSON.stringify({ ...base, ...changes }), context).blocks[0].title
    assert.equal(title({}), '符合 · 导航 ' + navigation)
    assert.equal(title({ status: '偏离', decisiveFrame: '15M' }), '偏离 · 导航 ' + navigation)
    assert.equal(title({ observations: base.observations.slice(0, 1) }), '证据不足 · 导航 ' + navigation)
    for (const condition of [undefined, ['standard'], 'unsure']) assert.equal(title({ condition }), '证据不足 · 导航 ' + navigation)
  }
}

export function testRemainingNavigationPathsRequireDecisionEvidenceAndTheirOwnRules() {
  for (const [navigation, path] of [[1, '顺势对齐'], [3, '3-2'], [4, '右侧新位置']] as const) {
    const ruleId = index.excerpts.find(rule => rule.navigation === navigation)!.id
    const observations = positive.observations.map(row => ({ ...row, ruleId, finding: 'supports' }))
    const base = { ...positive, navigation, path, ruleIds: [ruleId], observations }
    const check = (change: Record<string, unknown>) => readSystemReviewAnswer(JSON.stringify({ ...base, ...change }), context)
    assert.equal(check({}).blocks[0].title, '符合 · 导航 ' + navigation)
    assert.equal(check({ status: '偏离', decisiveFrame: '15M', observations: observations.map(row => row.timeframe === '15M' ? { ...row, finding: 'conflicts' } : row) }).blocks[0].title, '偏离 · 导航 ' + navigation)
    for (const change of [{ observations: positive.observations }, { status: '偏离', decisiveFrame: '15M' }, { path: '猜测' }, { path: undefined }, { observations: base.observations.slice(1) },
      { ruleIds: positive.ruleIds }, { status: '偏离', decisiveFrame: '5M' }]) {
      assert.equal(check(change).blocks[0].title, '证据不足 · 导航 ' + navigation)
    }
    assert.equal(check({}).systemReview?.rules?.[0].navigation, navigation)
    assert.equal(check({}).systemReview?.evidence?.[0].assetId, 'image-4h')
  }
}
