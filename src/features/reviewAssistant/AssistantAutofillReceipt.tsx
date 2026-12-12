import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { flushPersistNow } from '@/storage/persist'
import { useStore } from '@/store/useStore'
import type { AutofillReceipt } from './verifiedAutofill'

export function AssistantAutofillReceipt({ receipt }: { receipt: AutofillReceipt }) {
  const canUndo = useStore(state => state.librarySession === receipt.librarySession &&
    state.undoStack.some(action => action.actionId === receipt.actionId))
  const undone = useStore(state => state.librarySession === receipt.librarySession &&
    state.redoStack.some(action => action.actionId === receipt.actionId))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const undo = async () => {
    const state = useStore.getState()
    if (saving || state.librarySession !== receipt.librarySession || !state.undo(receipt.actionId)) {
      setError('补录字段已变化，无法撤销这一批。')
      return
    }
    setSaving(true)
    setError('')
    try {
      await flushPersistNow()
    } catch {
      setError('撤销尚未保存，请查看资料库的保存状态。')
    } finally {
      setSaving(false)
    }
  }
  const summary = receipt.rows.slice(0, 3).map(row => `${row.ref} ${row.value}`).join('、')
  return <section className="assistant-answer" aria-label="自动补录回执">
    <InlineStatus compact tone={undone ? 'neutral' : 'success'}
      title={undone ? '本次补录已撤销' : `已补录 ${receipt.rows.length} 笔交易的初始止损距离`}
      detail={undone ? undefined : receipt.rows.length === 1
        ? `${receipt.rows[0].ref} · ${receipt.rows[0].value}` : summary + (receipt.rows.length > 3 ? ' 等' : '')}
      action={canUndo ? <Button size="sm" variant="bordered" disabled={saving} onClick={() => void undo()}>撤销补录</Button> : undefined} />
    {!undone && <details className="assistant-answer-evidence">
      <DisclosureSummary>查看补录依据</DisclosureSummary>
      <dl className="assistant-facts assistant-receipt-facts">
        {receipt.rows.map(row => <div key={row.ref}>
          <dt>{row.ref} · {row.value}</dt><dd>{row.source ?? 'Atlas 开仓订单'}</dd>
        </div>)}
      </dl>
    </details>}
    {error && <InlineStatus compact tone="error" title={error} />}
  </section>
}
