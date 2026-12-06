import type { Trade } from '@/data/trades'
import type { LegacyCashCurrencyAssumption } from '@/storage/types'
import { getTradingDayKey, parseLocalDate, tradeInPeriod } from '@/lib/periods'
import { buildWeeklyReviewMetrics, weekEndFor } from '@/data/weeklyReviews'
import { buildPerformanceSelection } from '@/lib/performanceSelection'
import { closedTradingDayKey } from '@/lib/riskBudget'
import { isExecutedClosed, isMissed } from '@/lib/tradeStatus'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { resolveTradeCashCurrencyFact } from '@/lib/cashCurrency'
import { resolveTradeTruth } from '@/lib/tradeTruth'
import { getTradeSessionMeta } from '@/lib/tradeView'
import { buildSingleDiagnosis, buildWeeklyDiagnosis } from './diagnosisEvidence'
import { diagnoseLossReentry, recordedReentryTimes, selectReentryOpenings } from './reentryDiagnosis'
import type { ReviewAssistantTarget } from './reviewTarget'
import { REVIEW_CONTEXT_LIMIT, REVIEW_GAP_KEYS, type ReviewDiagnosisEvidence, type ReviewEvidenceItem, type ReviewGap, type WorkbenchEvidence } from './contracts'
import { tradePriceEvidence } from './priceEvidence'
import { tradePositionEvidence } from './positionEvidence'
import { auditRecordReadiness, auditWeeklyReadiness, type WeeklyReadiness } from './weeklyReadiness'
import { summarizeWeeklyAverage, type WeeklyAverage } from './weeklyAverage'
import type { AssistantQuestionFocus } from './assistantQuestion'
import { buildPerformanceReport, type PerformanceReport } from './tradePerformance'
import { matchesAssistantFacets } from './assistantFacets'
import { journalFacts } from './journalFacts'
import { hasRequestedStop, type StopRegistrationField } from './stopRegistration'

export type AssistantScope =
  | { kind: 'week'; mode: 'weekly-trades' | 'loss-reentry'; target: ReviewAssistantTarget; symbol: string }
  | { kind: 'record'; tradeId: string; librarySession: number }
  | { kind: 'workbench'; mode: 'journal' | 'cases'; librarySession: number; key: string; label: string; visibleIds: readonly string[] | null; selectedSubset?: true }

export function assistantScopeKey(scope: AssistantScope): string {
  if (scope.kind === 'workbench') return `workbench:${scope.key}`
  return scope.kind === 'record' ? `record:${scope.tradeId}`
    : `week:${scope.target.stageId}:${scope.target.weekStart}:${scope.symbol}:${scope.mode}`
}

export interface AssistantContext {
  summary: ReviewDiagnosisEvidence
  records: ReviewEvidenceItem[]
  tradesByAlias: Readonly<Record<string, Trade>>
  eligibleCount: number
  auditedTrades?: Trade[]
  weeklyReadiness?: WeeklyReadiness
  weeklyAverage?: WeeklyAverage
  performance?: PerformanceReport
  stopRegistration?: {
    checked: number
    missed: number
    missing: { displayRef: string; brokerStop: boolean }[]
    conflicts?: string[]
  }
}

function auditStopRegistration(rows: readonly Trade[], field: StopRegistrationField, sourceFor: (trade: Trade) => Trade | undefined) {
  const missing: NonNullable<AssistantContext['stopRegistration']>['missing'] = []
  const conflicts: string[] = []
  let checked = 0
  for (const trade of rows) {
    const execution = sourceFor(trade)
    if (!execution || !isExecutedClosed(execution.status)) continue
    checked++
    const prices = tradePriceEvidence(execution)
    if (prices.stopNeedsReview) conflicts.push(trade.ref)
    else if (!hasRequestedStop(prices, field)) missing.push({ displayRef: trade.ref, brokerStop: prices.brokerStopExit !== null })
  }
  return { checked, missing, conflicts }
}

function localTime(iso: string | null | undefined) {
  if (!isCanonicalIsoInstant(iso)) return null
  const date = new Date(iso)
  return getTradingDayKey(date, 0) + ' ' + date.toTimeString().slice(0, 8)
}

function finiteNumber(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function buildRecords(trades: Trade[], eligibleCount: number, summary: ReviewDiagnosisEvidence, flags: {
  gaps: ReadonlyMap<string, number>; stopLines: ReadonlyMap<string, string | null>
}, strategyNames: ReadonlyMap<string, string>, sourceFor?: (trade: Trade) => Trade | undefined): AssistantContext {
  const tradesByAlias: Record<string, Trade> = {}
  const records = trades.slice(0, REVIEW_CONTEXT_LIMIT).map((trade, index): ReviewEvidenceItem => {
    const ref = 'E' + (index + 1)
    tradesByAlias[ref] = trade
    const original = sourceFor?.(trade)
    const execution = original ?? trade
    const { openedAt, closedAt } = recordedReentryTimes(execution)
    const result = resolveTradeTruth(execution)
    const isCaseWithoutSource = trade.tradeKind === 'case' && !original
    const isVerified = result.isResultComplete && !result.hasConflict && !isCaseWithoutSource
    const symbol = trade.symbol.trim().toUpperCase()
    return {
      ref, displayRef: trade.ref, symbol: /^[\p{L}\p{N} ._/:!+\-]{1,32}$/u.test(symbol) ? symbol : '未标记品种',
      side: execution.side, status: execution.status,
      opened: result.executionState !== 'planned' && result.executionState !== 'missed' && !isCaseWithoutSource ? localTime(openedAt) : null,
      closed: result.executionState === 'closed' && !isCaseWithoutSource ? localTime(closedAt) : null,
      netUsd: isVerified && resolveTradeCashCurrencyFact(execution).isUsdEligible ? finiteNumber(execution.pnl) : null,
      r: isVerified ? finiteNumber(execution.rMultiple) : null,
      feeUsd: isVerified && execution.settlement?.currency === 'USD' ? finiteNumber(execution.settlement.commission) : null,
      plannedRiskUsd: isCanonicalIsoInstant(execution.openingRisk?.confirmedAt) && !isCaseWithoutSource
        ? finiteNumber(execution.openingRisk?.amountUsd) : null,
      position: tradePositionEvidence(trade, original),
      strategyName: strategyNames.get(trade.strategyId)?.trim().slice(0, 120) || null,
      session: getTradeSessionMeta(trade)?.label.slice(0, 120) || null,
      journal: journalFacts(trade, original),
      afterStop: flags.stopLines.has(execution.id), stopLineAt: localTime(flags.stopLines.get(execution.id)),
      gapSeconds: flags.gaps.get(execution.id) ?? null,
      prices: isCaseWithoutSource ? null : tradePriceEvidence(execution),
    }
  })
  return { summary, records, tradesByAlias, eligibleCount }
}

function buildWorkbenchContext(
  scope: Extract<AssistantScope, { kind: 'workbench' }>, trades: Trade[], today: string, startHour: number,
  legacyCurrency: LegacyCashCurrencyAssumption | null, strategyNames: ReadonlyMap<string, string>, query?: AssistantQuestionFocus,
): AssistantContext | null {
  if (!scope.visibleIds) return null
  const byId = new Map(trades.filter(trade => !trade.deletedAt).map(trade => [trade.id, trade]))
  const sourceFor = (trade: Trade) => {
    const source = trade.tradeKind === 'case' && trade.sourceTradeId ? byId.get(trade.sourceTradeId) : undefined
    return source && source.tradeKind !== 'case' ? source : undefined
  }
  const symbols = query?.symbols ?? []
  const week = query?.workbenchWeek
  const weekEnd = week && weekEndFor(week)
  const dateAnchor = week && { now: parseLocalDate(week), currentTradingDayKey: week, tradingDayStartHour: startHour }
  const requested = new Set(query?.refs)
  const facets = query?.facets ?? { strategyIds: [], sessions: [] }
  const rows = scope.visibleIds.flatMap(id => {
    const trade = byId.get(id)
    if (!trade || (symbols.length && !symbols.includes(trade.symbol)) ||
      !matchesAssistantFacets(trade, facets) ||
      (requested.size && !requested.has(trade.ref.toUpperCase()))) return []
    if (week && weekEnd && dateAnchor) {
      if (scope.mode === 'journal' && isExecutedClosed(trade.status)) {
        const day = closedTradingDayKey(trade, startHour)
        if (!day || day < week || day > weekEnd) return []
      } else if (!tradeInPeriod(trade, 'this-week', 'openedAt', dateAnchor)) return []
    }
    return [trade]
  })
  const journal = scope.mode === 'journal'
  const account = journal ? rows.filter(trade => trade.tradeKind !== 'case') : []
  const closed = account.filter(trade => isExecutedClosed(trade.status))
  const missed = account.filter(trade => isMissed(trade.status))
  const selection = { ...buildPerformanceSelection(closed, {
    scope: { kind: 'all', range: 'all' },
    anchor: { now: parseLocalDate(today), currentTradingDayKey: today, tradingDayStartHour: startHour },
    legacyCashCurrencyAssumption: legacyCurrency,
  }), trades: closed }
  const metrics = buildWeeklyReviewMetrics(closed, missed, selection.pnlIds, selection)
  const counts = Object.fromEntries(REVIEW_GAP_KEYS.map(key => [key, 0])) as Record<ReviewGap, number>
  const gapsById = new Map(rows.map(trade => {
    const execution = trade.tradeKind === 'case' ? sourceFor(trade) ?? null : trade
    const gaps = auditRecordReadiness(trade, execution)
    for (const gap of gaps) counts[gap]++
    return [trade.id, gaps]
  }))
  const flagged = rows.flatMap(trade => {
    const gaps = gapsById.get(trade.id) ?? []
    return gaps.length ? [{ trade, gaps, provisional: false }] : []
  })
  const readiness = { checked: rows.length, affected: flagged.length, provisional: 0, counts }
  const summary: WorkbenchEvidence = {
    type: 'workbench', kind: scope.mode, total: rows.length, closed: closed.length, missed: missed.length,
    usdNet: metrics.pnlCount ? metrics.totalPnl : null, averageR: metrics.averageR, winRate: metrics.winRate, readiness,
  }
  const topic = query?.topic
  const performance = journal && topic?.kind === 'performance'
    ? buildPerformanceReport(selection, missed.length, topic.request, facets, requested, strategyNames) : undefined
  const average = journal && topic?.kind === 'average'
    ? summarizeWeeklyAverage(closed, topic.metric, symbols, requested, legacyCurrency) : undefined
  const stopAudit = topic?.kind === 'stop-registration'
    ? auditStopRegistration(rows, topic.field, trade => trade.tradeKind === 'case' ? sourceFor(trade) : trade) : undefined
  const relevant = new Set([
    ...(stopAudit?.missing.map(row => row.displayRef) ?? []),
    ...(stopAudit?.conflicts ?? []),
    ...(average?.groups.flatMap(group => group.samples.map(sample => sample.ref)) ?? []),
    ...(performance?.groups.flatMap(group => group.refs) ?? []),
  ])
  const ordered = relevant.size ? [...rows].sort((a, b) => Number(relevant.has(b.ref)) - Number(relevant.has(a.ref))) : rows
  const context = buildRecords(ordered, rows.length, summary, { gaps: new Map(), stopLines: new Map() }, strategyNames, sourceFor)
  context.records.forEach(record => { record.reviewGaps = gapsById.get(context.tradesByAlias[record.ref].id) ?? [] })
  context.auditedTrades = rows
  context.weeklyReadiness = { ...readiness, rows: flagged }
  context.performance = performance
  context.weeklyAverage = average
  if (stopAudit) context.stopRegistration = { ...stopAudit, missed: missed.length }
  return context
}

// 交易列表由资料库以不可变快照发布；旧版本及其缓存可一起回收。
const contextCache = new WeakMap<Trade[], { names: ReadonlyMap<string, string>; entries: Map<string, AssistantContext | null> }>()

export function buildAssistantContext(
  scope: AssistantScope, trades: Trade[], currentTradingDayKey: string, startHour: number,
  legacyCurrency: LegacyCashCurrencyAssumption | null | undefined, strategyNames: ReadonlyMap<string, string>,
  excerpt = '', query?: AssistantQuestionFocus,
): AssistantContext | null {
  if (scope.kind === 'workbench') return buildWorkbenchContext(scope, trades, currentTradingDayKey, startHour,
    legacyCurrency ?? null, strategyNames, query)
  let cache = contextCache.get(trades)
  if (!cache || cache.names !== strategyNames) {
    cache = { names: strategyNames, entries: new Map() }
    contextCache.set(trades, cache)
  }
  const focus = scope.kind === 'week' && query ? [query.symbols, query.facets, query.refs, query.topic] : null
  const key = JSON.stringify([scope, currentTradingDayKey, startHour, legacyCurrency, excerpt, focus])
  if (cache.entries.has(key)) return cache.entries.get(key) ?? null
  const context = buildScopedContext(scope, trades, currentTradingDayKey, startHour, legacyCurrency, strategyNames, excerpt, query)
  if (cache.entries.size >= 12) cache.entries.delete(cache.entries.keys().next().value!)
  cache.entries.set(key, context)
  return context
}

function buildScopedContext(
  scope: Exclude<AssistantScope, { kind: 'workbench' }>, trades: Trade[], currentTradingDayKey: string, startHour: number,
  legacyCurrency: LegacyCashCurrencyAssumption | null | undefined, strategyNames: ReadonlyMap<string, string>,
  excerpt = '', query?: AssistantQuestionFocus,
): AssistantContext | null {
  if (scope.kind === 'record') {
    const trade = trades.find(item => item.id === scope.tradeId && !item.deletedAt)
    if (!trade) return null
    const single = buildSingleDiagnosis(trade, trades, currentTradingDayKey, startHour)
    const summary = excerpt.trim() ? { ...single.evidence, excerpt: excerpt.trim() } : single.evidence
    const signal = single.evidence.reentry
    const gaps = new Map<string, number>()
    if (typeof signal?.gapSeconds === 'number') gaps.set(single.execution.id, signal.gapSeconds)
    const stopLines = new Map(signal?.afterStop ? [[single.execution.id, single.stopLineAt]] : [])
    const context = buildRecords([trade], 1, summary, { gaps, stopLines }, strategyNames, () => single.source)
    context.records[0].reviewGaps = auditRecordReadiness(trade, trade.tradeKind === 'case' ? single.source ?? null : trade)
    return context
  }

  const symbols = query?.symbols ?? (scope.symbol ? [scope.symbol] : [])
  const perSymbol = symbols.length ? trades.filter(trade => symbols.includes(trade.symbol)) : trades
  const facets = query?.facets ?? { strategyIds: [], sessions: [] }
  const filtered = facets.strategyIds.length > 0 || facets.sessions.length > 0
  const scoped = filtered ? perSymbol.filter(trade => matchesAssistantFacets(trade, facets)) : perSymbol
  const diagnosisScope = { ...scope.target, currentTradingDayKey, startHour }
  const sequence = diagnoseLossReentry(perSymbol, diagnosisScope)
  const reentry = filtered ? selectReentryOpenings(sequence, new Set(scoped.map(trade => trade.id))) : sequence
  const week = buildWeeklyDiagnosis(scoped, diagnosisScope, reentry, legacyCurrency)
  const gaps = new Map(reentry.episodes.flatMap(episode => episode.fast.map(hit => [hit.tradeId, hit.seconds] as const)))
  const stopLines = new Map(reentry.episodes.flatMap(episode =>
    episode.afterStop.map(id => [id, episode.trigger?.at ?? null] as const)))
  const rows = new Map([...week.selection.trades, ...week.missed].map(trade => [trade.id, trade]))
  const flags = new Set([...stopLines.keys(), ...gaps.keys()])
  for (const trade of scoped) {
    if (flags.has(trade.id) && !trade.deletedAt) rows.set(trade.id, trade)
  }
  const requested = new Set(query?.refs)
  const topic = query?.topic
  const performance = topic?.kind === 'performance' ? buildPerformanceReport(week.selection,
    requested.size ? 0 : week.missed.length, topic.request, facets, requested, strategyNames) : undefined
  const weeklyAverage = topic?.kind === 'average'
    ? summarizeWeeklyAverage(week.selection.trades, topic.metric, symbols, requested, legacyCurrency) : undefined
  const metricRefs = new Set(weeklyAverage?.groups.flatMap(group => group.samples.map(sample => sample.ref)) ??
    performance?.groups.flatMap(group => group.refs))
  const stopAudit = topic?.kind === 'stop-registration' ? auditStopRegistration(week.selection.trades.filter(trade =>
    !requested.size || requested.has(trade.ref.toUpperCase())), topic.field, trade => trade) : undefined
  const stopRefs = new Set([...(stopAudit?.missing.map(row => row.displayRef) ?? []), ...(stopAudit?.conflicts ?? [])])
  const ordered = [...rows.values()].sort((a, b) =>
    Number(requested.has(b.ref.toUpperCase())) - Number(requested.has(a.ref.toUpperCase())) ||
    Number(metricRefs.has(b.ref)) - Number(metricRefs.has(a.ref)) ||
    Number(stopRefs.has(b.ref)) - Number(stopRefs.has(a.ref)) ||
    Number(flags.has(b.id)) - Number(flags.has(a.id)) ||
    (recordedReentryTimes(a).openedAt).localeCompare(recordedReentryTimes(b).openedAt) || a.id.localeCompare(b.id))
  const weeklyReadiness = auditWeeklyReadiness(scoped, week.selection.trades, week.missed, diagnosisScope, new Set(stopLines.keys()))
  const { checked, affected, provisional, counts } = weeklyReadiness
  const summary = {
    ...week.evidence,
    readiness: { checked, affected, provisional, counts },
  }
  const context = buildRecords(ordered, rows.size, summary, { gaps, stopLines }, strategyNames)
  const rowGaps = new Map(weeklyReadiness.rows.map(row => [row.trade.id, row.gaps]))
  context.records = context.records.map(record => ({
    ...record, reviewGaps: rowGaps.get(context.tradesByAlias[record.ref].id) ?? [],
  }))
  context.weeklyReadiness = weeklyReadiness
  context.auditedTrades = ordered
  context.weeklyAverage = weeklyAverage
  context.performance = performance
  if (stopAudit) context.stopRegistration = { ...stopAudit, missed: requested.size ? 0 : week.missed.length }
  return context
}
