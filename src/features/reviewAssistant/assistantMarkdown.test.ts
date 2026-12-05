import assert from 'node:assert/strict'
import { assistantMarkdownSections, normalizeAssistantMarkdown, parseAssistantMarkdown } from './assistantMarkdown'
import { filterFinancialText } from './verifiedAgentFacts'

export function testTradingTableKeepsRowsAndColumnsThroughFinancialValidation() {
  const header = '| 记录 | 品种 / 策略 | 净盈亏 | 截图数 | 实际R |'
  const rows = Array.from({ length: 10 }, (_, index) =>
    `| TRD-${367 + index} | EURUSD \\| 确认后进场 | **+$204.68** | ${index + 2} | -2.2 |`)
  const table = [header, '| --- | --- | ---: | ---: | ---: |', ...rows].join('\n')
  const input = '## 逐笔复盘缺项\n\n' + table + '\n\n净盈亏共 +$1234。依据来自原交易。'
  const filtered = filterFinancialText(input)
  const tokens = parseAssistantMarkdown(filtered.text)
  assert.equal(filtered.removed, true)
  assert.equal(tokens.filter(item => item.type === 'tr_open').length, 11)
  assert.equal(tokens.filter(item => item.type === 'td_open').length, 50)
  assert.equal(tokens.filter(item => item.type === 'inline' && item.content === '待核对').length, 20)
  assert(tokens.some(item => item.type === 'inline' && item.content === 'EURUSD | 确认后进场'))
  assert(tokens.some(item => item.type === 'inline' && item.content === '11'))
  assert.match(filtered.text, /TRD-376/)
  assert.match(filtered.text, /依据来自原交易。/)
  assert.doesNotMatch(filtered.text, /\$204\.68|\$1234|-2\.2/)
  assert.deepEqual(filterFinancialText(filtered.text), { text: filtered.text, removed: false })
}

export function testHeadingsChineseListsAndNestedBlocksKeepReadingOrder() {
  const input = [
    '**结论先行**', '正文。', '', '##下一步', '3、先确认结构', '   • 检查子级确认',
    '', '> 参考来源', '', '~~~text', '##不拆分代码', '~~~', '', '### 后续建议', '需要时回到 [[REF1]]。'
  ].join('\r\n')
  const sections = assistantMarkdownSections(input)
  assert.equal(sections.length, 3)
  assert.match(sections[0], /^### 结论先行/)
  assert.match(sections[1], /##不拆分代码/)
  assert.match(sections[2], /\[\[REF1\]\]/)
  const tokens = parseAssistantMarkdown(normalizeAssistantMarkdown(input))
  assert.equal(tokens.find(item => item.type === 'ordered_list_open')?.attrGet('start'), 3)
  assert(tokens.some(item => item.type === 'bullet_list_open' && item.level > 0))
  assert(tokens.some(item => item.type === 'blockquote_open'))
  assert(tokens.some(item => item.type === 'fence'))
}

export function testHistoricalHeaderOnlyTablesAreDetectableAndHtmlRemainsText() {
  const tokens = parseAssistantMarkdown('| 记录 | 缺失内容 |\n| --- | --- |\n\n<img src="https://example.invalid/icon">')
  assert(tokens.some(item => item.type === 'table_open'))
  assert(!tokens.some(item => item.type === 'tbody_open'))
  assert(!tokens.some(item => item.type === 'html_block'))
}
