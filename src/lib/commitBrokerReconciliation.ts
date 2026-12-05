import { reconcileBrokerWeek, type BrokerResult, type BrokerWeekScope } from '@/lib/brokerReconciliation'
import { prepareBrokerReconciliationPlan, type BrokerReconciliationPlan } from '@/lib/brokerReconciliationPlan'
import { commitSnapshotBatch } from '@/lib/committedPublish'
import { applyTradeUpsertsToSlice } from '@/lib/tradeUpsert'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { pickPersisted } from '@/storage/snapshotProjection'
import { getStorage } from '@/storage/provider'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { useStore } from '@/store/useStore'

const selectedAfter = (plan: BrokerReconciliationPlan) => plan.batches.flatMap(batch => batch.records.map(record => record.after))

export async function commitBrokerReconciliation(
  preview: BrokerReconciliationPlan,
  evidence: readonly BrokerResult[],
  scope: BrokerWeekScope,
  librarySession: number,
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
    if (state.weeklyReviews.some(review => review.liveStageId === stageId && review.weekStart === weekStart && review.status === 'completed')) {
      throw new Error('本周复盘已完成。重新打开周复盘后可保存修正。')
    }
    const selections = preview.batches.map(batch => batch.selection)
    const current = reconcileBrokerWeek(evidence, state.trades, scope)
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
    const planned = prepareBrokerReconciliationPlan(selections, {
      trades: state.trades, stageId, startHour, riskPolicies: state.riskPolicyVersions,
    })
    if (planned.issue) throw new Error(planned.issue)
    if (JSON.stringify(selectedAfter(planned)) !== JSON.stringify(selectedAfter(preview))) {
      throw new Error('待保存的内容或编号已变化，请再次查看预览。')
    }

    const recordedAt = new Date().toISOString()
    const updates = planned.batches.flatMap(batch => batch.records.map(({ before, after }) =>
      before ? after : { ...after, id: crypto.randomUUID(), recordedAt },
    ))
    if (!updates.length) throw new Error('请选择要保存的核对操作。')
    const next = applyTradeUpsertsToSlice(state, updates, startHour, stageId)
    if (!updates.every(record => next.trades.some(trade => trade.id === record.id && trade.ref === record.ref))) {
      throw new Error('部分交易无法写入，请重新核对。')
    }
    await writer.commit(pickPersisted({ ...state, ...next }, revision.shortcutBindings))
    const latest = capturePersistedStateRevision()
    if (!hasSamePersistedStateRevision(revision, latest)) {
      await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
      throw new Error('核对期间资料有变化，请重新查看差异后保存。')
    }
    writer.publish(() => useStore.setState({ trades: next.trades, strategies: next.strategies, symbolCatalog: next.symbolCatalog }))
    return { result: { count: updates.length } }
  })
}
