import assert from 'node:assert/strict'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import { snapshotToRuntimeState } from '@/storage/snapshotToRuntimeState'
import { useStore } from '@/store/useStore'
import { getStorage } from '@/storage/provider'
import type { PersistedSnapshot } from '@/storage/types'
import { saveReconciliationSummary } from './saveReconciliationSummary'

export async function testReconciliationSummaryKeepsManualReviewAndRequiresExplicitAction() {
  const fixture = snapshotToRuntimeState(createFullPersistedSnapshotFixture())
  const original = { ...fixture.weeklyReviews[0], status: 'draft' as const, commitmentText: '', commitmentCriteria: '' }
  const previous = useStore.getState()
  useStore.setState({ ...fixture, weeklyReviews: [original], librarySession: 73 })
  const storage = getStorage()
  const originalSave = storage.saveSnapshot
  const writes: PersistedSnapshot[] = []
  storage.saveSnapshot = async snapshot => { writes.push(snapshot) }
  try {
    const target = { librarySession: 73, stageId: original.liveStageId!, weekStart: original.weekStart }
    const summary = { matched: 9, pending: 2, saved: 3 }
    const preview = { target, reportTrades: useStore.getState().trades, summary,
      action: { action: '补齐每笔已平仓交易的复盘正文', criteria: '本周无缺少复盘正文的平仓交易' } }
    await saveReconciliationSummary(preview, false)
    const saved = writes.at(-1)!.weeklyReviews![0]
    assert.deepEqual(saved.reconciliationSummary, summary)
    for (const field of ['contentHtml', 'executionScore', 'riskScore', 'emotionScore', 'commitmentText', 'commitmentCriteria'] as const) {
      assert.equal(saved[field], original[field])
    }
    await assert.rejects(saveReconciliationSummary(preview, true), /已变化/)
    await saveReconciliationSummary({ ...preview, previousSummary: useStore.getState().weeklyReviews[0].reconciliationSummary }, true)
    assert.equal(writes.at(-1)!.weeklyReviews![0].commitmentText, preview.action.action)
    assert.equal(writes.at(-1)!.weeklyReviews![0].contentHtml, original.contentHtml)
  } finally {
    storage.saveSnapshot = originalSave
    useStore.setState(previous, true)
  }
}
