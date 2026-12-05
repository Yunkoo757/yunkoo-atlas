import { createWeeklyReview, weekEndFor, type WeeklyReview, type WeeklyReconciliationSummary } from '@/data/weeklyReviews'
import { commitSnapshotBatch } from '@/lib/committedPublish'
import { stageContainsWeeklyReviewPeriod } from '@/lib/weeklyReviewPeriod'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { getStorage } from '@/storage/provider'
import { pickPersisted } from '@/storage/snapshotProjection'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { useStore } from '@/store/useStore'
import { REVIEW_ACTION_LIMIT, type ReviewActionDraft } from './contracts'
import type { ReviewAssistantTarget } from './reviewTarget'
import { weekendReviewAction } from './weekendReview'

export const REVIEW_ACTION_DRAFT_LIMIT = REVIEW_ACTION_LIMIT
export interface ReviewActionPreview {
  target: ReviewAssistantTarget
  reviewId: string | null
  before: ReviewActionDraft
  addition: ReviewActionDraft
  after: ReviewActionDraft
  status: WeeklyReview['status'] | 'new'
}

type ReviewActionState = Pick<ReturnType<typeof useStore.getState>, 'librarySession' | 'weeklyReviews' | 'liveStages'>
type ReviewFields = Pick<WeeklyReview, 'reconciliationSummary' | 'commitmentText' | 'commitmentCriteria'>

export interface ReconciliationSummaryPreview {
  target: ReviewAssistantTarget
  reportTrades: ReturnType<typeof useStore.getState>['trades']
  previousSummary?: WeeklyReconciliationSummary
  summary: WeeklyReconciliationSummary
  action?: ReviewActionDraft
}

function getOwnedReview(state: ReviewActionState, target: ReviewAssistantTarget): WeeklyReview | undefined {
  if (state.librarySession !== target.librarySession) throw new Error('资料库已切换，请重新打开复盘助手。')
  const owned = state.weeklyReviews.find(review => review.weekStart === target.weekStart && review.liveStageId === target.stageId)
  if (owned && !owned.legacyPeriodQuarantine) return owned
  const stage = state.liveStages.find(item => item.id === target.stageId)
  if (!stage || !stageContainsWeeklyReviewPeriod(stage, target.weekStart, weekEndFor(target.weekStart))) {
    throw new Error('这周跨越了实盘阶段边界。请先在周期复盘确认归属。')
  }
  return undefined
}

const readFields = (review?: WeeklyReview): ReviewActionDraft => ({
  action: review?.commitmentText ?? '',
  criteria: review?.commitmentCriteria ?? '',
})

const sameFields = (a: ReviewActionDraft, b: ReviewActionDraft) => a.action === b.action && a.criteria === b.criteria

function appendLine(original: string, addition: string): string {
  if (original.trim() === addition || original.trimEnd().endsWith('\n\n' + addition)) return original
  return original.trim() ? original + '\n\n' + addition : addition
}

export function validateReviewAction(draft: ReviewActionDraft): ReviewActionDraft {
  const addition = { action: draft.action.trim(), criteria: draft.criteria.trim() }
  for (const field of Object.values(addition)) {
    if (!field || field.length > REVIEW_ACTION_DRAFT_LIMIT) throw new Error('请填写行动和验收标准，每项最多 500 字。')
  }
  return addition
}

export function previewReviewAction(state: ReviewActionState, target: ReviewAssistantTarget, draft: ReviewActionDraft): ReviewActionPreview {
  const review = getOwnedReview(state, target)
  const before = readFields(review)
  const addition = validateReviewAction(draft)
  const after = {
    action: appendLine(before.action, addition.action),
    criteria: appendLine(before.criteria, addition.criteria),
  }
  if (sameFields(before, after)) throw new Error('这份草稿已在周复盘里。')
  return { target, reviewId: review?.id ?? null, before, addition, after, status: review?.status ?? 'new' }
}

async function writeReviewPatch(target: ReviewAssistantTarget, patch: (
  state: ReturnType<typeof useStore.getState>, current: WeeklyReview | undefined,
) => Partial<ReviewFields>): Promise<string> {
  const storage = getStorage()
  const { id } = await commitSnapshotBatch({
    source: 'ReviewAssistant', beforeCommit: flushStorageBeforeCutover, persist: snapshot => storage.saveSnapshot(snapshot),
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

/** Apply only the two reviewed fields, preserving the review's status, evidence and frozen metrics. */
function writeReviewAction(
  target: ReviewAssistantTarget, expectedId: string | null, before: ReviewActionDraft, after: ReviewActionDraft,
  expectedStatus?: ReviewActionPreview['status'],
): Promise<string> {
  return writeReviewPatch(target, (_state, current) => {
    if ((current?.id ?? null) !== expectedId || !sameFields(readFields(current), before) ||
      (expectedStatus && (current?.status ?? 'new') !== expectedStatus)) {
      throw new Error('下周行动或复盘状态已变化，请重新查看预览后再确认。')
    }
    return { commitmentText: after.action, commitmentCriteria: after.criteria }
  })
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

export function appendReviewAction(preview: ReviewActionPreview): Promise<string> {
  const { target, reviewId, before, after, status } = preview
  return writeReviewAction(target, reviewId, before, after, status)
}

export function undoReviewAction(preview: ReviewActionPreview, reviewId: string): Promise<string> {
  return writeReviewAction(preview.target, reviewId, preview.after, preview.before)
}
