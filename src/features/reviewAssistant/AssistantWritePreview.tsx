import { useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DialogSaveButton } from '@/components/ui/DialogSaveButton'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { formatWeeklyReviewRange } from '@/data/weeklyReviews'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { appendReviewAction, undoReviewAction, type ReviewActionPreview } from './commitReviewAction'
import { writeRecordAction, type RecordActionPreview } from './commitRecordAction'

export type AssistantPreview =
  | { kind: 'week'; value: ReviewActionPreview }
  | { kind: 'record'; value: RecordActionPreview }

export function AssistantWritePreview({ preview, onClose, onFinish, returnFocusTo }: {
  preview: AssistantPreview
  onClose(): void
  onFinish(): void
  returnFocusTo: HTMLElement | null
}) {
  const [saved, setSaved] = useState<string | null>(null)
  const [busy, setBusy] = useState<'confirm' | 'undo' | null>(null)
  const [error, setError] = useState('')
  const running = useRef(false)
  const addition = preview.value.addition
  const destination = preview.kind === 'week'
    ? `${preview.value.target.weekStart.slice(0, 4)}年 · ${formatWeeklyReviewRange(preview.value.target.weekStart)} · 下周行动`
    : `${preview.value.ref} · ${preview.value.isCase ? '案例正文' : '交易复盘正文'}`
  const execute = async (operation: 'confirm' | 'undo') => {
    if (running.current) return
    running.current = true
    setError('')
    setBusy(operation)
    try {
      if (preview.kind === 'record') {
        await writeRecordAction(preview.value, operation === 'undo')
        setSaved(operation === 'confirm' ? preview.value.tradeId : null)
      } else if (operation === 'undo' && saved) {
        await undoReviewAction(preview.value, saved)
        setSaved(null)
      } else {
        setSaved(await appendReviewAction(preview.value))
      }
    } catch (err) {
      setError(userFacingErrorMessage(err, '写入失败，请重试。'))
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  const before = preview.kind === 'week' ? preview.value.before : undefined
  const after = preview.kind === 'week' ? preview.value.after : undefined
  return <ModalShell size="default" title={saved ? '已追加复盘行动' : '预览复盘写入'} description={destination}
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
        {preview.kind === 'week' && preview.value.status === 'new' &&
          <InlineStatus compact title="确认时会为这周建立复盘草稿。" />}
        <FieldChange title="要做的一件事" before={before?.action} addition={addition.action}
          repeated={before !== undefined && after?.action === before.action} />
        <FieldChange title="验收标准" before={before?.criteria} addition={addition.criteria}
          repeated={before !== undefined && after?.criteria === before.criteria} />
      </div>}
  </ModalShell>
}

function FieldChange({ title, before, addition, repeated }: {
  title: string; before?: string; addition: string; repeated: boolean
}) {
  return <section className="assistant-preview-field">
    <h3>{title}</h3>
    {before && <p>{before}</p>}
    {repeated ? <p>已有这段内容。</p> : <p className="assistant-preview-addition">{addition}</p>}
  </section>
}
