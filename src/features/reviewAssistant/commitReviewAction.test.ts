import assert from 'node:assert/strict'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import { snapshotToRuntimeState } from '@/storage/snapshotToRuntimeState'
import { useStore } from '@/store/useStore'
import { getStorage } from '@/storage/provider'
import type { PersistedSnapshot } from '@/storage/types'
import { appendReviewAction, previewReviewAction, undoReviewAction } from './commitReviewAction'

export async function testAssistantOnlyAppendsReviewedFieldsAndRejectsStalePreviews() {
  const fixture = snapshotToRuntimeState(createFullPersistedSnapshotFixture())
  const original = fixture.weeklyReviews[0]!
  const saved = useStore.getState()
  useStore.setState({ ...fixture, librarySession: 44 })
  const target = { librarySession: 44, stageId: original.liveStageId!, weekStart: original.weekStart }
  const storage = getStorage()
  const originalSave = storage.saveSnapshot
  const writes: PersistedSnapshot[] = []
  storage.saveSnapshot = async snapshot => { writes.push(snapshot) }
  try {
    const draft = { action:'触发时登记停做。', criteria:'查验触发后成交。' }
    const plan = previewReviewAction(useStore.getState(), target, draft)
    assert.equal(writes.length, 0)
    useStore.getState().updateWeeklyReview(original.id, { commitmentText: '用户新改的行动' })
    await assert.rejects(appendReviewAction(plan), /已变化/)
    assert.equal(writes.length, 0)
    const next = previewReviewAction(useStore.getState(), target, draft)
    const id = await appendReviewAction(next)
    const updated = writes.at(-1)!.weeklyReviews!.find(review => review.id === original.id)!
    assert.equal(id,original.id)
    assert.equal(updated.commitmentText, '用户新改的行动\n\n触发时登记停做。')
    assert.equal(updated.metricsSnapshot,original.metricsSnapshot)
    assert.equal(updated.evidenceSnapshot,original.evidenceSnapshot)
    assert.equal(updated.status,original.status)
    assert.equal(updated.contentHtml,original.contentHtml)
    assert.throws(() => previewReviewAction(useStore.getState(), target, draft), /已在周复盘/)
    await undoReviewAction(next,id)
    assert.equal(useStore.getState().weeklyReviews.find(review => review.id === id)?.commitmentText,'用户新改的行动')
  } finally {
    storage.saveSnapshot = originalSave
    useStore.setState(saved,true)
  }
}
