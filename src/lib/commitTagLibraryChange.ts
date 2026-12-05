import { commitSnapshotBatch } from '@/lib/committedPublish'
import { plainDataEqual } from '@/lib/plainData'
import {
  applyTagRename, listHistoricalTags, previewTagRename, renameTagsInUndoHistory,
  type HistoricalTag, type TagLibraryState, type TagRenamePreview,
} from '@/lib/tagLibrary'
import { mergeTagPresets, tagFields, type TagKind } from '@/lib/tags'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { getStorage } from '@/storage/provider'
import { pickPersisted } from '@/storage/snapshotProjection'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { useStore } from '@/store/useStore'

type TagLibraryChange =
  | { type: 'rename'; preview: TagRenamePreview }
  | { type: 'adopt'; kind: TagKind; selected: HistoricalTag[] }

export class TagLibraryPreviewChangedError extends Error {
  constructor() {
    super('标签或关联记录已变化，请重新查看预览。')
  }
}

function preparePatch(state: TagLibraryState, change: TagLibraryChange): Partial<TagLibraryState> {
  if (change.type === 'rename') {
    const { kind, from, to } = change.preview
    if (!state[tagFields[kind].presets].includes(from) ||
      !plainDataEqual(previewTagRename(state, kind, from, to), change.preview)) {
      throw new TagLibraryPreviewChangedError()
    }
    return applyTagRename(state, change.preview, new Date().toISOString())
  }

  if (!change.selected.length) throw new Error('请选择要纳入的标签。')
  const selected = new Set(change.selected.map(tag => tag.name))
  const current = listHistoricalTags(state, change.kind).filter(tag => selected.has(tag.name))
  if (!plainDataEqual(current, change.selected)) throw new TagLibraryPreviewChangedError()
  const { presets } = tagFields[change.kind]
  return { [presets]: mergeTagPresets(state[presets], selected) }
}

export async function commitTagLibraryChange(change: TagLibraryChange, librarySession: number): Promise<void> {
  const storage = getStorage()
  await commitSnapshotBatch({
    source: 'TagLibrary',
    beforeCommit: flushStorageBeforeCutover,
    persist: snapshot => storage.saveSnapshot(snapshot),
  }, async writer => {
    const revision = capturePersistedStateRevision()
    if (revision.state.librarySession !== librarySession) throw new TagLibraryPreviewChangedError()
    const patch = preparePatch(revision.state, change)
    await writer.commit(pickPersisted({ ...revision.state, ...patch }, revision.shortcutBindings))
    const latest = capturePersistedStateRevision()
    if (!hasSamePersistedStateRevision(revision, latest)) {
      await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
      throw new TagLibraryPreviewChangedError()
    }
    writer.publish(() => useStore.setState(state => change.type === 'rename' ? {
      ...patch,
      undoStack: renameTagsInUndoHistory(state.undoStack, change.preview),
      redoStack: renameTagsInUndoHistory(state.redoStack, change.preview),
    } : patch))
    return { result: {} }
  })
}
