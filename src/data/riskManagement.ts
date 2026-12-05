import type { TradeKind } from '@/data/trades'

export type RiskPeriodScope = 'day' | 'week' | 'month'

export type RiskCoverage = 'complete' | 'partial' | 'unknown'

export type RiskUnknownReason =
  | 'missing-loss-pnl'
  | 'result-conflict'
  | 'missing-policy'
  | 'missing-close-date'
  | 'invalid-close-date'
  | 'future-loss-close-date'
  | 'invalid-live-cycle-start'

export type RiskPartialReason =
  | 'partial-missing-pnl'
  | 'partial-missing-close-date'
  | 'partial-invalid-close-date'
  | 'partial-future-close-date'
  | 'partial-missing-policy'

export type RiskDataIssueReason = RiskUnknownReason | RiskPartialReason

export type RiskDataIssueSeverity = 'blocking' | 'partial' | 'global'

export interface RiskDataIssue {
  tradeId: string | null
  tradeRef: string | null
  tradingDayKey: string | null
  severity: RiskDataIssueSeverity
  reasons: RiskDataIssueReason[]
}

export interface RiskPolicyDraft {
  capitalBase: number | null
  riskPercent: number
  riskAmount: number | null
  dailyLossLimitR: number
  weeklyLossLimitR: number
  monthlyLossLimitRDefault: number
  disciplineText: string
}

export interface RiskPeriodOutcomeSnapshot {
  netBudgetR: number
  limitR: number
  consumedR: number
  remainingR: number
  progress: number
  coverage: RiskCoverage
  triggered: boolean
  includedTradeCount: number
  excludedTradeCount: number
  unknownReasons: RiskUnknownReason[]
}

export function cloneRiskOutcome(outcome: RiskPeriodOutcomeSnapshot): RiskPeriodOutcomeSnapshot {
  return { ...outcome, unknownReasons: [...outcome.unknownReasons] }
}

export interface WeeklyRiskPreparation {
  id: string
  /** v12 stage ownership; undefined is accepted only while decoding v1-v11. */
  liveStageId?: string | null
  weekStart: string
  draft: RiskPolicyDraft
  reviewedAt: string | null
  confirmedPolicyVersionId: string | null
  createdAt: string
  updatedAt: string
}

export interface HistoricalRiskBackfill {
  /** 用户确认这些规则在当时实际适用；confirmedAt 保留真实补录时间。 */
  confirmedHistorical: true
  throughTradingDay: string
  sourcePolicyVersionId: string
  note: string
}

export interface RiskPolicyVersion {
  id: string
  /** v12 stage ownership; undefined is accepted only while decoding v1-v11. */
  liveStageId?: string | null
  sourceWeekStart: string
  effectiveTradingDay: string
  historicalBackfill?: HistoricalRiskBackfill
  capitalBase: number
  riskPercent: number
  riskAmount: number
  dailyLossLimitR: number
  weeklyLossLimitR: number
  monthlyLossLimitRDefault: number
  disciplineText: string
  confirmedAt: string
}

export interface MonthlyRiskLimit {
  id: string
  /** v12 stage ownership; undefined is accepted only while decoding v1-v11. */
  liveStageId?: string | null
  monthKey: string
  limitR: number
  sourcePolicyVersionId: string
  lockedAt: string
}

export type RiskDecisionType = 'triggered' | 'unknown'

export interface OpeningRiskExposure {
  plannedUsd: number
  nextUsd: number
  openUsd: number
  unknownCount: number
  projectedPeriods: RiskPeriodScope[]
}

export const RISK_OVERRIDE_REASON_LIMIT = 500

export function riskOverrideReasonLength(reason: string): number {
  return Array.from(reason.trim()).length
}

export function normalizeRiskOverrideReason(reason: string): string {
  if (riskOverrideReasonLength(reason) > RISK_OVERRIDE_REASON_LIMIT) {
    throw new Error(`继续开仓原因最多 ${RISK_OVERRIDE_REASON_LIMIT} 字。`)
  }
  return reason.trim()
}

export interface RiskOverrideEvent {
  id: string
  /** v12 stage ownership; undefined is accepted only while decoding v1-v11. */
  liveStageId?: string | null
  tradeId: string
  tradeIdentityAtDecision: {
    ref: string
    symbol: string
    tradeKind: Extract<TradeKind, 'live'>
  }
  linkState: 'resolved' | 'unresolved'
  decisionType: RiskDecisionType
  tradingDayKeyAtDecision: string
  policyVersionId: string | null
  createdAt: string
  reason: string
  fingerprint: string
  outcomesAtDecision: Record<RiskPeriodScope, RiskPeriodOutcomeSnapshot>
  openingExposureAtDecision?: OpeningRiskExposure
  unknownReasons: RiskUnknownReason[]
}

export interface WeeklyRiskReviewSnapshot {
  policyVersions: RiskPolicyVersion[]
  dailyOutcomes: Array<RiskPeriodOutcomeSnapshot & { date: string }>
  weeklyOutcome: RiskPeriodOutcomeSnapshot
  monthlyOutcomeAtCompletion: RiskPeriodOutcomeSnapshot
  overrideEvents: RiskOverrideEvent[]
  frozenAt: string
}
