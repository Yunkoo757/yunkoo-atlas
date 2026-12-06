import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { FEEDBACK_MEMORY_LIMIT, feedbackScopeLabel, type FeedbackMemory, type FeedbackMemoryChange } from '@/features/reviewAssistant/feedbackMemory'
import { useFeedbackMemory } from '@/features/reviewAssistant/useFeedbackMemory'

export function FeedbackMemorySettings() {
  const { list, error, change } = useFeedbackMemory()
  const [editing, setEditing] = useState<{ item: FeedbackMemory; text: string }>()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error?: true }>()
  const card = useRef<HTMLElement>(null)
  const { search } = useLocation()
  const query = new URLSearchParams(search)
  const open = query.get('section') === 'feedback-memory'
  const target = query.get('memory')

  useEffect(() => {
    setEditing(undefined)
    setFeedback(undefined)
  }, [list?.libraryToken])

  useEffect(() => {
    if (!open) return
    const row = target && Array.from(card.current?.querySelectorAll<HTMLElement>('[data-feedback-id]') ?? [])
      .find(element => element.dataset.feedbackId === target)
    const destination = row || card.current
    destination?.scrollIntoView({ block: 'start' })
  }, [open, target, list])

  async function apply(operation: FeedbackMemoryChange) {
    if (busy) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const item = await change(operation)
      setEditing(undefined)
      setFeedback({ text: operation.kind === 'edit' ? '反馈记忆已更新。' : item.active ? '反馈记忆已恢复。' : '反馈记忆已撤销。' })
    } catch (cause) {
      setFeedback({ text: cause instanceof Error ? cause.message : '无法更新反馈记忆。', error: true })
    } finally { setBusy(false) }
  }

  const rows = list?.items ?? []
  const renderItem = (item: FeedbackMemory) => <div className="assistant-feedback-item" key={item.id} data-feedback-id={item.id}>
    <p className="assistant-settings-description">{item.example ? '已确认案例 · 导航 4' : feedbackScopeLabel(item.scope)}{item.sourceRef ? ` · 来源 ${item.sourceRef}` : ''}</p>
    {editing?.item.id === item.id ? <form className="assistant-feedback-item" onSubmit={event => {
      event.preventDefault()
      void apply({ kind: 'edit', id: item.id, revision: editing.item.revision, text: editing.text })
    }}>
      <label>记忆内容<textarea rows={3} maxLength={FEEDBACK_MEMORY_LIMIT} value={editing.text} disabled={busy}
        onChange={event => setEditing({ ...editing, text: event.target.value })} /></label>
      <div className="assistant-settings-actions">
        <Button size="sm" disabled={busy} onClick={() => setEditing(undefined)}>取消</Button>
        <Button size="sm" type="submit" variant="primary" disabled={busy || !editing.text.trim() || editing.text.trim() === item.text}>保存修改</Button>
      </div>
    </form> : <>
      <p className="assistant-feedback-text">{item.text}</p>
      <div className="assistant-settings-actions">
        {!item.example && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setFeedback(undefined); setEditing({ item, text: item.text }) }}>修改</Button>}
        <Button size="sm" variant="bordered" disabled={busy}
          onClick={() => void apply({ kind: 'status', id: item.id, revision: item.revision, active: !item.active })}>
          {item.active ? '撤销记忆' : '恢复记忆'}
        </Button>
      </div>
    </>}
  </div>

  return <section ref={card} className="settings-card assistant-settings" aria-labelledby="feedback-memory-title">
    <h2 id="feedback-memory-title">反馈记忆</h2>
    {error && <InlineStatus compact tone="error" title={error} />}
    {feedback && <InlineStatus compact tone={feedback.error ? 'error' : 'success'} title={feedback.text} />}
    {list && !rows.length && <p className="assistant-settings-description">在复盘助手说「以后……」，确认后可在这里管理本库的复盘偏好。</p>}
    {rows.filter(item => item.active).map(renderItem)}
    {rows.some(item => !item.active) && <details open={target ? rows.some(item => item.id === target && !item.active) : undefined}>
      <DisclosureSummary>已撤销的记忆</DisclosureSummary>
      {rows.filter(item => !item.active).map(renderItem)}
    </details>}
  </section>
}
