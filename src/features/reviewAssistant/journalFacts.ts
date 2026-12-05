import { CONVICTION_META, MISS_REASON_META, normalizeTimeframe, type Trade } from '@/data/trades'
import { resolveTradeCashCurrencyFact } from '@/lib/cashCurrency'
import { fmtMoney, fmtPrice, fmtR } from '@/lib/format'
import { NARRATIVE_PRESETS, PSYCHOLOGY_PRESETS } from '@/lib/tradeView'
import type { ReviewAnswer, ReviewEvidenceItem } from './contracts'
import { REVIEW_JOURNAL_FIELD_LABELS, type ReviewJournalField } from './journalFieldsContract'

export const cashJournalFields = new Set<ReviewJournalField>(['recordedPnl', 'gross', 'financing', 'recordedRisk'])

function price(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value) && value !== 0 ? fmtPrice(value) : undefined
}

export function journalFacts(trade: Trade, execution?: Trade): Partial<Record<ReviewJournalField, string>> {
  const actual = execution ?? (trade.tradeKind === 'case' ? undefined : trade)
  const settlement = actual?.settlement
  const cash = resolveTradeCashCurrencyFact(trade)
  const entries: Partial<Record<ReviewJournalField, string | null | undefined>> = {
    timeframe: normalizeTimeframe(trade.timeframe),
    narrative: NARRATIVE_PRESETS.find(preset => preset.value === trade.narrative)?.label ?? trade.narrative,
    psychology: PSYCHOLOGY_PRESETS.find(preset => preset.value === trade.psychology)?.label ?? trade.psychology,
    conviction: CONVICTION_META[trade.conviction]?.label,
    tags: trade.tags.join('、'),
    violations: trade.mistakeTags.join('、'),
    missReason: trade.status === 'missed' && trade.missReason ? MISS_REASON_META[trade.missReason]?.label : undefined,
    opportunityR: trade.status === 'missed' && trade.rMultiple != null ? fmtR(trade.rMultiple) : undefined,
    recordedEntry: price(trade.entry),
    recordedExit: price(trade.exit),
    recordedPnl: trade.pnl != null ? fmtMoney(trade.pnl, cash.currency) + (cash.currency === null ? '（币种待核对）' : '') : undefined,
    gross: settlement?.gross != null ? fmtMoney(settlement.gross, settlement.currency) : undefined,
    financing: settlement?.financing != null ? fmtMoney(settlement.financing, settlement.currency) : undefined,
    recordedRisk: actual?.openingRisk && !actual.openingRisk.confirmedAt ? fmtMoney(actual.openingRisk.amountUsd, 'USD') : undefined,
  }
  return Object.fromEntries(Object.entries(entries).flatMap(([field, value]) =>
    value?.trim() ? [[field, value.trim().slice(0, 360)]] : []))
}

const NON_LOOKUP_INTENT = /为什么|为何|分析|诊断|建议|应该|如何改|怎么改|胜率|平均|分别统计|去掉|去除|删掉|删除|移除|清除|清空|改为|改成|改一下|修改|替换|合并|加上|添加|补上|换大|换小|不要|别用|没意义|没有意义|有没有必要|能不能|可以吗|要不要|是不是|我觉得|感觉|帮我|我是让你|不是让你|不对|重命名|整理/

export function requestedJournalFields(question: string): ReviewJournalField[] {
  if (NON_LOOKUP_INTENT.test(question)) return []
  const specs: [ReviewJournalField, RegExp][] = [
    ['timeframe', /周期|级别|时间框架/], ['narrative', /叙事/], ['psychology', /心理|情绪状态/],
    ['conviction', /信心|确信度/], ['violations', /错误\s*[/／]?\s*违规|错误标签|违规|错因/],
    ['tags', /标签/], ['missReason', /错过原因|错过理由/],
    ['opportunityR', /错过.{0,6}R|潜在\s*R/i],
    ['recordedEntry', /(?:记录|登记|计划)(?:的)?(?:入场价|开仓价)/],
    ['recordedExit', /(?:记录|登记|计划)(?:的)?(?:出场价|平仓价)/],
    ['brokerEntry', /(?:券商|实际)(?:的)?(?:入场价|开仓价|开仓成交价)|开仓成交价/],
    ['brokerExit', /(?:券商|实际)(?:的)?(?:出场价|平仓价|平仓成交价)|平仓成交价/],
    ['gross', /扣费前|扣佣前|毛盈亏|毛利润/], ['financing', /隔夜利息|隔夜费|融资费用/],
    ['recordedPnl', /(?:原币|登记|记录)(?:的)?(?:净)?盈亏/],
    ['recordedRisk', /(?:登记|未确认)(?:的)?计划风险/],
    ['strategy', /(?:登记|绑定|哪(?:个|种)?|什么|的)策略|策略(?:是什么|呢|是哪个)|导航\s*(?:是)?\s*(?:第)?几|(?:哪个|哪种|第几)\s*导航/],
    ['session', /(?:登记|哪个|什么|的)时段|(?:交易)?时段(?:是什么|呢|是哪个)/],
  ]
  const fields = specs.filter(([, pattern]) => pattern.test(question)).map(([field]) => field)
  return fields.includes('violations') && !/普通标签/.test(question) ? fields.filter(field => field !== 'tags') : fields
}

export function journalFieldValue(row: ReviewEvidenceItem, field: ReviewJournalField): string | undefined {
  if (field === 'strategy') return row.strategyName ?? undefined
  if (field === 'session') return row.session ?? undefined
  if (field === 'brokerEntry') return price(row.prices?.brokerEntry)
  if (field === 'brokerExit') return price(row.prices?.brokerExit)
  return row.journal?.[field]
}

export function journalFieldsAnswer(rows: ReviewEvidenceItem[], fields: ReviewJournalField[], eligibleCount: number): ReviewAnswer {
  if (!rows.length) return { blocks: [{ title: '交易登记', text: '当前范围没有可核对的交易记录。', evidence: [] }], actions: [] }
  if (rows.length === 1) {
    const [row] = rows
    return { blocks: [{ title: `${row.displayRef} 的交易登记`, text: '', facts: fields.map(field => ({
      label: REVIEW_JOURNAL_FIELD_LABELS[field], value: journalFieldValue(row, field) ?? '未提供',
      ...(cashJournalFields.has(field) ? { private: true } : {}),
    })), evidence: [row.ref] }], actions: [] }
  }
  return { blocks: fields.map(field => ({
    title: REVIEW_JOURNAL_FIELD_LABELS[field],
    text: eligibleCount > rows.length ? `显示 ${eligibleCount} 笔中的 ${rows.length} 笔，可限定策略、时段或品种继续核对。` : '',
    facts: rows.map(row => ({ label: row.displayRef, value: journalFieldValue(row, field) ?? '未提供',
      ...(cashJournalFields.has(field) ? { private: true } : {}),
    })),
    evidence: rows.map(row => row.ref),
  })), actions: [] }
}
