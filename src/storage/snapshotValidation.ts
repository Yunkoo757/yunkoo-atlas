import { isCalendarDay, parseCalendarDay } from '@/lib/calendarDay'
import { WEEKLY_TRADE_MARK_FIELDS, weeklyReviewTradeReferences } from '@/data/weeklyReviewTradeReferences'
import { hasLegacyStageFields } from '@/lib/stageMigration'
import { isBacktestProject } from '@/lib/backtestProjects'
import type { PersistedSnapshot } from '@/storage/types'
import {
  CASE_TYPE_META, CONVICTION_META, MASTERY_STATE_META, MISS_REASON_META, REVIEW_CATEGORY_META,
  STATUS_META, TRADE_KIND_META, isActivityEvent, isTradeMetadataKey, isTradeSide, normalizeCashCurrency,
} from '@/data/trades'
import { isExecutedClosed } from '@/lib/tradeStatus'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { isTradeResultAuthorityConsistent } from '@/lib/tradeTruth'
import { closedTradingDayKeyFromClosedAt } from '@/lib/riskBudget'
import { hasCanonicalRiskAmount } from '@/lib/riskPolicyValidity'
import { assertValidLiveStageState } from '@/lib/liveStages'
import { isCanonicalWeeklyReviewPeriod, stageContainsWeeklyReviewPeriod } from '@/lib/weeklyReviewPeriod'
import { isSafeAssetId } from '@/storage/assetId'
import { isPositiveUsd } from '@/lib/openingRisk'
import { isTradeSettlement } from '@/lib/tradeSettlement'

const RESULT_SOURCES = new Set(['pnl', 'r', 'price', 'imported'])
const REVIEW_STATUSES = new Set(['unreviewed', 'reviewed', 'focus'])
const DISPLAY_SORTS = new Set(['date', 'pnl', 'conviction'])
const DISPLAY_SORT_DIRECTIONS = new Set(['asc', 'desc'])
const SIDEBAR_SYSTEM_IDS = new Set(['active', 'favorites', 'missed', 'paper'])
const CASE_VIEW_SCOPES = new Set(['focus', 'mistakes', 'unreviewed', 'reviewed', 'exemplar', 'missed'])
const WEEKLY_REVIEW_STATUSES = new Set(['draft', 'completed'])
const WEEKLY_COMMITMENT_RESULTS = new Set(['done', 'partial', 'missed', 'not-applicable'])
const RISK_COVERAGES = new Set(['complete', 'partial', 'unknown'])
const RISK_UNKNOWN_REASONS = new Set([
  'missing-loss-pnl',
  'result-conflict',
  'missing-policy',
  'missing-close-date',
  'invalid-close-date',
  'future-loss-close-date',
  'invalid-live-cycle-start',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isNullableFiniteNumber(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isFinite(value))
}

function isCanonicalMonth(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}$/.test(value) &&
    isCalendarDay(`${value}-01`)
}

function isTimestamp(value: unknown): value is string {
  return isCanonicalIsoInstant(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim())
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isTradeComment(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.text === 'string' &&
    typeof value.createdAt === 'string'
}

function isSidebarTarget(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (value.kind === 'system') {
    if (!isEnumMember(SIDEBAR_SYSTEM_IDS, value.id)) return false
    if (value.workspaces === undefined) return true
    if (!Array.isArray(value.workspaces)) return false
    const id = value.id
    const allowed =
      id === 'missed' ? new Set(['trade', 'paper', 'case'])
        : id === 'active' ? new Set(['trade', 'paper'])
          : null
    if (!allowed) return value.workspaces.length === 0
    return value.workspaces.every(
      (workspace) => typeof workspace === 'string' && allowed.has(workspace),
    )
  }
  if (value.kind === 'saved-view') return typeof value.viewId === 'string' && Boolean(value.viewId.trim())
  if (value.kind === 'strategy') return typeof value.strategyId === 'string' && Boolean(value.strategyId.trim())
  if (value.kind === 'case-view') return isEnumMember(CASE_VIEW_SCOPES, value.scope)
  // 兼容短暂写入过的 quick-view 钉选：允许读入，随后由 normalizeSidebarWorkspaceItems 合并
  if (value.kind === 'quick-view') {
    const { workspace, view } = value
    if (!(workspace === 'trade' || workspace === 'paper' || workspace === 'case')) return false
    if (!(view === 'missed' || view === 'active')) return false
    if (workspace === 'case' && view === 'active') return false
    return true
  }
  return false
}

function isSidebarWorkspaceItem(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    Boolean(value.id.trim()) &&
    isSidebarTarget(value.target) &&
    (value.placement === 'pinned' || value.placement === 'overflow') &&
    typeof value.order === 'number' &&
    Number.isFinite(value.order)
}

function isWorkspaceMemoryEntry(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.pathname === 'string' &&
    (value.search === undefined || typeof value.search === 'string')
}

function isDisplayPrefs(value: unknown): boolean {
  if (value === undefined) return true
  if (!isRecord(value)) return false
  // 旧显示字段继续严格校验；新增焦点字段由 normalizeDisplay 将缺失或非法值回退为 false。
  for (const field of ['hideClosed', 'showEmptyGroups', 'groupByStrategy', 'groupByDate', 'privacyMode', 'reviewContextPinned']) {
    if (value[field] !== undefined && typeof value[field] !== 'boolean') return false
  }
  if (value.sortBy !== undefined && !isEnumMember(DISPLAY_SORTS, value.sortBy)) return false
  if (
    value.sortDirection !== undefined &&
    !isEnumMember(DISPLAY_SORT_DIRECTIONS, value.sortDirection)
  ) return false
  if (
    value.tradingDayStartHour !== undefined &&
    !(
      typeof value.tradingDayStartHour === 'number' &&
      Number.isInteger(value.tradingDayStartHour) &&
      value.tradingDayStartHour >= 0 &&
      value.tradingDayStartHour <= 23
    )
  ) {
    return false
  }
  if (value.sidebarPins !== undefined && !isStringArray(value.sidebarPins)) return false
  if (value.sidebarPrimaryOrder !== undefined && !isStringArray(value.sidebarPrimaryOrder)) return false
  if (value.sidebarWorkspaceItems !== undefined && (
    !Array.isArray(value.sidebarWorkspaceItems) ||
    !value.sidebarWorkspaceItems.every(isSidebarWorkspaceItem)
  )) return false
  if (value.workspaceMemory !== undefined) {
    if (!isRecord(value.workspaceMemory)) return false
    for (const field of ['today', 'trade', 'case']) {
      const entry = value.workspaceMemory[field]
      if (entry !== undefined && !isWorkspaceMemoryEntry(entry)) return false
    }
  }
  return true
}

const REVIEW_POOL_SOURCES = new Set(['case', 'live', 'paper'])
const REVIEW_POOL_RESULTS = new Set(['win', 'loss', 'breakeven', 'missed'])
const SYSTEM_REVIEW_POOL_IDS = new Set(['all', 'cases', 'losses', 'wins', 'missed', 'boosted'])

function isEnumMember(allowed: ReadonlySet<string>, value: unknown): value is string {
  return typeof value === 'string' && allowed.has(value)
}

function isEnumArray(value: unknown, allowed: ReadonlySet<string>): boolean {
  return Array.isArray(value) && value.every((item) => isEnumMember(allowed, item))
}

function isReviewStageSourceValue(value: unknown): boolean {
  if (value === undefined) return true
  if (value === 'current-and-history' || value === 'current' || value === 'all-history') return true
  return isRecord(value) && isStringArray(value.stageIds)
}

function isReviewPoolPresets(value: unknown): boolean {
  if (value === undefined) return true
  if (!Array.isArray(value)) return false
  const ids = new Set<string>()
  for (const preset of value) {
    if (!isRecord(preset) || typeof preset.id !== 'string' || !preset.id.trim() || ids.has(preset.id)) return false
    if (typeof preset.name !== 'string' || !preset.name.trim()) return false
    if (typeof preset.createdAt !== 'string' || typeof preset.updatedAt !== 'string') return false
    if (!isRecord(preset.filters)) return false
    const filters = preset.filters
    if (!isEnumArray(filters.sources, REVIEW_POOL_SOURCES)) return false
    if (!isEnumArray(filters.results, REVIEW_POOL_RESULTS)) return false
    if (!Array.isArray(filters.caseTypes) || !filters.caseTypes.every(type => isTradeMetadataKey(CASE_TYPE_META, type))) return false
    if (!isStringArray(filters.strategyIds) || !isStringArray(filters.symbols)) return false
    if (!Array.isArray(filters.sides) || !filters.sides.every(isTradeSide)) return false
    if (!isStringArray(filters.tags) || !isStringArray(filters.mistakeTags)) return false
    if (typeof filters.requireContent !== 'boolean' || !isReviewStageSourceValue(filters.stageSource)) return false
    ids.add(preset.id)
  }
  return true
}

function isReviewPoolLayout(value: unknown): boolean {
  if (value === undefined) return true
  if (!isRecord(value) || !Array.isArray(value.homeOrder) || !Array.isArray(value.hiddenSystemIds)) return false
  if (!value.hiddenSystemIds.every((id) => typeof id === 'string' && id !== 'all' && SYSTEM_REVIEW_POOL_IDS.has(id))) return false
  return value.homeOrder.every((item) => {
    if (!isRecord(item) || (item.kind !== 'system' && item.kind !== 'custom') || typeof item.id !== 'string') return false
    return item.kind === 'custom' ? Boolean(item.id.trim()) : SYSTEM_REVIEW_POOL_IDS.has(item.id)
  })
}

function isReviewTemplates(value: unknown): boolean {
  return value === undefined || (
    Array.isArray(value) &&
    value.length <= 30 &&
    value.every((template) =>
      isRecord(template) &&
      typeof template.id === 'string' && Boolean(template.id.trim()) &&
      typeof template.name === 'string' && Boolean(template.name.trim()) && template.name.length <= 40 &&
      typeof template.content === 'string' && template.content.length <= 4000
    ) &&
    !hasDuplicateStringId(value)
  )
}

export function isValidPersistedTrade(
  value: unknown,
): value is PersistedSnapshot['trades'][number] {
  if (!isRecord(value)) return false
  if (
    typeof value.id !== 'string' || !value.id.trim() ||
    typeof value.ref !== 'string' ||
    typeof value.symbol !== 'string' ||
    typeof value.strategyId !== 'string' || !value.strategyId.trim() ||
    typeof value.openedAt !== 'string' ||
    !isStringArray(value.tags) ||
    typeof value.note !== 'string' ||
    !isTradeSide(value.side) ||
    !isTradeMetadataKey(STATUS_META, value.status) ||
    !isTradeMetadataKey(CONVICTION_META, value.conviction) ||
    typeof value.entry !== 'number' ||
    !Number.isFinite(value.entry) ||
    typeof value.size !== 'number' ||
    !Number.isFinite(value.size)
  ) return false
  if (value.tradeKind !== undefined && !isTradeMetadataKey(TRADE_KIND_META, value.tradeKind)) return false
  if (value.mistakeTags !== undefined && !isStringArray(value.mistakeTags)) return false
  if (value.reviewStatus !== undefined && !isEnumMember(REVIEW_STATUSES, value.reviewStatus)) return false
  if (value.reviewCategory !== undefined && !isTradeMetadataKey(REVIEW_CATEGORY_META, value.reviewCategory)) return false
  if (value.isFocusCase !== undefined && typeof value.isFocusCase !== 'boolean') return false
  if (value.caseType !== undefined && !isTradeMetadataKey(CASE_TYPE_META, value.caseType)) return false
  if (value.decisionImageId != null && (value.tradeKind !== 'case' || !isSafeAssetId(value.decisionImageId))) return false
  if (value.masteryState !== undefined && !isTradeMetadataKey(MASTERY_STATE_META, value.masteryState)) return false
  if (value.missReason !== undefined && !isTradeMetadataKey(MISS_REASON_META, value.missReason)) return false
  for (const field of [
    'session',
    'timeframe',
    'narrative',
    'psychology',
    'recordedAt',
    'sourceTradeId',
    'backtestProjectId',
    'sourceNoteHtml',
    'deletedAt',
    'deletionId',
    'deletedBy',
  ]) {
    if (value[field] !== undefined && typeof value[field] !== 'string') return false
  }
  if (
    value.nextReviewAt !== undefined &&
    value.nextReviewAt !== null &&
    typeof value.nextReviewAt !== 'string'
  ) return false
  if (!isNullableFiniteNumber(value.exit)) return false
  if (!isNullableFiniteNumber(value.pnl)) return false
  if (
    Object.prototype.hasOwnProperty.call(value, 'cashCurrency') &&
    value.cashCurrency !== null &&
    (typeof value.cashCurrency !== 'string' || normalizeCashCurrency(value.cashCurrency) !== value.cashCurrency)
  ) return false
  if (!isNullableFiniteNumber(value.rMultiple)) return false
  if (value.openingRisk !== undefined) {
    const risk = value.openingRisk
    if (!isRecord(risk) || !isPositiveUsd(risk.amountUsd) ||
      (risk.stopRiskUsd !== undefined && !isPositiveUsd(risk.stopRiskUsd)) ||
      (risk.usdPerPriceUnit !== undefined && !isPositiveFiniteNumber(risk.usdPerPriceUnit)) ||
      (risk.confirmedAt !== undefined && !isTimestamp(risk.confirmedAt))) return false
  }
  if (value.settlement !== undefined && !isTradeSettlement(value.settlement)) return false
  if (value.stopLoss !== undefined && !isNullableFiniteNumber(value.stopLoss)) return false
  if (value.initialStopLoss !== undefined && !isNullableFiniteNumber(value.initialStopLoss)) return false
  if (value.stopLossPips !== undefined && !isNullableFiniteNumber(value.stopLossPips)) return false
  if (value.initialStopTicks != null && (typeof value.initialStopTicks !== 'number' ||
    !Number.isSafeInteger(value.initialStopTicks) || value.initialStopTicks < 0)) return false
  if (value.stopLossPoints !== undefined && (!isNullableFiniteNumber(value.stopLossPoints) ||
    (typeof value.stopLossPoints === 'number' && value.stopLossPoints < 0))) return false
  if (value.resultSource !== undefined && !isEnumMember(RESULT_SOURCES, value.resultSource)) return false
  if (!isTradeResultAuthorityConsistent(value)) return false
  if (value.closedAt !== null && typeof value.closedAt !== 'string') return false
  if (value.closedTradingDayKey !== undefined && !isCalendarDay(value.closedTradingDayKey)) return false
  if (
    value.tradeKind === 'live' &&
    isExecutedClosed(value.status) &&
    typeof value.closedAt === 'string' &&
    closedTradingDayKeyFromClosedAt(value.closedAt, 0) !== null &&
    !isCalendarDay(value.closedTradingDayKey)
  ) return false
  if (value.reviewedAt !== undefined && value.reviewedAt !== null && typeof value.reviewedAt !== 'string') return false
  if (value.comments !== undefined && (
    !Array.isArray(value.comments) || !value.comments.every(isTradeComment)
  )) return false
  if (value.activities !== undefined && (
    !Array.isArray(value.activities) || !value.activities.every(isActivityEvent)
  )) return false
  if (value.importProvenance !== undefined) {
    const provenance = value.importProvenance
    if (
      !isRecord(provenance) ||
      provenance.source !== 'notion' ||
      !isCanonicalIsoInstant(provenance.importedAt) ||
      provenance.openedAtSource !== 'notion-date' ||
      (provenance.closedAtSource !== 'missing-in-source' && provenance.closedAtSource !== 'notion-close-date')
    ) return false
  }
  return true
}

function isKeyChord(value: unknown): boolean {
  if (!isRecord(value) || typeof value.key !== 'string' || !value.key.trim()) return false
  for (const field of ['mod', 'shift', 'alt']) {
    if (value[field] !== undefined && typeof value[field] !== 'boolean') return false
  }
  return true
}

function isShortcutBinding(value: unknown): boolean {
  return isKeyChord(value) || (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(isKeyChord)
  )
}

function isShortcutOverrides(value: unknown): boolean {
  if (value === undefined) return true
  if (!isRecord(value)) return false
  return Object.entries(value).every(([id, binding]) => (
    Boolean(id.trim()) && (binding === null || isShortcutBinding(binding))
  ))
}

function isUserProfile(value: unknown): boolean {
  return value === undefined || (
    isRecord(value) &&
    (value.avatarId === null || typeof value.avatarId === 'string') &&
    typeof value.displayName === 'string' &&
    (
      value.customAvatarDataUrl === undefined ||
      value.customAvatarDataUrl === null ||
      typeof value.customAvatarDataUrl === 'string'
    ) && (
      value.legacyCashCurrencyAssumption === null || (
        isRecord(value.legacyCashCurrencyAssumption) &&
        value.legacyCashCurrencyAssumption.currency === 'USD' &&
        isCanonicalIsoInstant(value.legacyCashCurrencyAssumption.confirmedAt)
      )
    )
  )
}

function isSavedTradeView(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (
    typeof value.id !== 'string' || !value.id.trim() ||
    typeof value.name !== 'string' || !value.name.trim() ||
    typeof value.pathname !== 'string' ||
    typeof value.pinned !== 'boolean' ||
    typeof value.order !== 'number' || !Number.isFinite(value.order) ||
    typeof value.createdAt !== 'string' ||
    typeof value.updatedAt !== 'string' ||
    !isRecord(value.search)
  ) return false
  return Object.entries(value.search).every(([key, item]) => (
    Boolean(key.trim()) && typeof item === 'string'
  ))
}

function isSavedTradeViews(value: unknown): boolean {
  return value === undefined || (
    Array.isArray(value) && value.every(isSavedTradeView)
  )
}

function isSymbolIconOverride(value: unknown): boolean {
  if (!isRecord(value) || typeof value.updatedAt !== 'string' || !value.updatedAt.trim()) return false
  for (const field of ['presetId', 'customDataUrl']) {
    if (
      value[field] !== undefined &&
      value[field] !== null &&
      typeof value[field] !== 'string'
    ) return false
  }
  return true
}

function isSymbolIcons(value: unknown): boolean {
  return value === undefined || (
    isRecord(value) && Object.entries(value).every(([symbol, override]) => (
      Boolean(symbol.trim()) && isSymbolIconOverride(override)
    ))
  )
}

function hasDuplicateStringId(values: unknown[]): boolean {
  const ids = new Set<string>()
  for (const value of values) {
    if (!isRecord(value) || typeof value.id !== 'string') continue
    if (ids.has(value.id)) return true
    ids.add(value.id)
  }
  return false
}

function isWeeklyReviewMetrics(value: unknown): boolean {
  if (!isRecord(value)) return false
  for (const field of [
    'tradeCount', 'reviewedCount', 'evaluatedCount', 'winCount', 'lossCount',
    'breakevenCount', 'conflictCount', 'pnlCount', 'totalPnl', 'rCount',
  ]) {
    if (typeof value[field] !== 'number' || !Number.isFinite(value[field])) return false
  }
  if (!isNullableFiniteNumber(value.winRate) || !isNullableFiniteNumber(value.averageR)) return false
  if (!isRecord(value.mistakeTagCounts) || !Object.values(value.mistakeTagCounts).every(
    (count) => typeof count === 'number' && Number.isFinite(count),
  )) return false
  if (value.missedCount !== undefined && (
    typeof value.missedCount !== 'number' || !Number.isFinite(value.missedCount)
  )) return false
  return value.missedReasonCounts === undefined || (
    isRecord(value.missedReasonCounts) && Object.values(value.missedReasonCounts).every(
      (count) => typeof count === 'number' && Number.isFinite(count),
    )
  )
}

function isWeeklyReviewEvidenceTrade(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === 'string' && Boolean(value.id.trim()) &&
    typeof value.ref === 'string' &&
    typeof value.symbol === 'string' &&
    isTradeMetadataKey(STATUS_META, value.status) &&
    isNullableFiniteNumber(value.pnl) &&
    isNullableFiniteNumber(value.rMultiple) &&
    (
      !Object.prototype.hasOwnProperty.call(value, 'cashCurrency') ||
      value.cashCurrency === null ||
      (typeof value.cashCurrency === 'string' && normalizeCashCurrency(value.cashCurrency) === value.cashCurrency)
    ) &&
    (value.missReason === undefined || isTradeMetadataKey(MISS_REASON_META, value.missReason))
}

function isWeeklyReviewEvidenceSnapshot(value: unknown): boolean {
  return isRecord(value) &&
    Array.isArray(value.trades) && value.trades.every(isWeeklyReviewEvidenceTrade) &&
    Array.isArray(value.missedTrades) && value.missedTrades.every(isWeeklyReviewEvidenceTrade) &&
    (
      value.legacyCashCurrencyAssumption === undefined ||
      value.legacyCashCurrencyAssumption === null ||
      (
        isRecord(value.legacyCashCurrencyAssumption) &&
        value.legacyCashCurrencyAssumption.currency === 'USD' &&
        isCanonicalIsoInstant(value.legacyCashCurrencyAssumption.confirmedAt)
      )
    )
}

function isWeeklyPreviousCommitment(value: unknown): boolean {
  return isRecord(value) &&
    isCalendarDay(value.weekStart) &&
    typeof value.text === 'string' && !!value.text.trim() &&
    typeof value.criteria === 'string' &&
    Array.isArray(value.evidence) && !hasDuplicateStringId(value.evidence) &&
    value.evidence.every((item) => isRecord(item) &&
      typeof item.id === 'string' && !!item.id.trim() &&
      typeof item.ref === 'string' && typeof item.symbol === 'string' &&
      (item.tradeKind === 'live' || item.tradeKind === 'case'),
    )
}

function isWeeklyReview(value: unknown): boolean {
  if (!isRecord(value)) return false
  const quarantinedPeriod = value.legacyPeriodQuarantine === true
  const legacyStageBoundaryOverlap = value.legacyStageBoundaryOverlap === true
  if (
    typeof value.id !== 'string' || !value.id.trim() ||
    typeof value.weekStart !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.weekStart) ||
    typeof value.weekEnd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.weekEnd) ||
    (value.legacyPeriodQuarantine !== undefined && !quarantinedPeriod) ||
    (value.legacyStageBoundaryOverlap !== undefined && !legacyStageBoundaryOverlap) ||
    (quarantinedPeriod && legacyStageBoundaryOverlap) ||
    (!quarantinedPeriod && !isCanonicalWeeklyReviewPeriod(value.weekStart, value.weekEnd)) ||
    (quarantinedPeriod && value.liveStageId !== null) ||
    !isEnumMember(WEEKLY_REVIEW_STATUSES, value.status) ||
    typeof value.contentHtml !== 'string' ||
    typeof value.commitmentText !== 'string' ||
    typeof value.commitmentCriteria !== 'string' ||
    typeof value.createdAt !== 'string' ||
    typeof value.updatedAt !== 'string'
  ) return false
  for (const field of ['executionScore', 'riskScore', 'emotionScore']) {
    const score = value[field]
    if (score !== null && (
      typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 5
    )) return false
  }
  for (const field of [
    'strengthTags', 'mistakeTags', ...WEEKLY_TRADE_MARK_FIELDS,
  ]) {
    if (!isStringArray(value[field])) return false
  }
  if (
    value.previousCommitmentResult !== null &&
    !isEnumMember(WEEKLY_COMMITMENT_RESULTS, value.previousCommitmentResult)
  ) return false
  if (value.previousCommitment !== undefined && !isWeeklyPreviousCommitment(value.previousCommitment)) return false
  const summary = value.reconciliationSummary
  if (summary !== undefined && (!isRecord(summary) ||
    !['matched', 'pending', 'saved'].every(key => typeof summary[key] === 'number' &&
      Number.isSafeInteger(summary[key]) && Number(summary[key]) >= 0))) return false
  if (value.completedAt !== null && typeof value.completedAt !== 'string') return false
  if (value.metricsSnapshot !== null && !isWeeklyReviewMetrics(value.metricsSnapshot)) return false
  if (value.evidenceSnapshot !== undefined && !isWeeklyReviewEvidenceSnapshot(value.evidenceSnapshot)) return false
  const riskSnapshot = value.riskSnapshot
  return riskSnapshot === undefined || (
    isWeeklyRiskReviewSnapshot(riskSnapshot) &&
    value.completedAt === riskSnapshot.frozenAt
  )
}

function isScheduledStageRollover(value: unknown): boolean {
  return value === null || (
    isRecord(value) &&
    isNonEmptyString(value.id) &&
    isCanonicalIsoInstant(value.requestedAt) &&
    parseCalendarDay(value.effectiveWeekStart)?.getUTCDay() === 1 &&
    Number.isInteger(value.postponedCount) && Number(value.postponedCount) >= 0
  )
}

function isQuickNote(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === 'string' && Boolean(value.id.trim()) &&
    typeof value.title === 'string' &&
    typeof value.contentHtml === 'string' &&
    (value.titleMode === undefined || value.titleMode === 'auto' || value.titleMode === 'manual') &&
    typeof value.pinned === 'boolean' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
}

function isStrategy(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === 'string' && Boolean(value.id.trim()) &&
    typeof value.name === 'string' &&
    typeof value.icon === 'string' &&
    typeof value.color === 'string'
  )
}

function isRiskPolicyDraft(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (value.capitalBase !== null && !isPositiveFiniteNumber(value.capitalBase)) return false
  if (value.riskAmount !== null && !isPositiveFiniteNumber(value.riskAmount)) return false
  return isPositiveFiniteNumber(value.riskPercent) &&
    isPositiveFiniteNumber(value.dailyLossLimitR) &&
    isPositiveFiniteNumber(value.weeklyLossLimitR) &&
    isPositiveFiniteNumber(value.monthlyLossLimitRDefault) &&
    typeof value.disciplineText === 'string'
}

function isStableStagePeriodId(
  id: unknown,
  prefix: string,
  liveStageId: unknown,
  periodKey: string,
): boolean {
  return id === `${prefix}:${periodKey}` ||
    id === `${prefix}:${liveStageId}:${periodKey}` ||
    id === `${prefix}:null:${periodKey}`
}

function isWeeklyRiskPreparation(value: unknown): boolean {
  return isRecord(value) &&
    isCalendarDay(value.weekStart) &&
    isStableStagePeriodId(value.id, 'weekly-risk-preparation', value.liveStageId, value.weekStart) &&
    isRiskPolicyDraft(value.draft) &&
    (value.reviewedAt === null || isTimestamp(value.reviewedAt)) &&
    (value.confirmedPolicyVersionId === null || isNonEmptyString(value.confirmedPolicyVersionId)) &&
    isTimestamp(value.createdAt) &&
    isTimestamp(value.updatedAt)
}

function isRiskPolicyVersion(value: unknown): boolean {
  return isRecord(value) &&
    isNonEmptyString(value.id) &&
    isCalendarDay(value.sourceWeekStart) &&
    isCalendarDay(value.effectiveTradingDay) &&
    (value.historicalBackfill === undefined || (
      isRecord(value.historicalBackfill) &&
      value.historicalBackfill.confirmedHistorical === true &&
      isCalendarDay(value.historicalBackfill.throughTradingDay) &&
      value.historicalBackfill.throughTradingDay >= value.effectiveTradingDay &&
      isNonEmptyString(value.historicalBackfill.sourcePolicyVersionId) &&
      isNonEmptyString(value.historicalBackfill.note)
    )) &&
    hasCanonicalRiskAmount(value) &&
    isPositiveFiniteNumber(value.dailyLossLimitR) &&
    isPositiveFiniteNumber(value.weeklyLossLimitR) &&
    isPositiveFiniteNumber(value.monthlyLossLimitRDefault) &&
    typeof value.disciplineText === 'string' &&
    isTimestamp(value.confirmedAt)
}

function isMonthlyRiskLimit(value: unknown): boolean {
  return isRecord(value) &&
    isCanonicalMonth(value.monthKey) &&
    isStableStagePeriodId(value.id, 'monthly-risk-limit', value.liveStageId, value.monthKey) &&
    isPositiveFiniteNumber(value.limitR) &&
    isNonEmptyString(value.sourcePolicyVersionId) &&
    isTimestamp(value.lockedAt)
}

function isRiskUnknownReasons(value: unknown): boolean {
  return Array.isArray(value) && value.every(
    (reason) => typeof reason === 'string' && RISK_UNKNOWN_REASONS.has(reason),
  )
}

function isRiskPeriodOutcomeSnapshot(value: unknown): boolean {
  if (!isRecord(value)) return false
  for (const field of ['netBudgetR', 'limitR', 'consumedR', 'remainingR', 'progress']) {
    if (typeof value[field] !== 'number' || !Number.isFinite(value[field])) return false
  }
  return Number(value.limitR) >= 0 &&
    Number(value.consumedR) >= 0 &&
    Number(value.remainingR) >= 0 &&
    Number(value.progress) >= 0 &&
    Number(value.progress) <= 1 &&
    isEnumMember(RISK_COVERAGES, value.coverage) &&
    typeof value.triggered === 'boolean' &&
    Number.isInteger(value.includedTradeCount) && Number(value.includedTradeCount) >= 0 &&
    Number.isInteger(value.excludedTradeCount) && Number(value.excludedTradeCount) >= 0 &&
    isRiskUnknownReasons(value.unknownReasons)
}

function isRiskOverrideEvent(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.tradeIdentityAtDecision) || !isRecord(value.outcomesAtDecision)) {
    return false
  }
  const identity = value.tradeIdentityAtDecision
  const outcomes = value.outcomesAtDecision
  const exposure = value.openingExposureAtDecision
  if (exposure !== undefined && (!isRecord(exposure) ||
    !isPositiveFiniteNumber(exposure.plannedUsd) || !isPositiveFiniteNumber(exposure.nextUsd) ||
    !isNullableFiniteNumber(exposure.openUsd) || exposure.openUsd === null || Number(exposure.openUsd) < 0 ||
    !Number.isSafeInteger(exposure.unknownCount) || Number(exposure.unknownCount) < 0 ||
    !Array.isArray(exposure.projectedPeriods) ||
    !exposure.projectedPeriods.every(scope => scope === 'day' || scope === 'week' || scope === 'month'))) return false
  return isNonEmptyString(value.id) &&
    isNonEmptyString(value.tradeId) &&
    isNonEmptyString(identity.ref) &&
    isNonEmptyString(identity.symbol) &&
    identity.tradeKind === 'live' &&
    (value.linkState === 'resolved' || value.linkState === 'unresolved') &&
    (value.decisionType === 'triggered' || value.decisionType === 'unknown') &&
    isCalendarDay(value.tradingDayKeyAtDecision) &&
    (value.policyVersionId === null || isNonEmptyString(value.policyVersionId)) &&
    isTimestamp(value.createdAt) &&
    typeof value.reason === 'string' &&
    isNonEmptyString(value.fingerprint) &&
    isRiskPeriodOutcomeSnapshot(outcomes.day) &&
    isRiskPeriodOutcomeSnapshot(outcomes.week) &&
    isRiskPeriodOutcomeSnapshot(outcomes.month) &&
    isRiskUnknownReasons(value.unknownReasons)
}

function isWeeklyRiskReviewSnapshot(value: unknown): value is Record<string, unknown> & { frozenAt: string } {
  if (
    !isRecord(value) ||
    !Array.isArray(value.policyVersions) ||
    !Array.isArray(value.dailyOutcomes) ||
    !Array.isArray(value.overrideEvents)
  ) return false
  if (
    !value.policyVersions.every(isRiskPolicyVersion) ||
    hasDuplicateStringId(value.policyVersions) ||
    !value.overrideEvents.every(isRiskOverrideEvent) ||
    hasDuplicateStringId(value.overrideEvents)
  ) return false
  const dates = new Set<string>()
  for (const outcome of value.dailyOutcomes) {
    if (!isRecord(outcome) || !isCalendarDay(outcome.date) || !isRiskPeriodOutcomeSnapshot(outcome)) return false
    if (dates.has(outcome.date)) return false
    dates.add(outcome.date)
  }
  return isRiskPeriodOutcomeSnapshot(value.weeklyOutcome) &&
    isRiskPeriodOutcomeSnapshot(value.monthlyOutcomeAtCompletion) &&
    isTimestamp(value.frozenAt)
}

function assertValidRiskEntities(value: Record<string, unknown>, label: string): void {
  const contracts = [
    ['weeklyRiskPreparations', isWeeklyRiskPreparation],
    ['riskPolicyVersions', isRiskPolicyVersion],
    ['monthlyRiskLimits', isMonthlyRiskLimit],
    ['riskOverrideEvents', isRiskOverrideEvent],
  ] as const
  for (const [field, validate] of contracts) {
    const entities = value[field]
    if (!Array.isArray(entities)) throw new Error(`${label}.${field} must be an array`)
    if (!entities.every(validate)) throw new Error(`${label} contains an invalid ${field} entity`)
    if (hasDuplicateStringId(entities)) throw new Error(`${label} contains duplicate ${field} ids`)
  }
  const preparationWeeks = new Set<string>()
  for (const item of value.weeklyRiskPreparations as Array<{ liveStageId: string; weekStart: string }>) {
    const key = `${item.liveStageId}\u0000${item.weekStart}`
    if (preparationWeeks.has(key)) throw new Error(`${label} contains duplicate risk preparation weeks`)
    preparationWeeks.add(key)
  }
  const limitMonths = new Set<string>()
  for (const item of value.monthlyRiskLimits as Array<{ liveStageId: string; monthKey: string }>) {
    const key = `${item.liveStageId}\u0000${item.monthKey}`
    if (limitMonths.has(key)) throw new Error(`${label} contains duplicate monthly risk limit months`)
    limitMonths.add(key)
  }
}

function assertKnownOrPendingStageId(
  value: unknown,
  ids: ReadonlySet<string>,
  message: string,
): void {
  if (value !== null && (typeof value !== 'string' || !ids.has(value))) throw new Error(message)
}

function assertRequiredKnownStageId(
  value: unknown,
  ids: ReadonlySet<string>,
  message: string,
): void {
  if (typeof value !== 'string' || !ids.has(value)) throw new Error(message)
}

function assertReferenceBelongsToStage(
  entity: unknown,
  targetStageId: string,
  message: string,
): void {
  if (!isRecord(entity) || entity.liveStageId !== targetStageId) throw new Error(message)
}

function assertStageOwnership(snapshot: PersistedSnapshot, label: string): void {
  const stagesById = new Map(snapshot.liveStages.map((stage) => [stage.id, stage]))
  const ids = new Set(stagesById.keys())
  const nonPaperTradesById = new Map<string, PersistedSnapshot['trades'][number]>()
  const policiesById = new Map(snapshot.riskPolicyVersions.map((policy) => [policy.id, policy]))
  for (const trade of snapshot.trades) {
    if (trade.tradeKind === 'paper' || trade.tradeKind === 'backtest') {
      if (Object.prototype.hasOwnProperty.call(trade, 'liveStageId')) {
        throw new Error(`${label}.trades paper records must not contain liveStageId`)
      }
      continue
    }
    nonPaperTradesById.set(trade.id, trade)
    if (trade.tradeKind !== 'live' && trade.tradeKind !== 'case') continue
    if (trade.liveStageId !== null && !ids.has(trade.liveStageId ?? '')) {
      throw new Error(`${label}.trades contains an unknown liveStageId`)
    }
  }
  for (const review of snapshot.weeklyReviews ?? []) {
    assertKnownOrPendingStageId(
      review.liveStageId,
      ids,
      `${label}.weeklyReviews contains an unknown liveStageId`,
    )
    if (review.liveStageId !== null) {
      const stage = stagesById.get(review.liveStageId ?? '')
      if (
        !stage ||
        review.legacyPeriodQuarantine === true ||
        (
          review.legacyStageBoundaryOverlap !== true &&
          !stageContainsWeeklyReviewPeriod(stage, review.weekStart, review.weekEnd)
        )
      ) {
        throw new Error(`${label}.weeklyReviews contains a period outside its live stage`)
      }
    }
    for (const policy of review.riskSnapshot?.policyVersions ?? []) {
      assertKnownOrPendingStageId(policy.liveStageId, ids, `${label}.weeklyReviews contains an unknown risk liveStageId`)
      if (policy.liveStageId !== review.liveStageId) {
        throw new Error(`${label}.weeklyReviews contains cross-stage frozen policy evidence`)
      }
    }
    for (const event of review.riskSnapshot?.overrideEvents ?? []) {
      assertKnownOrPendingStageId(event.liveStageId, ids, `${label}.weeklyReviews contains an unknown risk liveStageId`)
      if (event.liveStageId !== review.liveStageId) {
        throw new Error(`${label}.weeklyReviews contains cross-stage frozen override evidence`)
      }
    }
    if (typeof review.liveStageId === 'string') {
      const embeddedPolicies = review.riskSnapshot?.policyVersions ?? []
      for (const event of review.riskSnapshot?.overrideEvents ?? []) {
        const sourceTrade = nonPaperTradesById.get(event.tradeId)
        // override event 自带冻结交易身份；来源被永久删除后仍是完整历史证据。
        if (sourceTrade) {
          assertReferenceBelongsToStage(
            sourceTrade,
            review.liveStageId,
            `${label}.weeklyReviews contains a cross-stage override trade reference`,
          )
        }
        if (event.policyVersionId) {
          assertReferenceBelongsToStage(
            embeddedPolicies.find((policy) => policy.id === event.policyVersionId)
              ?? policiesById.get(event.policyVersionId),
            review.liveStageId,
            `${label}.weeklyReviews contains a cross-stage override policy reference`,
          )
        }
      }
      for (const [tradeId, evidence] of weeklyReviewTradeReferences(review)) {
        const sourceTrade = nonPaperTradesById.get(tradeId)
        if (sourceTrade) {
          assertReferenceBelongsToStage(
            sourceTrade,
            review.liveStageId,
            `${label}.weeklyReviews contains a cross-stage trade reference`,
          )
        } else if (evidence !== 'frozen') {
          throw new Error(`${label}.weeklyReviews contains a missing trade reference without frozen evidence`)
        }
      }
    }
  }
  for (const field of [
    'weeklyRiskPreparations',
    'riskPolicyVersions',
    'monthlyRiskLimits',
    'riskOverrideEvents',
  ] as const) {
    for (const entity of snapshot[field]) {
      assertKnownOrPendingStageId(
        entity.liveStageId,
        ids,
        `${label}.${field} contains an unknown liveStageId`,
      )
    }
  }
  for (const preparation of snapshot.weeklyRiskPreparations) {
    if (typeof preparation.liveStageId === 'string' && preparation.confirmedPolicyVersionId) {
      assertReferenceBelongsToStage(
        policiesById.get(preparation.confirmedPolicyVersionId),
        preparation.liveStageId,
        `${label}.weeklyRiskPreparations contains a cross-stage policy reference`,
      )
    }
  }
  for (const limit of snapshot.monthlyRiskLimits) {
    if (typeof limit.liveStageId === 'string') {
      assertReferenceBelongsToStage(
        policiesById.get(limit.sourcePolicyVersionId),
        limit.liveStageId,
        `${label}.monthlyRiskLimits contains a cross-stage policy reference`,
      )
    }
  }
  for (const event of snapshot.riskOverrideEvents) {
    if (typeof event.liveStageId !== 'string') continue
    const sourceTrade = nonPaperTradesById.get(event.tradeId)
    // 顶层 override event 的 tradeIdentityAtDecision 是自包含冻结证据；只有来源
    // 仍存在时才需要验证其当前 stage，永久删除不得破坏历史风险图。
    if (sourceTrade) {
      assertReferenceBelongsToStage(
        sourceTrade,
        event.liveStageId,
        `${label}.riskOverrideEvents contains a cross-stage trade reference`,
      )
    }
    if (event.policyVersionId) {
      assertReferenceBelongsToStage(
        policiesById.get(event.policyVersionId),
        event.liveStageId,
        `${label}.riskOverrideEvents contains a cross-stage policy reference`,
      )
    }
  }
}

export function assertValidPersistedSnapshot(
  value: unknown,
  label = 'snapshot',
): asserts value is PersistedSnapshot {
  if (!isRecord(value) || !Array.isArray(value.trades) || !Array.isArray(value.strategies)) {
    throw new Error(`${label} is missing trades or strategies`)
  }
  if (hasLegacyStageFields(value)) {
    throw new Error(`${label} contains retired stage fields`)
  }
  try {
    assertValidLiveStageState(value)
  } catch (error) {
    throw new Error(`${label}.liveStages ${error instanceof Error ? error.message : '无效'}`)
  }
  if (!Object.prototype.hasOwnProperty.call(value, 'scheduledStageRollover') || !isScheduledStageRollover(value.scheduledStageRollover)) {
    throw new Error(`${label}.scheduledStageRollover is invalid`)
  }
  if (!value.trades.every(isValidPersistedTrade)) throw new Error(`${label} contains an invalid trade`)
  if (!value.strategies.every(isStrategy)) throw new Error(`${label} contains an invalid strategy`)
  if (hasDuplicateStringId(value.trades)) throw new Error(`${label} contains duplicate trade ids`)
  const projects = value.backtestProjects === undefined ? [] : value.backtestProjects
  if (!Array.isArray(projects) || !projects.every(isBacktestProject) || hasDuplicateStringId(projects)) throw new Error(`${label} contains invalid backtest projects`)
  const projectsById = new Map(projects.map(project => [project.id, project]))
  for (const trade of value.trades) {
    if (trade.tradeKind === 'backtest' || trade.backtestProjectId !== undefined) {
      const project = projectsById.get(trade.backtestProjectId ?? '')
      if (!project || (trade.tradeKind !== 'backtest' && trade.tradeKind !== 'case')) throw new Error(`${label} contains invalid backtest ownership`)
      if (trade.tradeKind === 'backtest' && (trade.symbol !== project.symbol || trade.openedAt.slice(0, 10) < project.startedAt)) throw new Error(`${label} contains a different backtest symbol`)
      if (trade.tradeKind === 'case' && trade.liveStageId !== null) throw new Error(`${label} backtest cases must be independent of live stages`)
    }
  }
  assertValidRiskEntities(value, label)
  if (value.weeklyReviews !== undefined) {
    if (!Array.isArray(value.weeklyReviews) || !value.weeklyReviews.every(isWeeklyReview)) {
      throw new Error(`${label} contains an invalid weekly review`)
    }
    if (hasDuplicateStringId(value.weeklyReviews)) {
      throw new Error(`${label} contains duplicate weekly review ids`)
    }
    const stageWeeks = new Set<string>()
    for (const review of value.weeklyReviews) {
      const key = `${review.liveStageId}:${review.weekStart}`
      if (stageWeeks.has(key)) throw new Error(`${label} contains duplicate weekly review stage weeks`)
      stageWeeks.add(key)
    }
  }
  if (value.quickNotes !== undefined) {
    if (!Array.isArray(value.quickNotes) || !value.quickNotes.every(isQuickNote)) {
      throw new Error(`${label} contains an invalid quick note`)
    }
    if (hasDuplicateStringId(value.quickNotes)) {
      throw new Error(`${label} contains duplicate quick note ids`)
    }
  }
  if (hasDuplicateStringId(value.strategies)) throw new Error(`${label} contains duplicate strategy ids`)
  if (!isDisplayPrefs(value.display)) throw new Error(`${label} contains invalid display settings`)
  if (!isReviewTemplates(value.reviewTemplates)) throw new Error(`${label} contains invalid review templates`)
  if (!isReviewPoolPresets(value.reviewPoolPresets)) throw new Error(`${label} contains invalid review pool presets`)
  if (!isReviewPoolLayout(value.reviewPoolLayout)) throw new Error(`${label} contains invalid review pool layout`)
  if (!isShortcutOverrides(value.shortcuts)) throw new Error(`${label} contains invalid shortcuts`)
  if (!isUserProfile(value.profile)) throw new Error(`${label} contains an invalid profile`)
  if (!isSavedTradeViews(value.savedTradeViews)) throw new Error(`${label} contains invalid saved trade views`)
  if (!isSymbolIcons(value.symbolIcons)) throw new Error(`${label} contains invalid symbol icons`)
  if (value.symbolCatalog !== undefined && !isStringArray(value.symbolCatalog)) {
    throw new Error(`${label}.symbolCatalog must be a string array`)
  }
  for (const field of ['starredIds', 'subscribedIds', 'pinnedStrategyIds']) {
    if (!isStringArray(value[field])) {
      throw new Error(`${label}.${field} must be a string array`)
    }
  }
  for (const field of ['tagPresets', 'mistakeTagPresets']) {
    if (value[field] !== undefined && !isStringArray(value[field])) {
      throw new Error(`${label}.${field} must be a string array`)
    }
  }
  assertStageOwnership(value as unknown as PersistedSnapshot, label)
}
