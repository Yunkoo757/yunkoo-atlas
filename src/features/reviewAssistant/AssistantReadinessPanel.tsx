import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import type { Trade } from '@/data/trades'
import type { AssistantContext } from './conversationEvidence'
import { REVIEW_GAP_KEYS, REVIEW_GAP_LABELS } from './contracts'
import { filteredReadiness, READINESS_FILTER_GAPS, type ReadinessFilter } from './weeklyReviewQuestion'
import { AssistantRecordList } from './AssistantRecordList'

export function AssistantReadinessPanel({ context, filter, open, onToggle, onTrade }: {
  context: AssistantContext
  filter: ReadinessFilter
  open: boolean
  onToggle(open: boolean): void
  onTrade(trade: Trade): void
}) {
  const audit = context.weeklyReadiness
  if (!audit) return null
  const rows = filteredReadiness(context, filter)
  if (!audit.checked || (!rows.length && filter !== 'all')) return null
  const reportFields = filter === 'all' ? REVIEW_GAP_KEYS : READINESS_FILTER_GAPS[filter]
  const counts = reportFields.filter(key => audit.counts[key] > 0).map(key => `${REVIEW_GAP_LABELS[key]} ${audit.counts[key]} 条`)
  const describe = new Map(rows.map(row => [row.trade.id, [
    ...row.gaps.map(key => REVIEW_GAP_LABELS[key]), ...(row.provisional ? ['待核对归属周次'] : []),
  ].join(' · ')]))
  return <section className="assistant-readiness" aria-label="复盘资料缺项">
    {rows.length ? <>
      <details className="assistant-answer-evidence" open={open} onToggle={event => onToggle(event.currentTarget.open)}>
        <DisclosureSummary>复盘资料缺项 <span>{rows.length} 条</span></DisclosureSummary>
        <p className="assistant-meta assistant-readiness-summary">{counts.join(' · ')}</p>
        <AssistantRecordList trades={rows.map(row => row.trade)} describe={trade => describe.get(trade.id) ?? ''} onEvidence={onTrade} />
        {audit.provisional > 0 && <p className="assistant-meta">待归属记录按开仓日期列出，供核对平仓日期。</p>}
      </details>
      {!open && counts.length > 0 &&
        <p className="assistant-meta assistant-readiness-summary">{counts.join(' · ')}</p>}
    </> : <p className="assistant-meta">已核对 {audit.checked} 条记录，当前字段均已填写。</p>}
  </section>
}
