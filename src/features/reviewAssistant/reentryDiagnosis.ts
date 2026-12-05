import { buildWeeklyReviewTradeSelection, missedTradesInWeek, weekEndFor } from '@/data/weeklyReviews'
import type { Trade } from '@/data/trades'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { getTradingDayKey } from '@/lib/periods'
import { isExecutedClosed } from '@/lib/tradeStatus'
import { resolveTradeTruth } from '@/lib/tradeTruth'
import {
  CONSECUTIVE_LOSS_LIMIT, REENTRY_WINDOW_MINUTES,
  type ReentryDraftEvidence,
} from './contracts'

export interface ReviewDiagnosisScope {
  stageId: string
  weekStart: string
  currentTradingDayKey: string
  startHour: number
}

interface ExecutionEvent {
  trade: Trade
  symbol: string
  at: string
  time: number
  day: string
  kind: 'open' | 'close'
  result: 'loss' | 'non-loss' | 'unknown'
}

interface FastReentry {
  previousId: string
  tradeId: string
  seconds: number
}

export interface ReentryEpisode {
  key: string
  day: string
  symbol: string
  trigger: { tradeIds: string[]; at: string } | null
  fast: FastReentry[]
  afterStop: string[]
  tradeIds: string[]
}

export interface ReentryDiagnosis {
  closed: number
  missed: number
  usdNet: number | null
  incomplete: number
  episodes: ReentryEpisode[]
  fast: number
  afterStop: number
}

function createEvent(trade: Trade, kind: ExecutionEvent['kind'], at: string, startHour: number): ExecutionEvent {
  const date = new Date(at)
  const result = resolveTradeTruth(trade)
  const cash = trade.pnl
  const trustedCash = result.isResultComplete && !result.hasConflict && typeof cash === 'number' && Number.isFinite(cash) &&
    (!trade.settlement || trade.settlement.net === cash)
  return {
    trade, kind, at, time: date.getTime(), day: getTradingDayKey(date, startHour), symbol: trade.symbol.trim().toUpperCase(),
    result: trustedCash ? cash < 0 ? 'loss' : 'non-loss' : 'unknown',
  }
}

interface DaySequence {
  episode: ReentryEpisode
  lastClose?: ExecutionEvent
  consecutiveLosses: string[]
  stopActive: boolean
}

export function recordedReentryTimes(trade: Trade) {
  const fills = trade.settlement?.executions ?? []
  const opens = fills.filter(fill => fill.kind === 'open')
  const closes = fills.filter(fill => fill.kind === 'close')
  const lastClose = closes.reduce<string | null>((last, fill) =>
    !last || Date.parse(fill.at) > Date.parse(last) ? fill.at : last, null)
  return {
    openedAt: opens[0]?.at ?? trade.openedAt,
    closedAt: lastClose ?? trade.closedAt,
    ambiguousOpen: opens.length > 1,
  }
}

function trackSequence(sequence: DaySequence, event: ExecutionEvent): void {
  const { episode } = sequence
  if (event.kind === 'close') {
    sequence.lastClose = event
    if (event.result === 'loss') sequence.consecutiveLosses.push(event.trade.id)
    else sequence.consecutiveLosses = []
    if (sequence.consecutiveLosses.length === CONSECUTIVE_LOSS_LIMIT && !sequence.stopActive) {
      sequence.stopActive = true
      episode.trigger = { tradeIds: [...sequence.consecutiveLosses], at: event.at }
    }
    return
  }

  if (sequence.stopActive) episode.afterStop.push(event.trade.id)
  const previous = sequence.lastClose
  if (!previous || previous.trade.id === event.trade.id || previous.result !== 'loss' || previous.trade.side !== event.trade.side) return
  const elapsed = event.time - previous.time
  if (elapsed > 0 && elapsed <= REENTRY_WINDOW_MINUTES * 60_000) {
    episode.fast.push({ previousId: previous.trade.id, tradeId: event.trade.id, seconds: Math.floor(elapsed / 1000) })
  }
}

/** Event order is based on actual execution times. A partial exit remains part of its original trade. */
export function diagnoseLossReentry(trades: readonly Trade[], scope: ReviewDiagnosisScope): ReentryDiagnosis {
  const { stageId, weekStart, currentTradingDayKey, startHour } = scope
  const end = weekEndFor(weekStart)
  const belongs = (day: string) => day >= weekStart && day <= end && day <= currentTradingDayKey
  const live = trades.filter(t => t.tradeKind === 'live' && t.liveStageId === stageId && !t.deletedAt)
  const selection = buildWeeklyReviewTradeSelection(live, weekStart, startHour, currentTradingDayKey)
  const missed = missedTradesInWeek(live, weekStart, startHour, null, currentTradingDayKey)
  const countedPnl = new Set(selection.pnlIds)
  const evidenceIds = new Set(selection.trades.map(t => t.id))
  const uncertainGroups = new Set<string>()
  const incompleteTrades = new Set<string>()
  const events = live.flatMap(trade => {
    const isClosed = isExecutedClosed(trade.status)
    if (!isClosed && trade.status !== 'open') return []
    const { openedAt, closedAt, ambiguousOpen } = recordedReentryTimes(trade)
    const hasOpenTime = isCanonicalIsoInstant(openedAt)
    const hasCloseTime = isCanonicalIsoInstant(closedAt)
    const open = hasOpenTime ? createEvent(trade, 'open', openedAt, startHour) : null
    const close = isClosed && hasCloseTime ? createEvent(trade, 'close', closedAt, startHour) : null
    const openingDay = open?.day ?? openedAt.slice(0, 10)
    const closingDay = close?.day ?? trade.closedTradingDayKey ?? closedAt?.slice(0, 10)
    const badOrder = Boolean(open && close && close.time < open.time)
    if (!hasOpenTime || (isClosed && !hasCloseTime) || badOrder || ambiguousOpen) {
      const relevantDays = [openingDay, closingDay].filter((day): day is string => Boolean(day) && belongs(day!))
      if (relevantDays.length || evidenceIds.has(trade.id)) incompleteTrades.add(trade.id)
      for (const day of relevantDays) uncertainGroups.add(day + ':' + trade.symbol.trim().toUpperCase())
      return []
    }
    if (close && belongs(close.day) && close.result === 'unknown') incompleteTrades.add(trade.id)
    return [open, close].filter((event): event is ExecutionEvent => Boolean(event && belongs(event.day)))
  })
  events.sort((a, b) => a.time - b.time || Number(a.kind === 'close') - Number(b.kind === 'close'))
  const closeTimes = new Set(events.filter(event => event.kind === 'close').map(event => `${event.symbol}:${event.time}`))
  const days = new Map<string, DaySequence>()
  for (const event of events) {
    const key = event.day + ':' + event.symbol
    if (uncertainGroups.has(key)) continue
    let day = days.get(key)
    if (!day) {
      day = {
        episode: { key, day: event.day, symbol: event.symbol, fast: [], afterStop: [], trigger: null, tradeIds: [] },
        consecutiveLosses: [], stopActive: false,
      }
      days.set(key, day)
    }
    if (!day.episode.tradeIds.includes(event.trade.id)) day.episode.tradeIds.push(event.trade.id)
    // A shared timestamp does not establish which execution happened first.
    if (event.kind === 'open' && closeTimes.has(`${event.symbol}:${event.time}`)) {
      incompleteTrades.add(event.trade.id)
      continue
    }
    trackSequence(day, event)
  }
  const episodes = [...days.values()].map(day => day.episode)
    .filter(episode => episode.fast.length || episode.afterStop.length)
    .sort((a, b) => b.afterStop.length - a.afterStop.length || b.fast.length - a.fast.length || a.key.localeCompare(b.key))

  return {
    closed: selection.trades.length,
    missed: missed.length,
    usdNet: countedPnl.size ? selection.trades.reduce((total, trade) => total + (countedPnl.has(trade.id) ? trade.pnl! : 0), 0) : null,
    incomplete: incompleteTrades.size,
    episodes,
    fast: episodes.reduce((total, episode) => total + episode.fast.length, 0),
    afterStop: episodes.reduce((total, episode) => total + episode.afterStop.length, 0),
  }
}

export function makeReentryDraftEvidence(scope: ReviewDiagnosisScope, report: ReentryDiagnosis): ReentryDraftEvidence {
  return {
    type: 'loss-reentry', weekStart: scope.weekStart, tradingDayStartHour: scope.startHour,
    closed: report.closed, fast: report.fast, afterStop: report.afterStop,
    episodes: report.episodes.slice(0, 12).map(episode => ({
      day: episode.day, symbol: episode.symbol,
      triggerTime: episode.trigger ? new Date(episode.trigger.at).toLocaleTimeString('en-GB', { hour12: false }) : null,
      fastIntervalsSeconds: episode.fast.slice(0, 12).map(item => item.seconds),
      openingsAfterStop: episode.afterStop.length,
    })),
  }
}

/** Keep the actual trigger and preceding loss even when a report only shows some of the openings. */
export function selectReentryOpenings(report: ReentryDiagnosis, selected: ReadonlySet<string>): ReentryDiagnosis {
  const episodes = report.episodes.map(episode => ({ ...episode,
    afterStop: episode.afterStop.filter(id => selected.has(id)), fast: episode.fast.filter(hit => selected.has(hit.tradeId)),
  })).filter(episode => episode.afterStop.length || episode.fast.length)
  return { ...report, episodes, afterStop: episodes.reduce((count, episode) => count + episode.afterStop.length, 0),
    fast: episodes.reduce((count, episode) => count + episode.fast.length, 0) }
}
