import { useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DialogSaveButton } from '@/components/ui/DialogSaveButton'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { formatWeeklyReviewRange } from '@/data/weeklyReviews'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { appendReviewAction, undoReviewAction, type ReviewActionPreview } from './commitReviewAction'

export function AssistantWritePreview({ preview, onClose, onFinish, returnFocusTo }: {
  preview: ReviewActionPreview
  onClose(): void
  onFinish(): void
  returnFocusTo: HTMLElement | null
}) {
  const [saved, setSaved] = useState<string | null>(null)
  const [busy, setBusy] = useState<'confirm' | 'undo' | null>(null)
  const [error, setError] = useState('')
  const running = useRef(false)
  const { addition, before, after } = preview
  const destination = `${preview.target.weekStart.slice(0, 4)}年 · ${formatWeeklyReviewRange(preview.target.weekStart)} · 下周行动`
  const execute = async (operation: 'confirm' | 'undo') => {
    if (running.current) return
    running.current = true
    setError('')
    setBusy(operation)
    try {
      if (operation === 'undo' && saved) {
        await undoReviewAction(preview, saved)
        setSaved(null)
      } else {
        setSaved(await appendReviewAction(preview))
      }
    } catch (err) {
      setError(userFacingErrorMessage(err, '写入失败，请重试。'))
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  return <ModalShell size="default" title={saved ? '已追加复盘行动' : '预览下周行动'} description={destination}
    returnFocusTo={returnFocusTo} busy={Boolean(busy)} onClose={saved ? onFinish : onClose}
    footer={<div className="assistant-preview-footer">
      {error && <InlineStatus tone="error" compact title={error} />}
      <div className="assistant-preview-actions">
        {saved ? <>
          <Button variant="bordered" disabled={Boolean(busy)} onClick={() => void execute('undo')}>撤销本次追加</Button>
          <Button variant="primary" disabled={Boolean(busy)} onClick={onFinish}>完成</Button>
        </> : <>
          <Button variant="bordered" disabled={Boolean(busy)} onClick={onClose}>返回草稿</Button>
          <DialogSaveButton busy={busy === 'confirm'} onClick={() => void execute('confirm')}>
            {busy === 'confirm' ? '正在追加…' : '确认追加'}
          </DialogSaveButton>
        </>}
      </div>
    </div>}>
    {saved ? <InlineStatus tone="success" compact title="已追加所选行动和验收标准。" /> :
      <div className="assistant-preview-body">
        {preview.status === 'new' &&
          <InlineStatus compact title="确认时会为这周建立复盘草稿。" />}
        <FieldChange title="要做的一件事" before={before.action} addition={addition.action}
          repeated={after.action === before.action} />
        <FieldChange title="验收标准" before={before.criteria} addition={addition.criteria}
          repeated={after.criteria === before.criteria} />
      </div>}
  </ModalShell>
}

function FieldChange({ title, before, addition, repeated }: {
  title: string; before?: string; addition: string; repeated: boolean
}) {
  return <section className="assistant-preview-field">
    <h3>{title}</h3>
    {before && <div className="assistant-preview-text">
      <span>当前内容</span><p>{before}</p>
    </div>}
    {repeated ? <p>已包含这段内容。</p> : <div className="assistant-preview-text assistant-preview-addition">
      <span>本次追加</span><p>{addition}</p>
    </div>}
  </section>
}
