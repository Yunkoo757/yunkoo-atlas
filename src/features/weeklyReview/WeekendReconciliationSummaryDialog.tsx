import { useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { formatWeeklyReviewRange } from '@/data/weeklyReviews'
import { ICON_SM } from '@/icons/iconSize'
import { saveReconciliationSummary, type ReconciliationSummaryPreview } from './saveReconciliationSummary'
import { reconciliationCounts } from './weekendReview'

export function WeekendReconciliationSummaryDialog({ preview, opener, onClose, onSaved }: {
  preview: ReconciliationSummaryPreview
  opener: HTMLElement | null
  onClose(): void
  onSaved(): void
}) {
  const applying = useRef(false)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [adoptAction, setAdoptAction] = useState(false)
  const apply = async () => {
    if (applying.current) return
    applying.current = true
    setBusy(true)
    setIssue('')
    try {
      await saveReconciliationSummary(preview, adoptAction)
      onSaved()
    } catch (error) {
      setIssue(error instanceof Error ? error.message : '无法保存对账摘要，请重试。')
    } finally {
      applying.current = false
      setBusy(false)
    }
  }
  return <ModalShell title="预览对账摘要" description={formatWeeklyReviewRange(preview.target.weekStart)}
    busy={busy} dismissible={!busy} returnFocusTo={opener} onClose={onClose} footer={<>
      <Button size="lg" variant="bordered" onClick={onClose} disabled={busy}>取消</Button>
      <Button size="lg" variant="primary" onClick={() => void apply()} disabled={busy} busy={busy}>保存对账摘要</Button>
    </>}>
    <div className="wr-weekend-draft-preview">
      <dl className="wr-summary-preview-metrics">
        {reconciliationCounts(preview.summary).map(([label, count]) => (
          <div key={label}><dt>{label}</dt><dd>{count}</dd></div>
        ))}
      </dl>
      {preview.action && <section aria-label="下周行动建议">
        <header><h3>下周行动建议</h3>
          <Button variant="bordered" size="sm" aria-pressed={adoptAction} disabled={busy}
            onClick={() => setAdoptAction(value => !value)}>
            {adoptAction && <Check size={ICON_SM} aria-hidden />}
            {adoptAction ? '已选择采用下周行动建议' : '同时采用下周行动建议'}
          </Button></header>
        <dl className="wr-summary-preview-action">
          <div><dt>要做的一件事</dt><dd>{preview.action.action}</dd></div>
          <div><dt>验收标准</dt><dd>{preview.action.criteria}</dd></div>
        </dl>
      </section>}
      {issue && <InlineStatus tone="error" title={issue} />}
    </div>
  </ModalShell>
}
