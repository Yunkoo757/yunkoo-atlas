import { formatRegisteredStopDistance, registeredDistanceTicks } from '@/lib/initialStopDistance'
import { normalizeTimeframe, type Trade, type TradeExecution } from '@/data/trades'
import type { Strategy } from '@/data/strategies'
import type { OandaOpeningOrder } from '@/lib/brokerReconciliation'
import { fmtFullDateTime, fmtPrice } from '@/lib/format'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { closedTradingDayKeyFromClosedAt } from '@/lib/riskBudget'
import { isExecutedClosed } from '@/lib/tradeStatus'
import { distanceInTradingViewTicks, tradingViewTickSize, plannedPriceDistance, stopDistanceField, stopDistanceUnit, stopDistanceValue } from '@/lib/stopDistance'
import { brokerSymbolKey, isTradeSettlement } from '@/lib/tradeSettlement'
import { reopenReviewAfterResultChange } from '@/lib/tradeResult'
import { resolveTradeResultSource } from '@/lib/tradeTruth'
import { getSessionSelectValue, getTradeSessionMeta } from '@/lib/tradeView'
import { planRecordRepair, type RecordRepairPreview, type RecordRepairRequest, type RepairChange } from './recordRepair'
import type { AssistantContext } from './conversationEvidence'
import { auditRecordReadiness } from './weeklyReadiness'
import { sameStopDistance, stopPriceAtQuoteScale, tradePriceEvidence } from './priceEvidence'

interface EvidenceGap {
  field: string
  detail: string
  refs: string[]
  acceptsOrderHistory: boolean
}

interface StopCheck {
  ref: string
  initial: number | null
  proposed: number | null
  needsEvidence: boolean
  actual: number | null
  actualDistance: number | null
  plannedDistance: number | null
  unit: 'ticks' | '点' | 'pips' | null
  hasClose: boolean
}

export function automaticRepairRows(context: AssistantContext, refs: readonly string[]) {
  const records = context.auditedTrades ?? Object.values(context.tradesByAlias)
  const candidates = new Map([...records, ...(context.weeklyReadiness?.rows.map(row => row.trade) ?? [])]
    .map(trade => [trade.id, trade]))
  const requested = new Set(refs)
  return [...candidates.values()].filter(trade => !requested.size || requested.has(trade.ref.toUpperCase()))
    .map(trade => ({ id: trade.id, gaps: [] }))
}

function usableStop(value: number | null | undefined, trade: Trade, entry: number): value is number {
  return value != null && Number.isFinite(value) && value !== 0 &&
    stopPriceAtQuoteScale(trade.settlement?.symbol ?? trade.symbol, entry, value) &&
    (trade.side === 'short' ? value > entry : value < entry)
}

function openingKey(symbol: string, id: string) {
  return brokerSymbolKey(symbol) + ':' + id
}

function trustedExecutions(trade: Trade) {
  if (!isExecutedClosed(trade.status) || !isTradeSettlement(trade.settlement)) return null
  const filled = (kind: TradeExecution['kind']) => trade.settlement!.executions
    .filter(fill => fill.kind === kind).sort((a, b) => a.at.localeCompare(b.at))
  const opens = filled('open')
  const closes = filled('close')
  const size = opens.reduce((quantity, fill) => quantity + fill.quantity, 0)
  const last = closes.at(-1)
  if (opens.length !== 1 || !last || size <= 0 || closes[0].at <= opens[0].at ||
    Math.abs(closes.reduce((quantity, fill) => quantity + fill.quantity, 0) - size) > 1e-8) return null
  const exit = closes.reduce((total, fill) => total + fill.price * fill.quantity, 0) / size
  return { open: opens[0], last, size, exit }
}

export function planAutomaticRepair(input: {
  request: RecordRepairRequest
  trades: Trade[]
  strategies: Strategy[]
  orders: readonly OandaOpeningOrder[]
  startHour: number
  trustedOpeningOnly?: boolean
}) {
  const { request, trades, strategies, orders, startHour, trustedOpeningOnly = false } = input
  const live = trades.filter(trade => !trade.deletedAt)
  const byId = new Map(live.map(trade => [trade.id, trade]))
  const ordersByKey = new Map(orders.map(order => [openingKey(order.symbol, order.id), order]))
  const duplicates = new Set<string>()
  const linkedOrders = new Set<string>()
  for (const trade of live) {
    if (trade.tradeKind === 'case' || !trade.settlement) continue
    for (const fill of trade.settlement.executions) {
      if (fill.kind !== 'open') continue
      const key = trade.settlement.source + ':' + openingKey(trade.settlement.symbol, fill.id)
      if (linkedOrders.has(key)) duplicates.add(key)
      linkedOrders.add(key)
    }
  }
  const previews: RecordRepairPreview[] = []
  const pending = new Map<string, EvidenceGap>()
  const stops: StopCheck[] = []
  for (const row of request.rows) {
    const before = byId.get(row.id)
    if (!before) continue
    const changes: RepairChange[] = []
    let after = before
    const gaps = auditRecordReadiness(before)
    const execution = before.tradeKind === 'case' ? null : trustedExecutions(before)
    const fieldAllowed = (field: NonNullable<RecordRepairRequest['intent']>['field']) =>
      !request.intent?.field || request.intent.field === field
    const needsEvidence = (field: string, detail: string, acceptsOrderHistory = false) => {
      const key = field + ':' + detail
      const group = pending.get(key) ?? { field, detail, refs: [], acceptsOrderHistory }
      group.refs.push(before.ref)
      pending.set(key, group)
    }
    if (fieldAllowed('note') && (gaps.includes('screenshotOnly') || gaps.includes('emptyNote'))) {
      needsEvidence('复盘正文', '需要当时的判断或已有文字记录。')
    }
    const fillMissing = (patch: Partial<Trade>, label: string, value: string, source: string, original = '未登记') => {
      after = { ...after, ...patch }
      changes.push({ label, before: original, after: value, source })
    }

    const original = before.tradeKind === 'case' && before.sourceTradeId ? byId.get(before.sourceTradeId) : undefined
    if (original && original.tradeKind !== 'case') {
      const timeframe = normalizeTimeframe(original.timeframe)
      if (fieldAllowed('timeframe') && !before.timeframe?.trim() && timeframe) {
        fillMissing({ timeframe }, '交易周期', timeframe, `关联原交易 ${original.ref}`)
      }
    }
    const legacySession = !before.session?.trim() ? getTradeSessionMeta(before) ?? (original && getTradeSessionMeta(original)) : null
    if (fieldAllowed('session') && legacySession) {
      const source = getTradeSessionMeta(before) ? '本条记录的时段标签' : `关联原交易 ${original!.ref}`
      const session = getSessionSelectValue(getTradeSessionMeta(before) ? before : original!)
      if (session) fillMissing({ session }, '交易时段', legacySession.label, source)
    }

    if (execution && before.settlement) {
      const { open, last, size, exit } = execution
      const source = before.settlement.source === 'oanda' ? 'OANDA 成交' : 'cTrader 成交'
      if (fieldAllowed('position') && before.size === 0) fillMissing({ size }, '登记仓位', String(size), source)
      if (!request.intent?.field && resolveTradeResultSource(before) !== 'price') {
        if (before.entry === 0 && open.price !== 0) fillMissing({ entry: open.price }, '登记入场价', fmtPrice(open.price), source)
        if (before.exit == null && Number.isFinite(exit) && exit !== 0) {
          const price = Number(exit.toFixed(8))
          fillMissing({ exit: price }, '登记出场价', fmtPrice(price), source)
        }
      }
      if (!request.intent?.field) {
        if (!isCanonicalIsoInstant(before.openedAt)) {
          fillMissing({ openedAt: open.at }, '开仓时间', fmtFullDateTime(open.at, 'second'), source, before.openedAt)
        }
        const closeDay = closedTradingDayKeyFromClosedAt(last.at, startHour)
        if (!isCanonicalIsoInstant(before.closedAt) && closeDay &&
          (!before.closedTradingDayKey || before.closedTradingDayKey === closeDay)) {
          fillMissing({ closedAt: last.at, closedTradingDayKey: closeDay }, '平仓时间',
            fmtFullDateTime(last.at, 'second'), source, before.closedAt ?? undefined)
        }
      }
    }

    if ((fieldAllowed('initialStop') || fieldAllowed('stopPips')) && before.tradeKind !== 'case' && isExecutedClosed(before.status)) {
      const settlement = isTradeSettlement(before.settlement) ? before.settlement : null
      const prices = tradePriceEvidence(settlement ? before : { ...before, settlement: undefined })
      const entry = prices.brokerEntry ?? prices.recordedEntry
      const initial = before.initialStopLoss || null
      const invalid = initial !== null && entry !== null && !usableStop(initial, before, entry)
      const stopNeedsReview = prices.stopNeedsReview === true
      const symbol = settlement?.symbol ?? before.symbol
      const unit = stopDistanceUnit(symbol)
      const distanceField = stopDistanceField(symbol)
      const missingDistance = fieldAllowed('stopPips') && before.initialStopTicks == null && before.stopLossPips == null && before.stopLossPoints == null
      const fillPrice = request.intent?.field === 'initialStop' && (initial === null || stopNeedsReview || invalid)
      const planUsesPrices = !trustedOpeningOnly && resolveTradeResultSource(before) === 'price'
      let plannedDistance = planUsesPrices && !stopNeedsReview
        ? stopDistanceValue(symbol, plannedPriceDistance(before.side, prices.recordedEntry, initial)) : null
      let distanceSource = 'Atlas 已登记的入场价与初始止损价'
      let proposed: number | null = null
      const needsProof = fillPrice || (missingDistance && unit !== null && plannedDistance === null)
      const missingField = fillPrice ? '初始止损价' : '初始止损距离'
      if (needsProof && settlement && execution) {
        const { open } = execution
        const key = openingKey(settlement.symbol, open.id)
        const savedPrice = open.attachedStopPrice
        const canLoadHistory = settlement.source === 'oanda'
        const order = canLoadHistory && (savedPrice === undefined || stopNeedsReview) ? ordersByKey.get(key) : undefined
        const conflicts = order && (order.at !== open.at || order.price !== open.price || order.quantity !== open.quantity ||
          order.signedSide !== (before.side === 'long' ? 'buy' : 'sell') ||
          (savedPrice !== undefined && savedPrice !== order.attachedStopPrice))
        const price = savedPrice ?? order?.attachedStopPrice
        const checkedDistance = usableStop(price, before, open.price)
          ? stopDistanceValue(symbol, plannedPriceDistance(before.side, open.price, price)) : null
        const registeredDistance = prices.quoteStopPoints?.registered ?? prices.registeredStopPips
        const conflictsWithJournal = trustedOpeningOnly && (stopNeedsReview ||
          [initial, before.stopLoss].some(registered => registered != null && registered !== 0 && registered !== price))
        const requiresManualReview = stopNeedsReview && (
          !fillPrice || (registeredDistance != null && checkedDistance !== null && !sameStopDistance(registeredDistance, checkedDistance)) ||
          (before.stopLoss != null && before.stopLoss !== 0 && before.stopLoss !== initial &&
            !stopPriceAtQuoteScale(symbol, open.price, before.stopLoss)))
        if (duplicates.has(settlement.source + ':' + key) || (after.entry !== 0 && after.entry !== open.price)) {
          needsEvidence(missingField, '成交归属待核对。请在原交易核对开仓记录。')
        } else if (!conflicts && !conflictsWithJournal && !requiresManualReview && usableStop(price, before, open.price)) {
          const broker = canLoadHistory ? 'OANDA' : 'cTrader'
          const source = savedPrice === undefined ? `${broker} 开仓订单 ${open.id}` : `Atlas 已保存的开仓订单 ${open.id}`
          if (fillPrice) {
            try {
              const plan = planRecordRepair(after, request.librarySession, 'initialStop', String(price), strategies)
              changes.push(...plan.changes.map(change => ({ ...change, source })))
              after = savedPrice !== undefined || stopNeedsReview ? plan.after : { ...plan.after, settlement: { ...settlement,
                executions: settlement.executions.map(fill => fill === open ? { ...fill, attachedStopPrice: price } : fill) } }
              proposed = price
            } catch {
              needsEvidence(missingField, '开仓止损与登记数据待核对。请查看原交易。')
            }
          }
          plannedDistance = checkedDistance
          distanceSource = `${source} · 开仓价 ${fmtPrice(open.price)} 与初始止损价 ${fmtPrice(price)} 折算`
        } else {
          const detail = conflictsWithJournal || requiresManualReview ? '止损字段与开仓证据不一致，请在原交易核对。'
            : conflicts ? '补充的订单与已保存的开仓成交不匹配。'
            : canLoadHistory && orders.length > 0 ? '这份订单历史没有找到可核对的开仓止损。'
            : '需要开仓订单里登记的止损价格。'
          needsEvidence(missingField, detail, canLoadHistory)
        }
      } else if (stopNeedsReview && !needsProof) {
        needsEvidence('计划止损价', '止损字段待核对，请对照开仓原订单。')
      } else if (needsProof) {
        needsEvidence(missingField, '需要可与此记录核对的开仓价和初始止损价。')
      }
      if (missingDistance && unit && plannedDistance !== null && plannedDistance > 0) {
        const source = unit === '点' ? `${distanceSource} · 报价每变动 1 为 1 点` : distanceSource
        fillMissing({ [distanceField]: plannedDistance }, '初始止损距离', formatRegisteredStopDistance(before.symbol, plannedDistance), source)
      } else if (missingDistance && unit === null && request.intent?.field === 'stopPips') {
        needsEvidence('初始止损距离', '需要该品种的登记点数或点数换算规则。')
      } else if (unit === '点' && request.intent?.field === 'stopPips' && before.stopLossPoints == null && before.stopLossPips != null) {
        needsEvidence('初始止损距离', '已有一条旧 pips 登记，请核对单位后再填写报价点数。')
      }
      const chartTicks = tradingViewTickSize(before.symbol) !== null
      const planned = plannedDistance ?? prices.quoteStopPoints?.planned ?? prices.plannedStopPips ?? null
      stops.push({ ref: before.ref, initial: stopNeedsReview ? null : initial, proposed,
        needsEvidence: proposed === null && (initial === null || invalid || stopNeedsReview),
        plannedDistance: chartTicks && planned !== null ? registeredDistanceTicks(before.symbol, planned) : planned,
        actual: prices.brokerStopExit, actualDistance: chartTicks ? distanceInTradingViewTicks(before.symbol, prices.actualStopDistance) : prices.quoteStopPoints?.actual ?? prices.actualStopPips, unit: chartTicks ? 'ticks' : unit,
        hasClose: settlement?.executions.some(fill => fill.kind === 'close') ?? false })
    }
    if (fieldAllowed('session') && !getTradeSessionMeta(after)) {
      needsEvidence('交易时段', '需要已登记的时段或对应的时段标签。')
    }
    if (fieldAllowed('timeframe') && !after.timeframe?.trim()) {
      needsEvidence('交易周期', '需要原交易或案例的周期记录。')
    }
    if (!request.intent?.field && isExecutedClosed(before.status) && before.tradeKind !== 'case') {
      if (after.size === 0) needsEvidence('登记仓位', '需要数量可核对的开仓成交。')
      if (after.entry === 0) needsEvidence('登记入场价', '需要可核对的开仓成交或已登记的入场价。')
      if (after.exit == null) needsEvidence('登记出场价', '需要可核对的平仓成交或已登记的出场价。')
      if (!isCanonicalIsoInstant(after.openedAt)) needsEvidence('开仓时间', '需要可核对的开仓成交时间。')
      if (!isCanonicalIsoInstant(after.closedAt)) needsEvidence('平仓时间', '需要与交易日相符的平仓成交时间。')
    }
    if (!changes.length) continue
    after = reopenReviewAfterResultChange(before, after)
    previews.push({ librarySession: request.librarySession, before, after, changes,
      changesReview: before.reviewStatus !== after.reviewStatus })
  }
  return { previews, pending: [...pending.values()], stops }
}
