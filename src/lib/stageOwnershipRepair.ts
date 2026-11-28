import { isCalendarDay, shiftCalendarDay } from '@/lib/calendarDay'
import { weeklyReviewTradeReferences } from '@/data/weeklyReviewTradeReferences'
import { MISS_REASON_META, type Trade } from '@/data/trades'
import type {
  MonthlyRiskLimit,
  RiskOverrideEvent,
  RiskPolicyVersion,
  WeeklyRiskPreparation,
} from '@/data/riskManagement'
import { formatWeeklyReviewRange, type WeeklyReview } from '@/data/weeklyReviews'
import { fmtFullDateTime } from '@/lib/format'
import { openedTradingDayKey } from '@/lib/liveCycle'
import { assertValidLiveStageState, type LiveStage } from '@/lib/liveStages'
import { closedTradingDayKeyFromClosedAt } from '@/lib/riskBudget'
import { assignTradeStage } from '@/lib/tradeKind'
import { isExecutedClosed, isMissed } from '@/lib/tradeStatus'
import { isCanonicalWeeklyReviewPeriod, stageContainsWeeklyReviewPeriod } from '@/lib/weeklyReviewPeriod'

export type StageOwnershipEntityType =
  | 'live-trade'
  | 'missed-trade'
  | 'case-trade'
  | 'weekly-review'
  | 'weekly-risk-preparation'
  | 'risk-policy-version'
  | 'monthly-risk-limit'
  | 'risk-override-event'

export interface StageOwnershipRepairState {
  liveStages: LiveStage[]
  currentLiveStageId: string
  trades: Trade[]
  weeklyReviews: WeeklyReview[]
  weeklyRiskPreparations: WeeklyRiskPreparation[]
  riskPolicyVersions: RiskPolicyVersion[]
  monthlyRiskLimits: MonthlyRiskLimit[]
  riskOverrideEvents: RiskOverrideEvent[]
  display?: { tradingDayStartHour?: number }
}

export interface RecommendedStageBoundaryRepair {
  entityType: 'weekly-review'
  entityId: string
  expectedFingerprint: string
  targetStageId: string
  targetStageName: string
  previousStageId: string
  previousStageName: string
  previousStageEndBefore: string
  previousStageEndAfter: string
  targetStageStartBefore: string
  targetStageStartAfter: string
  affectedTradeIds: string[]
}

export interface PendingStageOwnershipContext {
  label: string
  value: string
}

export interface PendingStageOwnershipSource {
  label: string
  id: string
  reference?: string
  title?: string
}

export interface PendingStageOwnershipItem {
  entityType: StageOwnershipEntityType
  entityId: string
  reference: string
  title: string
  context: PendingStageOwnershipContext[]
  source?: PendingStageOwnershipSource
  summary?: string
  archiveOriginalWeek?: true
  fingerprint: string
  requiresWeeklyPeriodCorrection?: true
  weeklyPeriod?: { weekStart: string; weekEnd: string }
}

export interface AssignPendingStageOwnershipRequest {
  entityType: StageOwnershipEntityType
  entityId: string
  liveStageId: string
  /** UI 捕获待整理项时的完整实体指纹；变化后拒绝覆盖并要求刷新。 */
  expectedFingerprint: string
  correctedWeeklyPeriod?: { weekStart: string; weekEnd: string }
  /** 用户选择将没有完整覆盖阶段的复盘按原周归档。 */
  archiveOriginalWeek?: true
}

export interface RollbackAssignedStageOwnershipRequest {
  entityType: StageOwnershipEntityType
  entityId: string
  /** 本次写入的阶段 ID；只在最新实体仍持有该值时反向恢复 null。 */
  assignedLiveStageId: string
  weeklyReviewPrevious?: {
    weekStart: string
    weekEnd: string
    assignedWeekStart: string
    assignedWeekEnd: string
    legacyPeriodQuarantine?: true
    addedBoundaryOverlap?: true
    pendingPolicyVersionIds: string[]
    pendingOverrideEventIds: string[]
  }
}

export type StageOwnershipRepairErrorCode =
  | 'entity-not-found'
  | 'wrong-entity-type'
  | 'already-assigned'
  | 'paper-trade'
  | 'invalid-ownership'
  | 'target-stage-not-found'
  | 'target-stage-invalid'
  | 'ownership-conflict'
  | 'stale-request'
  | 'missing-fingerprint'
  | 'relationship-conflict'
  | 'dependency-pending'
  | 'invalid-weekly-period'
  | 'weekly-period-crosses-stage-boundary'
  | 'recommended-repair-unavailable'
  | 'rollback-conflict'

export class StageOwnershipRepairError extends Error {
  constructor(
    readonly code: StageOwnershipRepairErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'StageOwnershipRepairError'
  }
}

type StageOwnedEntity =
  | Exclude<Trade, { tradeKind: 'paper' }>
  | WeeklyReview
  | WeeklyRiskPreparation
  | RiskPolicyVersion
  | MonthlyRiskLimit
  | RiskOverrideEvent

type StageOwnedSlice = Exclude<keyof StageOwnershipRepairState, 'liveStages' | 'currentLiveStageId' | 'display'>

interface LocatedEntity {
  entityType: StageOwnershipEntityType
  slice: StageOwnedSlice
  entity: StageOwnedEntity
}

export const STAGE_OWNERSHIP_ENTITY_LABELS: Record<StageOwnershipEntityType, string> = {
  'live-trade': '实盘交易',
  'missed-trade': '错过机会',
  'case-trade': '案例',
  'weekly-review': '周复盘',
  'weekly-risk-preparation': '周风险准备',
  'risk-policy-version': '风险政策版本',
  'monthly-risk-limit': '月度风险限额',
  'risk-override-event': '风险覆盖记录',
}

function fingerprint(entity: StageOwnedEntity, source?: PendingStageOwnershipSource): string {
  return JSON.stringify(source === undefined ? entity : { entity, source })
}

function reliableTradeDay(
  state: StageOwnershipRepairState,
  trade: Exclude<Trade, { tradeKind: 'paper' }>,
): string | null {
  const startHour = state.display?.tradingDayStartHour ?? 6
  if (trade.tradeKind === 'case') {
    for (const value of [trade.recordedAt, trade.openedAt]) {
      if (typeof value !== 'string') continue
      const day = openedTradingDayKey({ openedAt: value }, startHour)
      if (day !== null) return day
    }
    return null
  }
  if (!isExecutedClosed(trade.status) && !isMissed(trade.status)) {
    return openedTradingDayKey(trade, startHour)
  }
  if (trade.closedTradingDayKey !== undefined) {
    return isCalendarDay(trade.closedTradingDayKey) ? trade.closedTradingDayKey : null
  }
  const day = closedTradingDayKeyFromClosedAt(trade.closedAt, startHour)
  return day !== null && isCalendarDay(day) ? day : null
}

function affectedTradesForBoundaryShift(
  state: StageOwnershipRepairState,
  previousStageId: string,
  targetStageId: string,
  startsOn: string,
  previousTargetStart: string,
): string[] {
  const affected = new Set<string>()
  const reachable = new Set<string>()
  const casesBySource = new Map<string, string[]>()
  const sourceByCase = new Map<string, string>()
  for (const trade of state.trades) {
    if (trade.tradeKind === 'paper') continue
    if (trade.liveStageId === targetStageId) reachable.add(trade.id)
    if (trade.liveStageId !== previousStageId) continue
    const day = reliableTradeDay(state, trade)
    if (!day || day < startsOn || day >= previousTargetStart) continue
    if (trade.tradeKind === 'case' && trade.sourceTradeId) {
      sourceByCase.set(trade.id, trade.sourceTradeId)
      const children = casesBySource.get(trade.sourceTradeId)
      if (children) children.push(trade.id)
      else casesBySource.set(trade.sourceTradeId, [trade.id])
    } else {
      affected.add(trade.id)
      reachable.add(trade.id)
    }
  }

  // Set 的迭代包含途中新增的来源，每条关联最多遍历一次；没有入口的环不会进入队列。
  for (const sourceId of reachable) {
    for (const caseId of casesBySource.get(sourceId) ?? []) {
      affected.add(caseId)
      reachable.add(caseId)
    }
  }
  // 历史证据不能随阶段边界改写。在同一阶段的来源与案例中，任一方留下，其余关联方也须留下。
  const retained = new Set<string>()
  function keepInStage(id: string | undefined) {
    if (id && affected.delete(id)) retained.add(id)
  }
  for (const review of state.weeklyReviews) {
    if (review.liveStageId !== previousStageId) continue
    for (const id of weeklyReviewTradeReferences(review).keys()) keepInStage(id)
  }
  for (const { tradeId, entity } of tradeOwnershipDependents(state)) {
    if (typeof entity.liveStageId !== 'string' || entity.liveStageId === targetStageId) continue
    if ('tradeKind' in entity && affected.has(entity.id)) continue
    keepInStage(tradeId)
  }
  for (const id of retained) {
    keepInStage(sourceByCase.get(id))
    for (const child of casesBySource.get(id) ?? []) keepInStage(child)
  }
  // 预览凭据表达成员集合，交易列表的展示顺序独立保留。
  return [...affected].sort()
}

/**
 * 为“完整周被旧迁移边界切开”的周复盘生成唯一、可解释的推荐修复。
 * 只移动边界夹缝内且没有历史来源约束的记录，不根据模糊文本或 ID 猜测。
 */
function planStageBoundaryRepair<T extends StageOwnershipRepairState>(state: T, entityId: string) {
  const review = state.weeklyReviews.find((candidate) => candidate.id === entityId)
  if (
    !review ||
    review.liveStageId !== null ||
    !isCanonicalWeeklyReviewPeriod(review.weekStart, review.weekEnd)
  ) return null

  const chronological = [...state.liveStages].sort((left, right) => left.sequence - right.sequence)
  const targetIndex = chronological.findIndex((stage) => (
    stage.startsOn > review.weekStart && stage.startsOn <= review.weekEnd
  ))
  if (targetIndex <= 0) return null
  const target = chronological[targetIndex]!
  const previous = chronological[targetIndex - 1]!
  if (
    (target.endsOn !== null && target.endsOn < review.weekEnd) ||
    previous.endsOn !== shiftCalendarDay(target.startsOn, -1) ||
    review.weekStart <= previous.startsOn ||
    chronological.some((stage, index) => (
      index !== targetIndex && index !== targetIndex - 1 &&
      stage.startsOn >= review.weekStart && stage.startsOn <= review.weekEnd
    ))
  ) return null

  const recommendation: RecommendedStageBoundaryRepair = {
    entityType: 'weekly-review',
    entityId: review.id,
    expectedFingerprint: fingerprint(review),
    targetStageId: target.id,
    targetStageName: target.name,
    previousStageId: previous.id,
    previousStageName: previous.name,
    previousStageEndBefore: previous.endsOn,
    previousStageEndAfter: shiftCalendarDay(review.weekStart, -1),
    targetStageStartBefore: target.startsOn,
    targetStageStartAfter: review.weekStart,
    affectedTradeIds: affectedTradesForBoundaryShift(
      state,
      previous.id,
      target.id,
      review.weekStart,
      target.startsOn,
    ),
  }
  const affectedTradeIds = new Set(recommendation.affectedTradeIds)
  const boundaryState = {
    ...state,
    liveStages: state.liveStages.map((stage) => {
      if (stage.id === recommendation.previousStageId) {
        return { ...stage, endsOn: recommendation.previousStageEndAfter }
      }
      if (stage.id === recommendation.targetStageId) {
        return { ...stage, startsOn: recommendation.targetStageStartAfter }
      }
      return stage
    }),
    trades: state.trades.map((trade) => (
      affectedTradeIds.has(trade.id) && trade.tradeKind !== 'paper'
        ? { ...trade, liveStageId: recommendation.targetStageId }
        : trade
    )),
  }
  try {
    const assigned = assignPendingStageOwnership(boundaryState, {
      entityType: 'weekly-review',
      entityId: review.id,
      liveStageId: target.id,
      expectedFingerprint: recommendation.expectedFingerprint,
    })
    const weeklyReviews = assigned.weeklyReviews.map(item => {
      if (item.id !== review.id) return item
      const { legacyStageBoundaryOverlap: _overlap, ...normalized } = item
      return normalized
    })
    return { recommendation, state: { ...assigned, weeklyReviews } }
  } catch (error) {
    if (error instanceof StageOwnershipRepairError) return null
    throw error
  }
}

export function recommendStageBoundaryRepair(state: StageOwnershipRepairState, entityId: string): RecommendedStageBoundaryRepair | null {
  return planStageBoundaryRepair(state, entityId)?.recommendation ?? null
}

export function applyRecommendedStageBoundaryRepair<T extends StageOwnershipRepairState>(
  state: T, recommendation: RecommendedStageBoundaryRepair,
): T {
  const plan = planStageBoundaryRepair(state, recommendation.entityId)
  if (!plan || JSON.stringify(plan.recommendation) !== JSON.stringify(recommendation)) {
    throw new StageOwnershipRepairError(
      'recommended-repair-unavailable', '推荐设置所依据的阶段或记录已经变化，请刷新后重新核对',
    )
  }
  return plan.state
}

function tradeEntityType(trade: Trade): StageOwnershipEntityType | null {
  if (trade.tradeKind === 'paper' || trade.tradeKind === 'backtest' || trade.backtestProjectId !== undefined) return null
  if (trade.tradeKind === 'case') return 'case-trade'
  return trade.status === 'missed' ? 'missed-trade' : 'live-trade'
}

function tradeSource(state: StageOwnershipRepairState, trade: Trade): PendingStageOwnershipSource | undefined {
  if (trade.tradeKind !== 'case' || !trade.sourceTradeId) return undefined
  const source = state.trades.find((candidate) => candidate.id === trade.sourceTradeId)
  return {
    label: '来源交易',
    id: trade.sourceTradeId,
    ...(source ? { reference: source.ref, title: source.symbol } : {}),
  }
}

function tradeContext(trade: Trade): PendingStageOwnershipContext[] {
  return [
    { label: '开仓/记录日期', value: fmtFullDateTime(trade.openedAt) },
    ...(trade.recordedAt ? [{ label: '收录时间', value: fmtFullDateTime(trade.recordedAt) }] : []),
    ...(trade.closedAt ? [{ label: '平仓日期', value: fmtFullDateTime(trade.closedAt) }] : []),
    ...(trade.status === 'missed' && trade.missReason ? [{ label: '错过原因', value: MISS_REASON_META[trade.missReason]?.label ?? '其他' }] : []),
  ]
}

function tradeItem(state: StageOwnershipRepairState, trade: Exclude<Trade, { tradeKind: 'paper' }>): PendingStageOwnershipItem {
  const entityType = tradeEntityType(trade)
  if (!entityType) throw new Error('paper 不属于阶段实体')
  const source = tradeSource(state, trade)
  return {
    entityType,
    entityId: trade.id,
    reference: trade.ref,
    title: trade.symbol,
    summary: trade.ref,
    context: tradeContext(trade),
    source,
    fingerprint: fingerprint(trade, source),
  }
}

function sourceById(
  label: string,
  id: string | null | undefined,
  reference?: string,
  title?: string,
): PendingStageOwnershipSource | undefined {
  if (!id) return undefined
  return { label, id, ...(reference ? { reference } : {}), ...(title ? { title } : {}) }
}

function canArchiveOriginalWeek(stages: readonly LiveStage[], review: WeeklyReview): boolean {
  return review.liveStageId === null && !review.legacyPeriodQuarantine &&
    isCanonicalWeeklyReviewPeriod(review.weekStart, review.weekEnd) &&
    (review.legacyStageBoundaryOverlap === true ||
      !stages.some(stage => stageContainsWeeklyReviewPeriod(stage, review.weekStart, review.weekEnd)))
}

function itemForLocated(state: StageOwnershipRepairState, located: LocatedEntity): PendingStageOwnershipItem {
  const { entity, entityType } = located
  if ('tradeKind' in entity) return tradeItem(state, entity)
  switch (entityType) {
    case 'weekly-review': {
      const review = entity as WeeklyReview
      return {
        entityType,
        entityId: review.id,
        reference: review.id,
        title: isCanonicalWeeklyReviewPeriod(review.weekStart, review.weekEnd)
          ? `${review.weekStart.slice(0, 4)}年 · ${formatWeeklyReviewRange(review.weekStart)}`
          : `${review.weekStart} 至 ${review.weekEnd}`,
        summary: review.status === 'completed' ? '已完成' : '草稿',
        context: [{ label: '最后更新', value: fmtFullDateTime(review.updatedAt) }],
        weeklyPeriod: { weekStart: review.weekStart, weekEnd: review.weekEnd },
        ...(canArchiveOriginalWeek(state.liveStages, review) ? { archiveOriginalWeek: true } : {}),
        ...(review.legacyPeriodQuarantine ? { requiresWeeklyPeriodCorrection: true } : {}),
        fingerprint: fingerprint(review),
      }
    }
    case 'weekly-risk-preparation': {
      const preparation = entity as WeeklyRiskPreparation
      return {
        entityType,
        entityId: preparation.id,
        reference: preparation.id,
        title: preparation.weekStart,
        context: [
          { label: '最后更新', value: fmtFullDateTime(preparation.updatedAt) },
        ],
        source: sourceById('已确认政策版本', preparation.confirmedPolicyVersionId),
        fingerprint: fingerprint(preparation),
      }
    }
    case 'risk-policy-version': {
      const policy = entity as RiskPolicyVersion
      return {
        entityType,
        entityId: policy.id,
        reference: policy.id,
        title: `${policy.effectiveTradingDay} 生效`,
        context: [
          { label: '来源周', value: policy.sourceWeekStart },
          { label: '确认时间', value: fmtFullDateTime(policy.confirmedAt) },
        ],
        fingerprint: fingerprint(policy),
      }
    }
    case 'monthly-risk-limit': {
      const limit = entity as MonthlyRiskLimit
      return {
        entityType,
        entityId: limit.id,
        reference: limit.id,
        title: limit.monthKey,
        context: [
          { label: '锁定时间', value: fmtFullDateTime(limit.lockedAt) },
        ],
        source: sourceById('来源政策版本', limit.sourcePolicyVersionId),
        fingerprint: fingerprint(limit),
      }
    }
    case 'risk-override-event': {
      const override = entity as RiskOverrideEvent
      const sourceTrade = state.trades.find((trade) => trade.id === override.tradeId)
      const source = sourceById(
        '关联交易',
        override.tradeId,
        sourceTrade?.ref ?? override.tradeIdentityAtDecision.ref,
        sourceTrade?.symbol ?? override.tradeIdentityAtDecision.symbol,
      )
      return {
        entityType,
        entityId: override.id,
        reference: override.id,
        title: override.tradeIdentityAtDecision.ref,
        context: [
          { label: '决策交易日', value: override.tradingDayKeyAtDecision },
          { label: '创建时间', value: fmtFullDateTime(override.createdAt) },
          { label: '覆盖原因', value: override.reason || '未填写理由' },
          ...(override.policyVersionId ? [{ label: '政策版本', value: override.policyVersionId }] : []),
        ],
        source,
        fingerprint: fingerprint(override, source),
      }
    }
    case 'live-trade':
    case 'missed-trade':
    case 'case-trade':
      throw new Error('交易实体分派失败')
  }
}

function allLocatedEntities(state: StageOwnershipRepairState): LocatedEntity[] {
  const trades = state.trades.flatMap((trade): LocatedEntity[] => {
    const entityType = tradeEntityType(trade)
    if (!entityType || trade.tradeKind === 'paper') return []
    return [{ entityType, slice: 'trades', entity: trade }]
  })
  return [
    ...trades,
    ...state.weeklyReviews.map((entity): LocatedEntity => ({ entityType: 'weekly-review', slice: 'weeklyReviews', entity })),
    ...state.weeklyRiskPreparations.map((entity): LocatedEntity => ({ entityType: 'weekly-risk-preparation', slice: 'weeklyRiskPreparations', entity })),
    ...state.riskPolicyVersions.map((entity): LocatedEntity => ({ entityType: 'risk-policy-version', slice: 'riskPolicyVersions', entity })),
    ...state.monthlyRiskLimits.map((entity): LocatedEntity => ({ entityType: 'monthly-risk-limit', slice: 'monthlyRiskLimits', entity })),
    ...state.riskOverrideEvents.map((entity): LocatedEntity => ({ entityType: 'risk-override-event', slice: 'riskOverrideEvents', entity })),
  ]
}

export function listPendingStageOwnership(state: StageOwnershipRepairState): PendingStageOwnershipItem[] {
  return allLocatedEntities(state)
    // Cases may intentionally be independent after a live-stage reset. Null is valid,
    // not evidence that they need assigning back into live statistics.
    .filter(({ entity, entityType }) => entity.liveStageId === null && (
      entityType !== 'case-trade' || state.trades.some(source => (
        source.tradeKind === 'live' && source.id === (entity as Trade).sourceTradeId
      ))
    ))
    .map((located) => itemForLocated(state, located))
}

function locateForAssignment(
  state: StageOwnershipRepairState,
  request: AssignPendingStageOwnershipRequest,
): LocatedEntity {
  const sameId = allLocatedEntities(state).filter(({ entity }) => entity.id === request.entityId)
  const matchingEntities = sameId.filter(({ entityType }) => entityType === request.entityType)
  if (matchingEntities.length > 1) {
    throw new StageOwnershipRepairError('stale-request', '待整理项标识不唯一，请刷新或重新导入资料')
  }
  const matching = matchingEntities[0]
  if (!matching) {
    if (sameId.length > 0) {
      throw new StageOwnershipRepairError('wrong-entity-type', '待整理项类型已变化，请刷新后重试')
    }
    const paper = state.trades.find((candidate) => candidate.id === request.entityId && candidate.tradeKind === 'paper')
    if (paper && ['live-trade', 'missed-trade', 'case-trade'].includes(request.entityType)) {
      throw new StageOwnershipRepairError('paper-trade', '模拟交易不属于实盘阶段')
    }
    throw new StageOwnershipRepairError('entity-not-found', '待整理项已不存在，请刷新后重试')
  }
  return matching
}

function validateTargetStage(state: StageOwnershipRepairState, targetId: string): void {
  if (!state.liveStages.some((stage) => stage.id === targetId)) {
    throw new StageOwnershipRepairError('target-stage-not-found', '目标阶段已不存在，请重新选择')
  }
  try {
    assertValidLiveStageState({
      liveStages: state.liveStages,
      currentLiveStageId: state.currentLiveStageId,
    })
  } catch {
    throw new StageOwnershipRepairError('target-stage-invalid', '目标阶段资料无效，无法保存归属')
  }
}

function validateTargetPeriodAvailability(
  state: StageOwnershipRepairState,
  located: LocatedEntity,
  targetId: string,
  correctedWeeklyPeriod?: { weekStart: string; weekEnd: string },
): void {
  let occupied = false
  switch (located.entityType) {
    case 'weekly-review': {
      const entity = located.entity as WeeklyReview
      const weekStart = correctedWeeklyPeriod?.weekStart ?? entity.weekStart
      occupied = state.weeklyReviews.some((candidate) => (
        candidate.id !== entity.id &&
        candidate.liveStageId === targetId &&
        candidate.weekStart === weekStart
      ))
      break
    }
    case 'weekly-risk-preparation': {
      const entity = located.entity as WeeklyRiskPreparation
      occupied = state.weeklyRiskPreparations.some((candidate) => (
        candidate.id !== entity.id &&
        candidate.liveStageId === targetId &&
        candidate.weekStart === entity.weekStart
      ))
      break
    }
    case 'monthly-risk-limit': {
      const entity = located.entity as MonthlyRiskLimit
      occupied = state.monthlyRiskLimits.some((candidate) => (
        candidate.id !== entity.id &&
        candidate.liveStageId === targetId &&
        candidate.monthKey === entity.monthKey
      ))
      break
    }
    case 'live-trade':
    case 'missed-trade':
    case 'case-trade':
    case 'risk-policy-version':
    case 'risk-override-event':
      break
  }
  if (occupied) {
    throw new StageOwnershipRepairError(
      'ownership-conflict',
      '目标阶段已有同周期实体，请先核对已有记录或选择其他阶段',
    )
  }
}

function weeklyReviewPeriodForAssignment(
  state: StageOwnershipRepairState,
  located: LocatedEntity,
  request: AssignPendingStageOwnershipRequest,
): { weekStart: string; weekEnd: string; legacyStageBoundaryOverlap?: true } | undefined {
  if (located.entityType !== 'weekly-review') return undefined
  const review = located.entity as WeeklyReview
  if (review.legacyPeriodQuarantine === true && !request.correctedWeeklyPeriod) {
    throw new StageOwnershipRepairError(
      'invalid-weekly-period',
      '原始周区间无效，必须显式修正周起始与周结束日期',
    )
  }
  const period = request.correctedWeeklyPeriod ?? {
    weekStart: review.weekStart,
    weekEnd: review.weekEnd,
  }
  const target = state.liveStages.find((stage) => stage.id === request.liveStageId)
  if (!target || !isCanonicalWeeklyReviewPeriod(period.weekStart, period.weekEnd)) {
    throw new StageOwnershipRepairError(
      'invalid-weekly-period',
      '修正后的周区间必须是完整的周一至周日',
    )
  }
  if (!stageContainsWeeklyReviewPeriod(target, period.weekStart, period.weekEnd)) {
    if (!request.correctedWeeklyPeriod && (review.legacyStageBoundaryOverlap === true ||
      (request.archiveOriginalWeek && canArchiveOriginalWeek(state.liveStages, review)))) {
      return { ...period, legacyStageBoundaryOverlap: true }
    }
    throw new StageOwnershipRepairError(
      'weekly-period-crosses-stage-boundary',
      '该周是完整周，但跨越目标阶段边界',
    )
  }
  return period
}

/** 自动归属只考虑可靠日期和已存在的阶段。先分配交易，再用同一批结果判断周复盘。 */
export function prepareAutomaticStageOwnership<T extends StageOwnershipRepairState>(state: T): { snapshot: T; count: number } {
  const unchanged = { snapshot: state, count: 0 }
  if (!state.trades.some(t => t.tradeKind === 'live' && t.liveStageId === null) &&
      !state.weeklyReviews.some(r => r.liveStageId === null)) return unchanged
  try {
    validateTargetStage(state, state.currentLiveStageId)
  } catch (error) {
    if (error instanceof StageOwnershipRepairError) return unchanged
    throw error
  }

  const targets = new Map<string, string>()
  const seen = new Set<string>()
  for (const trade of state.trades) {
    // 编号有歧义时不自动分配。重复记录的出现顺序不能改变结果。
    if (seen.has(trade.id)) {
      targets.delete(trade.id)
      continue
    }
    seen.add(trade.id)
    if (trade.tradeKind !== 'live' || trade.liveStageId !== null || trade.backtestProjectId !== undefined) continue
    const day = reliableTradeDay(state, trade)
    if (!day) continue
    const stage = state.liveStages.find(s => s.startsOn <= day && (s.endsOn === null || day <= s.endsOn))
    if (stage) targets.set(trade.id, stage.id)
  }
  for (const { tradeId, entity } of tradeOwnershipDependents(state)) {
    const target = targets.get(tradeId)
    if (target && !compatibleDependentStage(entity, target)) targets.delete(tradeId)
  }

  let count = targets.size
  let snapshot = state
  if (count) {
    const trades = state.trades.map(trade => {
      const target = targets.get(trade.id)
      return target ? assignTradeStage(trade, target) : trade
    })
    snapshot = { ...state, trades }
  }
  for (const review of state.weeklyReviews) {
    if (review.liveStageId !== null || review.legacyPeriodQuarantine === true) continue
    const stage = state.liveStages.find(s => stageContainsWeeklyReviewPeriod(s, review.weekStart, review.weekEnd))
    if (!stage) continue
    try {
      snapshot = assignPendingStageOwnership(snapshot, {
        entityType: 'weekly-review', entityId: review.id, liveStageId: stage.id, expectedFingerprint: fingerprint(review),
      })
      count++
    } catch (error) {
      if (!(error instanceof StageOwnershipRepairError)) throw error
    }
  }
  return { snapshot, count }
}

function requireReferenceStage(
  entity: unknown,
  targetId: string,
  label: string,
): void {
  const liveStageId = typeof entity === 'object' && entity !== null && 'liveStageId' in entity
    ? entity.liveStageId
    : undefined
  if (liveStageId === undefined) {
    throw new StageOwnershipRepairError('relationship-conflict', `${label}不存在或不属于实盘阶段，请先核对关系`)
  }
  if (liveStageId === null) {
    throw new StageOwnershipRepairError('dependency-pending', `${label}仍在阶段待整理队列，请先完成其归属`)
  }
  if (liveStageId !== targetId) {
    throw new StageOwnershipRepairError('relationship-conflict', `${label}与目标阶段不一致，不能跨阶段建立关系`)
  }
}

function* tradeOwnershipDependents(state: StageOwnershipRepairState) {
  for (const entity of state.trades) {
    if (entity.tradeKind === 'case' && entity.sourceTradeId) yield { tradeId: entity.sourceTradeId, entity, label: '引用该交易的案例' }
  }
  for (const entity of state.riskOverrideEvents) {
    yield { tradeId: entity.tradeId, entity, label: '引用该交易的风险覆盖记录' }
  }
}

function compatibleDependentStage(entity: { liveStageId?: string | null }, targetId: string) {
  return entity.liveStageId === null || entity.liveStageId === targetId
}

function requireAssignedDependentStage(entity: { liveStageId?: string | null }, targetId: string, label: string): void {
  if (!compatibleDependentStage(entity, targetId)) {
    throw new StageOwnershipRepairError('relationship-conflict', `${label}已归入其他阶段，不能把其来源分配到目标阶段`)
  }
}

function hasCompleteFrozenOverrideIdentity(event: RiskOverrideEvent): boolean {
  return event.tradeIdentityAtDecision.tradeKind === 'live' &&
    event.tradeIdentityAtDecision.ref.trim().length > 0 &&
    event.tradeIdentityAtDecision.symbol.trim().length > 0
}

function requireTradeReferenceOrFrozenIdentity(
  entity: unknown,
  targetId: string,
  hasFrozenIdentity: boolean,
  label: string,
): void {
  if (entity === undefined && hasFrozenIdentity) return
  requireReferenceStage(entity, targetId, label)
}

function validateRelationshipGraph(
  state: StageOwnershipRepairState,
  located: LocatedEntity,
  targetId: string,
): void {
  switch (located.entityType) {
    case 'case-trade': {
      const entity = located.entity as Extract<Trade, { tradeKind: 'case' }>
      if (entity.sourceTradeId) {
        const source = state.trades.find((candidate) => candidate.id === entity.sourceTradeId && candidate.tradeKind !== 'paper')
        requireReferenceStage(source, targetId, '来源交易')
      }
      break
    }
    case 'weekly-risk-preparation': {
      const entity = located.entity as WeeklyRiskPreparation
      if (entity.confirmedPolicyVersionId) {
        requireReferenceStage(
          state.riskPolicyVersions.find((candidate) => candidate.id === entity.confirmedPolicyVersionId),
          targetId,
          '已确认政策版本',
        )
      }
      break
    }
    case 'monthly-risk-limit': {
      const entity = located.entity as MonthlyRiskLimit
      requireReferenceStage(
        state.riskPolicyVersions.find((candidate) => candidate.id === entity.sourcePolicyVersionId),
        targetId,
        '来源政策版本',
      )
      break
    }
    case 'risk-override-event': {
      const entity = located.entity as RiskOverrideEvent
      requireTradeReferenceOrFrozenIdentity(
        state.trades.find((candidate) => candidate.id === entity.tradeId && candidate.tradeKind !== 'paper'),
        targetId,
        hasCompleteFrozenOverrideIdentity(entity),
        '关联交易',
      )
      if (entity.policyVersionId) {
        requireReferenceStage(
          state.riskPolicyVersions.find((candidate) => candidate.id === entity.policyVersionId),
          targetId,
          '关联政策版本',
        )
      }
      break
    }
    case 'live-trade':
    case 'missed-trade':
      break
    case 'risk-policy-version': {
      const id = located.entity.id
      for (const preparation of state.weeklyRiskPreparations.filter((candidate) => candidate.confirmedPolicyVersionId === id)) {
        requireAssignedDependentStage(preparation, targetId, '引用该政策的周风险准备')
      }
      for (const limit of state.monthlyRiskLimits.filter((candidate) => candidate.sourcePolicyVersionId === id)) {
        requireAssignedDependentStage(limit, targetId, '引用该政策的月度风险限额')
      }
      for (const override of state.riskOverrideEvents.filter((candidate) => candidate.policyVersionId === id)) {
        requireAssignedDependentStage(override, targetId, '引用该政策的风险覆盖记录')
      }
      break
    }
    case 'weekly-review':
      {
        const review = located.entity as WeeklyReview
        const tradesById = new Map<string, Trade>()
        for (const trade of state.trades) {
          if (trade.tradeKind !== 'paper' && !tradesById.has(trade.id)) tradesById.set(trade.id, trade)
        }
        const embeddedPolicies = review.riskSnapshot?.policyVersions ?? []
        for (const policy of embeddedPolicies) {
          if (policy.liveStageId !== null) requireReferenceStage(policy, targetId, '冻结风险政策')
        }
        for (const event of review.riskSnapshot?.overrideEvents ?? []) {
          if (event.liveStageId !== null) requireReferenceStage(event, targetId, '冻结风险覆盖记录')
          requireTradeReferenceOrFrozenIdentity(
            tradesById.get(event.tradeId),
            targetId,
            hasCompleteFrozenOverrideIdentity(event),
            '冻结风险覆盖关联交易',
          )
          if (event.policyVersionId) {
            const embeddedPolicy = embeddedPolicies.find((candidate) => candidate.id === event.policyVersionId)
            if (embeddedPolicy) {
              // outer review 是冻结图的唯一修复边界；图内 pending policy 会在本次
              // assignment 与 pending override 一起原子绑定，不存在可先行修复的独立队列项。
              if (embeddedPolicy.liveStageId !== null) {
                requireReferenceStage(embeddedPolicy, targetId, '冻结风险覆盖关联政策')
              }
            } else {
              requireReferenceStage(
                state.riskPolicyVersions.find((candidate) => candidate.id === event.policyVersionId),
                targetId,
                '冻结风险覆盖关联政策',
              )
            }
          }
        }
        for (const [tradeId, evidence] of weeklyReviewTradeReferences(review)) {
          requireTradeReferenceOrFrozenIdentity(
            tradesById.get(tradeId),
            targetId,
            evidence === 'frozen',
            '周复盘引用交易',
          )
        }
      }
      break
  }

  if (located.entityType === 'live-trade' || located.entityType === 'missed-trade' || located.entityType === 'case-trade') {
    for (const dependent of tradeOwnershipDependents(state)) {
      if (dependent.tradeId === located.entity.id) requireAssignedDependentStage(dependent.entity, targetId, dependent.label)
    }
  }
}

function replaceOwnership<T extends { id: string; liveStageId?: string | null }>(
  records: T[],
  entityId: string,
  liveStageId: string | null,
): T[] {
  return records.map((entity) => entity.id === entityId ? { ...entity, liveStageId } : entity)
}

function replaceTradeOwnership(records: Trade[], entityId: string, liveStageId: string | null): Trade[] {
  return records.map((trade) => (
    trade.id === entityId && trade.tradeKind !== 'paper'
      ? assignTradeStage(trade, liveStageId)
      : trade
  ))
}

export function validatePendingStageOwnership(
  state: StageOwnershipRepairState,
  request: AssignPendingStageOwnershipRequest,
) {
  const located = locateForAssignment(state, request)
  if (located.entity.liveStageId === undefined) {
    throw new StageOwnershipRepairError('invalid-ownership', '实体仍是未迁移 schema 状态，不能静默修复')
  }
  if (located.entity.liveStageId !== null) {
    throw new StageOwnershipRepairError('already-assigned', '实体已经完成阶段归属，请刷新后核对')
  }
  if (!request.expectedFingerprint) {
    throw new StageOwnershipRepairError('missing-fingerprint', '缺少待整理项指纹，不能执行归属修复')
  }
  if (request.expectedFingerprint !== itemForLocated(state, located).fingerprint) {
    throw new StageOwnershipRepairError('stale-request', '待整理项在选择后发生变化，请刷新上下文再保存')
  }
  validateTargetStage(state, request.liveStageId)
  const weeklyReviewPeriod = weeklyReviewPeriodForAssignment(state, located, request)
  validateRelationshipGraph(state, located, request.liveStageId)
  validateTargetPeriodAvailability(state, located, request.liveStageId, weeklyReviewPeriod)
  return { located, weeklyReviewPeriod }
}

export function assignPendingStageOwnership<T extends StageOwnershipRepairState>(
  state: T,
  request: AssignPendingStageOwnershipRequest,
): T {
  const { located, weeklyReviewPeriod } = validatePendingStageOwnership(state, request)
  switch (located.slice) {
    case 'trades':
      return { ...state, trades: replaceTradeOwnership(state.trades, request.entityId, request.liveStageId) } as T
    case 'weeklyReviews':
      return {
        ...state,
        weeklyReviews: state.weeklyReviews.map((review) => {
          if (review.id !== request.entityId) return review
          const { legacyPeriodQuarantine: _legacyPeriodQuarantine, ...reviewWithoutQuarantine } = review
          return {
            ...reviewWithoutQuarantine,
            liveStageId: request.liveStageId,
            ...(weeklyReviewPeriod?.legacyStageBoundaryOverlap ? { legacyStageBoundaryOverlap: true as const } : {}),
            weekStart: weeklyReviewPeriod?.weekStart ?? review.weekStart,
            weekEnd: weeklyReviewPeriod?.weekEnd ?? review.weekEnd,
            riskSnapshot: review.riskSnapshot
              ? {
                  ...review.riskSnapshot,
                  policyVersions: review.riskSnapshot.policyVersions.map((policy) => (
                    policy.liveStageId === null ? { ...policy, liveStageId: request.liveStageId } : policy
                  )),
                  overrideEvents: review.riskSnapshot.overrideEvents.map((event) => (
                    event.liveStageId === null ? { ...event, liveStageId: request.liveStageId } : event
                  )),
                }
              : undefined,
          }
        }),
      } as T
    case 'weeklyRiskPreparations':
      return { ...state, weeklyRiskPreparations: replaceOwnership(state.weeklyRiskPreparations, request.entityId, request.liveStageId) } as T
    case 'riskPolicyVersions':
      return { ...state, riskPolicyVersions: replaceOwnership(state.riskPolicyVersions, request.entityId, request.liveStageId) } as T
    case 'monthlyRiskLimits':
      return { ...state, monthlyRiskLimits: replaceOwnership(state.monthlyRiskLimits, request.entityId, request.liveStageId) } as T
    case 'riskOverrideEvents':
      return { ...state, riskOverrideEvents: replaceOwnership(state.riskOverrideEvents, request.entityId, request.liveStageId) } as T
  }
}

export function rollbackAssignedStageOwnership<T extends StageOwnershipRepairState>(
  state: T,
  request: RollbackAssignedStageOwnershipRequest,
): T {
  let located: LocatedEntity
  try {
    located = locateForAssignment(state, {
      entityType: request.entityType,
      entityId: request.entityId,
      liveStageId: request.assignedLiveStageId,
      expectedFingerprint: '__rollback_identity_only__',
    })
  } catch {
    throw new StageOwnershipRepairError('rollback-conflict', '回滚目标已删除或类型已变化，未覆盖最新资料')
  }
  if (located.entity.liveStageId !== request.assignedLiveStageId) {
    throw new StageOwnershipRepairError('rollback-conflict', '回滚目标的阶段归属已变化，未覆盖最新资料')
  }

  switch (located.slice) {
    case 'trades':
      return { ...state, trades: replaceTradeOwnership(state.trades, request.entityId, null) } as T
    case 'weeklyReviews':
      return {
        ...state,
        weeklyReviews: state.weeklyReviews.map((review) => {
          if (review.id !== request.entityId) return review
          const previous = request.weeklyReviewPrevious
          if (!previous) return { ...review, liveStageId: null }
          if (review.weekStart !== previous.assignedWeekStart || review.weekEnd !== previous.assignedWeekEnd) {
            throw new StageOwnershipRepairError('rollback-conflict', '回滚目标的周区间已变化，未覆盖最新资料')
          }
          if (previous.addedBoundaryOverlap && !review.legacyStageBoundaryOverlap) {
            throw new StageOwnershipRepairError('rollback-conflict', '周复盘的归档状态已变化')
          }
          const pendingPolicies = new Set(previous.pendingPolicyVersionIds)
          const pendingOverrides = new Set(previous.pendingOverrideEventIds)
          for (const policy of review.riskSnapshot?.policyVersions ?? []) {
            if (pendingPolicies.has(policy.id) && policy.liveStageId !== request.assignedLiveStageId) {
              throw new StageOwnershipRepairError('rollback-conflict', '回滚目标的冻结风险政策已变化，未覆盖最新资料')
            }
          }
          for (const event of review.riskSnapshot?.overrideEvents ?? []) {
            if (pendingOverrides.has(event.id) && event.liveStageId !== request.assignedLiveStageId) {
              throw new StageOwnershipRepairError('rollback-conflict', '回滚目标的冻结风险覆盖记录已变化，未覆盖最新资料')
            }
          }
          const restored = { ...review }
          if (previous.addedBoundaryOverlap) delete restored.legacyStageBoundaryOverlap
          return {
            ...restored,
            liveStageId: null,
            weekStart: previous.weekStart,
            weekEnd: previous.weekEnd,
            ...(previous.legacyPeriodQuarantine === true ? { legacyPeriodQuarantine: true as const } : {}),
            riskSnapshot: review.riskSnapshot
              ? {
                  ...review.riskSnapshot,
                  policyVersions: review.riskSnapshot.policyVersions.map((policy) => (
                    pendingPolicies.has(policy.id) ? { ...policy, liveStageId: null } : policy
                  )),
                  overrideEvents: review.riskSnapshot.overrideEvents.map((event) => (
                    pendingOverrides.has(event.id) ? { ...event, liveStageId: null } : event
                  )),
                }
              : undefined,
          }
        }),
      } as T
    case 'weeklyRiskPreparations':
      return { ...state, weeklyRiskPreparations: replaceOwnership(state.weeklyRiskPreparations, request.entityId, null) } as T
    case 'riskPolicyVersions':
      return { ...state, riskPolicyVersions: replaceOwnership(state.riskPolicyVersions, request.entityId, null) } as T
    case 'monthlyRiskLimits':
      return { ...state, monthlyRiskLimits: replaceOwnership(state.monthlyRiskLimits, request.entityId, null) } as T
    case 'riskOverrideEvents':
      return { ...state, riskOverrideEvents: replaceOwnership(state.riskOverrideEvents, request.entityId, null) } as T
  }
}
