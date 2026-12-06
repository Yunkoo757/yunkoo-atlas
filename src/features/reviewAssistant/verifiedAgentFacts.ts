import { fmtMoney, fmtR } from '@/lib/format'
import type { AssistantContext } from './conversationEvidence'
import type { ReviewAnswerBlock, ReviewAnswerFact, ReviewEvidenceItem } from './contracts'
import { normalizeAssistantMarkdown, parseAssistantMarkdown } from './assistantMarkdown'

const directMetric = /^(?:请(?:问|查一下)?\s*)?(?:(本周|这周|当前范围|这笔|这单|(?:TRD|CAS|BT|BKT)-\d+)\s*的?\s*)?(净盈亏|净盈利|盈亏|佣金|手续费|平均\s*R|(?:实际\s*)?R\s*倍数|平仓笔数|胜率)\s*(?:是)?(?:多少|几笔)?[？?。]?$/i
const financialNumber = /(?:[$€£¥￥]\s*[+−-]?\d|\b(?:USD|USDT|EUR|CNY)\s*[+−-]?\d|\d\s*(?:美元|美金|欧元|元|USDT\b|USD\b|R\b|%|％)|(?:净盈亏|盈利|亏损|手续费|佣金|胜率|平仓|止损价|成交价)\s*(?:为|是|共|：|:)?\s*[+−-]?\d)/iu
const financialColumn = /盈亏|利润|毛利|净利|盈利|亏损|佣金|手续费|费用|胜率|回撤|余额|滑点|(?:入场|出场|止损|成交|开仓|平仓)价|(?:平均|实际|净)\s*R\b|\bR\b/i
const numericCell = /^\s*[*_`]*[+−-]?\d[\d.,\s]*[*_`]*\s*$/

function tableCells(line: string) {
  const prefix = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(line)![0]
  const cells = line.slice(prefix.length).split(/(?<!\\)\|/)
  const first = cells[0].trim() ? 0 : 1
  return { prefix, cells, first }
}

export function filterFinancialText(text: string): { text: string; removed: boolean } {
  const normalized = normalizeAssistantMarkdown(text)
  const lines = normalized.split('\n')
  const tables = new Set<number>()
  let removed = false
  for (const token of parseAssistantMarkdown(normalized)) {
    if (token.type !== 'table_open' || !token.map) continue
    const [start, end] = token.map
    const header = tableCells(lines[start])
    const columns = header.cells.slice(header.first).map(cell => financialColumn.test(cell.replace(/[*_`|]/g, '').trim()))
    for (let index = start; index < end; index++) {
      tables.add(index)
      if (index === start + 1) continue
      const { prefix, cells, first } = tableCells(lines[index])
      lines[index] = prefix + cells.map((cell, column) => {
        if (!financialNumber.test(cell) && !(index > start && columns[column - first] && numericCell.test(cell))) return cell
        removed = true
        return ' 待核对 '
      }).join('|')
    }
  }
  const result = lines.map((line, index) => tables.has(index) ? line : (line.match(/[^。！？]+[。！？]?|[。！？]/g) ?? [])
    .filter(sentence => {
      if (!financialNumber.test(sentence)) return true
      removed = true
      return false
    }).join('')).join('\n')
  return { text: removed ? result.trim() : text, removed }
}

function recordFacts(record: ReviewEvidenceItem): ReviewAnswerFact[] {
  return [
    { label: '净盈亏', value: record.netUsd == null ? '待核对' : fmtMoney(record.netUsd, 'USD'), private: true },
    { label: '佣金', value: record.feeUsd == null ? '待核对' : fmtMoney(record.feeUsd, 'USD').replace(/^\+/, ''), private: true },
    { label: '实际 R', value: record.r == null ? '待核对' : fmtR(record.r, 4) },
  ]
}

export function answerDirectAgentMetric(question: string, context: AssistantContext): ReviewAnswerBlock | undefined {
  const match = directMetric.exec(question.trim())
  if (!match) return undefined
  const [, requested, field] = match
  const summary = context.summary
  const record = summary.type.startsWith('single-') && context.records.length === 1 ? context.records[0] : undefined
  if (record && (!requested || ['这笔', '这单', record.displayRef.toUpperCase()].includes(requested.toUpperCase()))) {
    const index = /佣金|手续费/.test(field) ? 1 : /R/i.test(field) ? 2 : /盈亏|盈利/.test(field) ? 0 : -1
    const fact = recordFacts(record)[index]
    if (fact && !/平均/.test(field)) return { title: record.displayRef, text: '按当前记录核算。', verified: true, evidence: [record.ref], facts: [fact] }
  }
  if (requested && !['本周', '这周', '当前范围'].includes(requested)) return undefined
  if (summary.type !== 'weekly-trades' && (summary.type !== 'workbench' || summary.kind !== 'journal')) return undefined
  if ((requested === '本周' || requested === '这周') && summary.type !== 'weekly-trades') return undefined
  const facts: ReviewAnswerFact[] = []
  if (/盈亏|盈利/.test(field)) facts.push({ label: '净盈亏', value: summary.usdNet == null ? '待核对' : fmtMoney(summary.usdNet, 'USD'), private: true })
  if (/平均\s*R/i.test(field)) facts.push({ label: '平均 R', value: summary.averageR == null ? '待核对' : fmtR(summary.averageR, 4) })
  if (field === '平仓笔数') facts.push({ label: '平仓交易', value: `${summary.closed} 笔` })
  if (field === '胜率') facts.push({ label: '胜率', value: summary.winRate == null ? '待核对' : summary.winRate.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + '%' })
  return facts.length ? { text: '按当前交易范围核算。', verified: true, evidence: [], facts } : undefined
}

export function filterModelFinancialClaims(block: ReviewAnswerBlock, records: readonly ReviewEvidenceItem[],
  verifiedOpening?: string,
): ReviewAnswerBlock {
  const title = block.title && !financialNumber.test(block.title) ? block.title : undefined
  const filtered = filterFinancialText(block.text)
  if (title === block.title && !filtered.removed) return block
  const facts = records.filter(record => block.evidence.includes(record.ref)).slice(0, 2).flatMap(record =>
    recordFacts(record).filter(fact => fact.value !== '待核对').map(fact => ({ ...fact, label: `${record.displayRef} · ${fact.label}` })),
  )
  const text = filtered.text.trim() || (facts.length ? '以下数值来自 Atlas 当前记录。' : '现有证据不足以核实这些数值。')
  const keepOpening = verifiedOpening && !filterFinancialText(verifiedOpening).removed &&
    !text.replace(/^(?:\*\*|__)/, '').startsWith(verifiedOpening)
  return {
    ...block, title, text: keepOpening ? `${verifiedOpening} ${text}` : text,
    ...(facts.length ? { facts } : {}),
  }
}
