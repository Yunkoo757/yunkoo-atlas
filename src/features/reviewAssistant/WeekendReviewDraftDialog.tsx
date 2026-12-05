import { useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { formatWeeklyReviewRange } from '@/data/weeklyReviews'
import { saveWeekendReviewDraft, type WeekendReviewPreview } from './commitReviewAction'

export function WeekendReviewDraftDialog({ preview, opener, onClose, onSaved }: {
  preview: WeekendReviewPreview & { paragraphs: string[] }
  opener: HTMLElement | null
  onClose(): void
  onSaved(): void
}) {
  const applying = useRef(false)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const hasNewAction = preview.before.commitmentText !== preview.after.commitmentText
  const apply = async () => {
    if (applying.current) return
    applying.current = true
    setBusy(true)
    setIssue('')
    try {
      await saveWeekendReviewDraft(preview)
      onSaved()
    } catch (error) {
      setIssue(error instanceof Error ? error.message : '无法写入草稿，请重试。')
    } finally {
      applying.current = false
      setBusy(false)
    }
  }
  return <ModalShell title="周复盘草稿" description={formatWeeklyReviewRange(preview.target.weekStart)}
    busy={busy} dismissible={!busy} returnFocusTo={opener} onClose={onClose} footer={<>
      <Button size="lg" variant="bordered" onClick={onClose} disabled={busy}>取消</Button>
      <Button size="lg" variant="primary" onClick={() => void apply()} disabled={busy} busy={busy}>写入周复盘草稿</Button>
    </>}>
    <div className="wr-weekend-draft-preview">
      <section aria-label="本周判断">
        <h3>本周判断</h3>
        {preview.paragraphs.map(text => <p key={text}>{text}</p>)}
      </section>
      {hasNewAction && <section aria-label="下周行动">
        <h3>下周行动</h3>
        <p>{preview.after.commitmentText}</p>
        <p>{preview.after.commitmentCriteria}</p>
      </section>}
      {issue && <InlineStatus tone="error" title={issue} />}
    </div>
  </ModalShell>
}
