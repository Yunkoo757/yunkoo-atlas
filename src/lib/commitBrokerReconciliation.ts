import { reconcileBrokerWeek, unverifiedLocalBrokerTrades, type BrokerResult, type BrokerWeekScope } from '@/lib/brokerReconciliation'
import { brokerRiskAmount, prepareBrokerReconciliationPlan, type BrokerReconciliationPlan } from '@/lib/brokerReconciliationPlan'
import { commitSnapshotBatch } from '@/lib/committedPublish'
import { applyTradeUpsertsToSlice } from '@/lib/tradeUpsert'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { pickPersisted } from '@/storage/snapshotProjection'
import { getStorage } from '@/storage/provider'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { createWeeklyReview, type WeeklyReview } from '@/data/weeklyReviews'
import { stageContainsWeeklyReviewPeriod } from '@/lib/weeklyReviewPeriod'
import { plainDataEqual } from '@/lib/plainData'
import { weekendReviewAction } from '@/features/weeklyReview/weekendReview'
import type { ReviewActionDraft } from '@/features/weeklyReview/contracts'
import { useStore } from '@/store/useStore'

const selectedAfter = (plan: BrokerReconciliationPlan) => plan.batches.flatMap(batch => batch.records.map(record => record.after))

export interface BrokerCloseoutPreview {
  review: WeeklyReview | undefined
  unmatchedSourceRows: number
  action?: ReviewActionDraft
}

export async function commitBrokerReconciliation(
  preview: BrokerReconciliationPlan,
  evidence: readonly BrokerResult[],
  scope: BrokerWeekScope,
  librarySession: number,
  closeout?: BrokerCloseoutPreview,
): Promise<{ count: number; trailingSaveFailed: boolean }> {
  const { stageId, weekStart, startHour } = scope
  const storage = getStorage()
  return commitSnapshotBatch({
    source: 'BrokerReconciliation',
    beforeCommit: flushStorageBeforeCutover,
    persist: snapshot => storage.saveSnapshot(snapshot),
  }, async writer => {
    const revision = capturePersistedStateRevision()
    const state = revision.state
    if (state.librarySession !== librarySession) throw new Error('资料库已切换，请重新核对。')
    if (state.display.tradingDayStartHour !== startHour || !state.liveStages.some(item => item.id === stageId)) {
      throw new Error('复盘阶段或交易日起始时间已变化，请重新核对。')
    }
    const review = state.weeklyReviews.find(item => !item.legacyPeriodQuarantine && item.liveStageId === stageId && item.weekStart === weekStart)
    if (review?.status === 'completed') {
      throw new Error('本周复盘已完成。重新打开周复盘后可保存修正。')
    }
    if (closeout && (
      (!review && !stageContainsWeeklyReviewPeriod(state.liveStages.find(item => item.id === stageId)!, weekStart, scope.weekEnd)) ||
      review?.id !== closeout.review?.id || !plainDataEqual(review?.reconciliationSummary, closeout.review?.reconciliationSummary) ||
      (closeout.action && !plainDataEqual(closeout.action, weekendReviewAction(review)))
    )) throw new Error('复盘范围、对账摘要或下周行动已变化，请重新查看。')
    const selections = preview.batches.map(batch => batch.selection)
    const context = { trades: state.trades, stageId, startHour, riskPolicies: state.riskPolicyVersions }
    const riskAmount = brokerRiskAmount(context)
    const current = reconcileBrokerWeek(evidence, state.trades, scope, riskAmount)
    if (closeout && !current.length) throw new Error('账单没有本周可核对的成交。')
    for (const selection of selections) {
      if (selection.kind === 'split') {
        if (!current.some(row => row.state === 'split' && row.trade === selection.trade &&
          row.parts.length === selection.parts.length && row.parts.every((part, index) => part === selection.parts[index]))) {
          throw new Error('拆分依据已变化，请重新核对原记录及各笔成交。')
        }
        continue
      }
      const row = current.find(item => item.state !== 'split' && item.evidence === selection.evidence)
      if (!row || row.state === 'split' || row.state === 'same') throw new Error('账单匹配结果已变化，请重新核对。')
      if (selection.kind === 'create') {
        if (state.currentLiveStageId !== stageId || row.trade || ('blocked' in row && row.blocked) ||
          !state.strategies.some(item => item.id === selection.strategyId)) {
          throw new Error('本笔的补录归属或策略已变化，请重新核对。')
        }
      } else if (row.trade !== selection.trade && !row.candidates.includes(selection.trade)) {
        throw new Error('目标交易已变化，请重新核对。')
      }
    }
    const planned = prepareBrokerReconciliationPlan(selections, context)
    if (planned.issue) throw new Error(planned.issue)
    if (JSON.stringify(selectedAfter(planned)) !== JSON.stringify(selectedAfter(preview))) {
      throw new Error('待保存的内容或编号已变化，请再次查看预览。')
    }

    const recordedAt = new Date().toISOString()
    const updates = planned.batches.flatMap(batch => batch.records.map(({ before, after }) =>
      before ? after : { ...after, id: crypto.randomUUID(), recordedAt },
    ))
    if (!updates.length && !closeout) throw new Error('请选择要保存的核对操作。')
    const next = updates.length ? applyTradeUpsertsToSlice(state, updates, startHour, stageId)
      : { trades: state.trades, strategies: state.strategies, symbolCatalog: state.symbolCatalog }
    const refsById = new Map(next.trades.map(trade => [trade.id, trade.ref]))
    if (!updates.every(record => refsById.get(record.id) === record.ref)) {
      throw new Error('部分交易无法写入，请重新核对。')
    }
    let weeklyReviews = state.weeklyReviews
    if (closeout) {
      const remaining = reconcileBrokerWeek(evidence, next.trades, scope, riskAmount)
      const matched = remaining.filter(row => row.state === 'same').length
      const pending = remaining.length - matched + unverifiedLocalBrokerTrades(next.trades, remaining, scope).length + closeout.unmatchedSourceRows
      const previous = review?.reconciliationSummary
      const saved = updates.length || (previous?.matched === matched && previous.pending === pending ? previous.saved : 0)
      const summary = { matched, pending, saved }
      if (!updates.length && !closeout.action && plainDataEqual(previous, summary)) return { result: { count: 0 } }
      const updated = {
        ...(review ?? createWeeklyReview(weekStart, stageId)),
        reconciliationSummary: summary,
        ...(closeout.action ? { commitmentText: closeout.action.action, commitmentCriteria: closeout.action.criteria } : {}),
        updatedAt: recordedAt,
      }
      weeklyReviews = review ? weeklyReviews.map(item => item.id === review.id ? updated : item) : [...weeklyReviews, updated]
    }
    await writer.commit(pickPersisted({ ...state, ...next, weeklyReviews }, revision.shortcutBindings))
    const latest = capturePersistedStateRevision()
    if (!hasSamePersistedStateRevision(revision, latest)) {
      await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
      throw new Error('核对期间资料有变化，请重新查看差异后保存。')
    }
    writer.publish(() => useStore.setState({ trades: next.trades, strategies: next.strategies, symbolCatalog: next.symbolCatalog, weeklyReviews }))
    return { result: { count: updates.length } }
  })
}
