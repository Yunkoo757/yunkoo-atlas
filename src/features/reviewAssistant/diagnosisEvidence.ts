import { buildWeeklyReviewMetrics, buildWeeklyReviewTradeSelection, missedTradesInWeek, weekStartFor } from '@/data/weeklyReviews'
import type { Trade } from '@/data/trades'
import type { LegacyCashCurrencyAssumption } from '@/storage/types'
import { resolveTradeCashCurrencyFact } from '@/lib/cashCurrency'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { getTradingDayKey } from '@/lib/periods'
import { resolveTradeTruth } from '@/lib/tradeTruth'
import { diagnoseLossReentry, makeReentryDraftEvidence, recordedReentryTimes, type ReentryDiagnosis, type ReviewDiagnosisScope } from './reentryDiagnosis'
import type { SingleTradeEvidence, WeeklyTradesEvidence } from './contracts'

export function buildWeeklyDiagnosis(trades: Trade[], scope: ReviewDiagnosisScope, reentry: ReentryDiagnosis,
  legacyCurrency: LegacyCashCurrencyAssumption | null = null) {
  const live = trades.filter(trade => trade.tradeKind === 'live' && trade.liveStageId === scope.stageId && !trade.deletedAt)
  const selection = buildWeeklyReviewTradeSelection(live, scope.weekStart, scope.startHour, scope.currentTradingDayKey, legacyCurrency)
  const missed = missedTradesInWeek(live, scope.weekStart, scope.startHour, null, scope.currentTradingDayKey)
  const metrics = buildWeeklyReviewMetrics(selection.trades, missed, selection.pnlIds, selection)
  const verifiedR = new Set(selection.rIds)
  const largestLoss = selection.trades.reduce<Trade | null>((largest, trade) => {
    if (!verifiedR.has(trade.id) || trade.rMultiple === null || trade.rMultiple >= 0) return largest
    return largest === null || trade.rMultiple < largest.rMultiple! ? trade : largest
  }, null)
  const evidence: WeeklyTradesEvidence = {
    type: 'weekly-trades', weekStart: scope.weekStart, closed: selection.trades.length, missed: missed.length,
    usdNet: metrics.pnlCount ? metrics.totalPnl : null, usdCount: metrics.pnlCount,
    averageR: metrics.averageR, rCount: metrics.rCount, winRate: metrics.winRate,
    unresolved: metrics.conflictCount + metrics.pendingResultCount, largestLossR: largestLoss?.rMultiple ?? null,
    reentry: makeReentryDraftEvidence(scope, { ...reentry, closed: selection.trades.length }),
  }
  return { selection, missed, evidence }
}

export function buildSingleDiagnosis(trade: Trade, trades: Trade[], currentTradingDayKey: string, startHour: number) {
  const source = trade.tradeKind === 'case'
    ? trades.find(item => item.id === trade.sourceTradeId && item.tradeKind !== 'case' && !item.deletedAt)
    : undefined
  const execution = source ?? trade
  const executionTimes = recordedReentryTimes(execution)
  const truth = resolveTradeTruth(execution)
  const hasExecutionRecord = trade.tradeKind !== 'case' || source !== undefined
  const canUseResult = hasExecutionRecord && truth.isResultComplete && !truth.hasConflict
  const opened = truth.executionState === 'open' || truth.executionState === 'closed'
  const hasConfirmedRisk = isCanonicalIsoInstant(execution.openingRisk?.confirmedAt)
  let reentry: SingleTradeEvidence['reentry'] = null
  let stopLineAt: string | null = null
  if (execution.tradeKind === 'live' && execution.liveStageId && opened && isCanonicalIsoInstant(executionTimes.openedAt)) {
    const weekStart = weekStartFor(getTradingDayKey(new Date(executionTimes.openedAt), startHour))
    const report = diagnoseLossReentry(trades, { stageId: execution.liveStageId, weekStart, currentTradingDayKey, startHour })
    const episode = report.episodes.find(item => item.tradeIds.includes(execution.id) &&
      (item.afterStop.includes(execution.id) || item.fast.some(hit => hit.tradeId === execution.id)))
    if (episode) {
      const fast = episode.fast.find(hit => hit.tradeId === execution.id)
      reentry = { gapSeconds: fast?.seconds ?? null, afterStop: episode.afterStop.includes(execution.id) }
      if (reentry.afterStop) stopLineAt = episode.trigger?.at ?? null
    }
  }
  const evidence: SingleTradeEvidence = {
    type: trade.tradeKind === 'case' ? 'single-case' : 'single-trade',
    kind: trade.tradeKind, side: execution.side, status: execution.status,
    opened: opened && hasExecutionRecord, closed: hasExecutionRecord && truth.executionState === 'closed',
    settlement: hasExecutionRecord && Boolean(execution.settlement),
    confirmedRiskUsd: hasExecutionRecord && hasConfirmedRisk ? execution.openingRisk?.amountUsd ?? null : null,
    netUsd: canUseResult && resolveTradeCashCurrencyFact(execution, null).isUsdEligible ? execution.pnl : null,
    resultR: canUseResult ? execution.rMultiple : null,
    reentry,
  }
  return { source, execution, evidence, stopLineAt }
}
