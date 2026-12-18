import { weekEndFor } from '@/data/weeklyReviews'
import type { Trade } from '@/data/trades'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { isCalendarDay } from '@/lib/calendarDay'
import { closedTradingDayKey } from '@/lib/riskBudget'
import { reviewNoteContent } from '@/lib/reviewCompletion'
import { getTradingDayKey } from '@/lib/periods'
import { resolveTradeTruth } from '@/lib/tradeTruth'
import { isExecutedClosed } from '@/lib/tradeStatus'
import { getTradeSessionMeta } from '@/lib/tradeView'
import { stopDistanceUnit } from '@/lib/stopDistance'
import { REVIEW_GAP_KEYS, type ReviewGap, type WeeklyReadinessEvidence } from './contracts'
import { plannedStopDistance, tradePriceEvidence } from './priceEvidence'

interface WeeklyScope {
  stageId: string
  weekStart: string
  currentTradingDayKey: string
  startHour: number
}

function recordedReentryTimes(trade: Trade) {
  const fills = trade.settlement?.executions ?? []
  const opens = fills.filter(fill => fill.kind === 'open')
  const closes = fills.filter(fill => fill.kind === 'close')
  const lastClose = closes.reduce<string | null>((last, fill) =>
    !last || Date.parse(fill.at) > Date.parse(last) ? fill.at : last, null)
  return {
    openedAt: opens[0]?.at ?? trade.openedAt,
    closedAt: lastClose ?? trade.closedAt,
  }
}

interface WeeklyReadinessRow {
  trade: Trade
  gaps: ReviewGap[]
  provisional: boolean
}

export interface WeeklyReadiness extends WeeklyReadinessEvidence {
  rows: WeeklyReadinessRow[]
}

export function auditRecordReadiness(trade: Trade, execution: Trade | null = trade): ReviewGap[] {
  const gaps: ReviewGap[] = []
  const note = reviewNoteContent(trade.note)
  if (!note.hasText) gaps.push(note.imageCount ? 'screenshotOnly' : 'emptyNote')
  if (!getTradeSessionMeta(trade)) gaps.push('missingSession')
  if (execution && isExecutedClosed(execution.status)) {
    const prices = tradePriceEvidence(execution)
    if (prices.stopNeedsReview) {
      gaps.push('invalidPlannedStop')
    } else if (prices.initialStop === null && prices.recordedStop === null) {
      if (prices.registeredChartTicks == null && prices.registeredStopPips == null && prices.quoteStopPoints?.registered == null) gaps.push('missingStop')
    } else if (prices.recordedEntry !== null && plannedStopDistance(prices, execution.side) === null) {
      gaps.push('invalidPlannedStop')
    } else if (prices.registeredChartTicks == null && prices.registeredStopPips == null && prices.quoteStopPoints?.registered == null &&
      stopDistanceUnit(execution.settlement?.symbol ?? execution.symbol) !== null) {
      gaps.push('missingStopPips')
    }
    const { openedAt, closedAt } = recordedReentryTimes(execution)
    if (!isCanonicalIsoInstant(openedAt)) gaps.push('missingOpenTime')
    if (!isCanonicalIsoInstant(closedAt)) gaps.push('missingCloseTime')
    const result = resolveTradeTruth(execution)
    if (!result.isResultComplete || result.hasConflict) gaps.push('pendingResult')
  }
  return gaps
}

export function auditWeeklyReadiness(
  trades: Trade[], selected: Trade[], missed: Trade[], scope: WeeklyScope,
  priorityIds: ReadonlySet<string>,
): WeeklyReadiness {
  const included = new Map([...selected, ...missed].map(trade => [trade.id, { trade, provisional: false }]))
  const end = weekEndFor(scope.weekStart)
  const inScope = (day: string | null) => day !== null && day >= scope.weekStart && day <= end && day <= scope.currentTradingDayKey
  for (const trade of trades) {
    if (included.has(trade.id) || trade.tradeKind !== 'live' || trade.liveStageId !== scope.stageId ||
      trade.deletedAt || !isExecutedClosed(trade.status)) continue
    const { openedAt, closedAt } = recordedReentryTimes(trade)
    const settlementDay = isCanonicalIsoInstant(closedAt) ? getTradingDayKey(new Date(closedAt), scope.startHour) : null
    const closingDay = closedTradingDayKey(trade, scope.startHour) ?? settlementDay
    const openingDay = isCanonicalIsoInstant(openedAt) ? getTradingDayKey(new Date(openedAt), scope.startHour)
      : isCalendarDay(openedAt) ? openedAt : null
    if (inScope(closingDay) || (!closingDay && inScope(openingDay))) {
      included.set(trade.id, { trade, provisional: !closingDay })
    }
  }
  const counts = Object.fromEntries(REVIEW_GAP_KEYS.map(key => [key, 0])) as Record<ReviewGap, number>
  const rows: WeeklyReadinessRow[] = []
  let provisional = 0
  for (const item of included.values()) {
    const { trade } = item
    // 未确认平仓周的记录先补时间，确认归属后再进入止损距离补录队列。
    const gaps = auditRecordReadiness(trade).filter(gap => !item.provisional || gap !== 'missingStopPips')
    if (item.provisional) provisional++
    if (gaps.length) {
      rows.push({ ...item, gaps })
      for (const gap of gaps) counts[gap]++
    }
  }
  rows.sort((a, b) => Number(priorityIds.has(b.trade.id)) - Number(priorityIds.has(a.trade.id)) ||
    b.gaps.length - a.gaps.length || a.trade.ref.localeCompare(b.trade.ref, 'en', { numeric: true }))
  return { checked: included.size, affected: rows.length, provisional, counts, rows }
}
