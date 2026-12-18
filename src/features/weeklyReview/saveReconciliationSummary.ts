import { createWeeklyReview, weekEndFor, type WeeklyReview, type WeeklyReconciliationSummary } from '@/data/weeklyReviews'
import { commitSnapshotBatch } from '@/lib/committedPublish'
import { stageContainsWeeklyReviewPeriod } from '@/lib/weeklyReviewPeriod'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { getStorage } from '@/storage/provider'
import { pickPersisted } from '@/storage/snapshotProjection'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { useStore } from '@/store/useStore'
import type { ReviewActionDraft, WeeklyReviewTarget } from './contracts'
import { weekendReviewAction } from './weekendReview'

type ReviewActionState = Pick<ReturnType<typeof useStore.getState>, 'librarySession' | 'weeklyReviews' | 'liveStages'>
type ReviewFields = Pick<WeeklyReview, 'reconciliationSummary' | 'commitmentText' | 'commitmentCriteria'>

export interface ReconciliationSummaryPreview {
  target: WeeklyReviewTarget
  reportTrades: ReturnType<typeof useStore.getState>['trades']
  previousSummary?: WeeklyReconciliationSummary
  summary: WeeklyReconciliationSummary
  action?: ReviewActionDraft
}

function getOwnedReview(state: ReviewActionState, target: WeeklyReviewTarget): WeeklyReview | undefined {
  if (state.librarySession !== target.librarySession) throw new Error('资料库已切换，请重新打开对账摘要。')
  const owned = state.weeklyReviews.find(review => review.weekStart === target.weekStart && review.liveStageId === target.stageId)
  if (owned && !owned.legacyPeriodQuarantine) return owned
  const stage = state.liveStages.find(item => item.id === target.stageId)
  if (!stage || !stageContainsWeeklyReviewPeriod(stage, target.weekStart, weekEndFor(target.weekStart))) {
    throw new Error('这周跨越了实盘阶段边界。请先在周期复盘确认归属。')
  }
  return undefined
}

const sameFields = (a: ReviewActionDraft, b: ReviewActionDraft) => a.action === b.action && a.criteria === b.criteria

async function writeReviewPatch(target: WeeklyReviewTarget, patch: (
  state: ReturnType<typeof useStore.getState>, current: WeeklyReview | undefined,
) => Partial<ReviewFields>): Promise<string> {
  const storage = getStorage()
  const { id } = await commitSnapshotBatch({
    source: 'BrokerReconciliation', beforeCommit: flushStorageBeforeCutover, persist: snapshot => storage.saveSnapshot(snapshot),
  }, async writer => {
    const revision = capturePersistedStateRevision()
    const current = getOwnedReview(revision.state, target)
    const changes = patch(revision.state, current)
    const base = current ?? createWeeklyReview(target.weekStart, target.stageId)
    const updated = { ...base, ...changes, updatedAt: new Date().toISOString() }
    const weeklyReviews = current
      ? revision.state.weeklyReviews.map(item => item.id === updated.id ? updated : item)
      : [...revision.state.weeklyReviews, updated]
    await writer.commit(pickPersisted({ ...revision.state, weeklyReviews }, revision.shortcutBindings))
    const latest = capturePersistedStateRevision()
    if (latest.state.librarySession !== target.librarySession || !hasSamePersistedStateRevision(revision, latest)) {
      await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
      throw new Error('保存期间资料已变化，请重新查看预览。')
    }
    writer.publish(() => useStore.setState({ weeklyReviews }))
    return { result: { id: updated.id } }
  })
  return id
}

export function saveReconciliationSummary(preview: ReconciliationSummaryPreview, adoptAction: boolean): Promise<string> {
  const { target, reportTrades, previousSummary, summary, action } = preview
  return writeReviewPatch(target, (state, current) => {
    if (current?.status === 'completed' || state.trades !== reportTrades ||
      current?.reconciliationSummary !== previousSummary) {
      throw new Error('交易或账单摘要已变化，请重新核对。')
    }
    const suggestion = adoptAction && weekendReviewAction(current)
    if (adoptAction && (!action || !suggestion || !sameFields(suggestion, action))) {
      throw new Error('下周行动已变化，请重新查看预览。')
    }
    return {
      reconciliationSummary: summary,
      ...(suggestion ? { commitmentText: suggestion.action, commitmentCriteria: suggestion.criteria } : {}),
    }
  })
}
