import { commitSnapshotBatch } from '@/lib/committedPublish'
import { syncReviewCaseSourceNotes } from '@/lib/reviewCaseSources'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { hasNoteDraft, noteDraftKey } from '@/storage/noteDrafts'
import { getStorage } from '@/storage/provider'
import { pickPersisted } from '@/storage/snapshotProjection'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { useStore } from '@/store/useStore'
import { validateReviewAction } from './commitReviewAction'
import { RECORD_ACTION_SAVED, type ReviewActionDraft } from './contracts'

function toHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')
}

export function previewRecordAction(librarySession: number, tradeId: string, draft: ReviewActionDraft) {
  const state = useStore.getState()
  const trade = state.trades.find(item => item.id === tradeId && !item.deletedAt)
  if (!trade || state.librarySession !== librarySession) throw new Error('记录已移动或资料库已切换，请重新打开诊断。')
  if (hasNoteDraft(noteDraftKey('trade', tradeId))) throw new Error('正文仍在保存，请稍候重新预览。')
  const addition = validateReviewAction(draft)
  const block = `<p><strong>复盘行动</strong></p><p>${toHtml(addition.action)}</p><p><strong>验收标准</strong></p><p>${toHtml(addition.criteria)}</p>`
  if (trade.note.includes(block)) throw new Error('这份草稿已在复盘正文里。')
  return { librarySession, tradeId, ref: trade.ref, isCase: trade.tradeKind === 'case', before: trade.note,
    addition, after: trade.note ? trade.note + '\n' + block : block }
}

export type RecordActionPreview = ReturnType<typeof previewRecordAction>

export async function writeRecordAction(preview: RecordActionPreview, undo: boolean) {
  const { tradeId, librarySession } = preview
  const [expected, note] = undo ? [preview.after, preview.before] : [preview.before, preview.after]
  const storage = getStorage()
  await commitSnapshotBatch({
    source: 'ReviewAssistant', beforeCommit: flushStorageBeforeCutover, persist: snapshot => storage.saveSnapshot(snapshot),
  }, async writer => {
    const revision = capturePersistedStateRevision()
    const state = revision.state
    const trade = state.trades.find(item => item.id === tradeId && !item.deletedAt)
    if (state.librarySession !== librarySession || trade?.note !== expected) {
      throw new Error('复盘正文已变化，请重新查看预览后再操作。')
    }
    const trades = syncReviewCaseSourceNotes(state.trades.map(item => item.id === tradeId ? { ...item, note } : item))
    await writer.commit(pickPersisted({ ...state, trades }, revision.shortcutBindings))
    const latest = capturePersistedStateRevision()
    if (!hasSamePersistedStateRevision(revision, latest) || hasNoteDraft(noteDraftKey('trade', tradeId))) {
      await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
      throw new Error('保存期间正文已变化，请重新查看预览。')
    }
    writer.publish(() => useStore.setState({ trades }))
    return { result: { tradeId } }
  })
  window.dispatchEvent(new CustomEvent(RECORD_ACTION_SAVED, { detail: tradeId }))
}
