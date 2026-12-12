import type { Trade, TradeExecution } from '@/data/trades'
import { tradeExecutionLabel } from '@/lib/tradeSettlement'
import { registeredDistanceTicks } from '@/lib/initialStopDistance'
import { distanceInPips, distanceInTradingViewTicks, fxPipSize, plannedPriceDistance, stopDistanceValue, tradingViewTickSize, usesBtcQuotePoints } from '@/lib/stopDistance'
import type { ReviewPriceEvidence } from './contracts'

function price(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value !== 0 ? value : null
}

function averagePrice(fills: TradeExecution[]) {
  const position = fills.reduce((total, fill) => total + fill.quantity, 0)
  return position > 0 ? Number((fills.reduce((n, fill) => n + fill.price * fill.quantity, 0) / position).toFixed(10)) : null
}

export function stopPriceAtQuoteScale(symbol: string, entry: number, stop: number): boolean {
  // For ordinary FX pairs a price this far from the entry needs independent verification.
  return fxPipSize(symbol) === null || (entry > 0 && stop > 0 && Math.abs(stop - entry) < entry)
}

export function sameStopDistance(registered: number, derived: number): boolean {
  // The journal can store rounded tenths of a pip or quote point.
  return registered >= 0 && Math.abs(registered - derived) <= 0.05000001
}

export function tradePriceEvidence(trade: Trade): ReviewPriceEvidence {
  const fills = trade.settlement?.executions ?? []
  const opens = fills.filter(fill => fill.kind === 'open')
  const closes = fills.filter(fill => fill.kind === 'close')
  const brokerEntry = averagePrice(opens)
  const brokerExit = averagePrice(closes)
  const brokerStopExit = averagePrice(closes.filter(fill => tradeExecutionLabel(fill) === '止损'))
  const actualStopDistance = brokerEntry !== null && brokerStopExit !== null
    ? Number(Math.abs(brokerStopExit - brokerEntry).toFixed(10)) : null
  const symbol = trade.settlement?.symbol ?? trade.symbol
  const recordedEntry = price(trade.entry)
  const initialStop = price(trade.initialStopLoss)
  const recordedStop = price(trade.stopLoss)
  const registeredStopPips = trade.stopLossPips ?? null
  const usesQuotePoints = usesBtcQuotePoints(symbol)
  const registeredDistance = usesQuotePoints ? trade.stopLossPoints ?? null : registeredStopPips
  const plannedStop = initialStop ?? recordedStop
  const entry = recordedEntry ?? brokerEntry
  const openingOrderStop = opens.length === 1 ? price(opens[0].attachedStopPrice) : null
  const suspectPrices = (entry !== null && plannedStop !== null &&
    (!stopPriceAtQuoteScale(symbol, entry, plannedStop) ||
      (recordedStop !== null && !stopPriceAtQuoteScale(symbol, entry, recordedStop)))) ||
    (initialStop !== null && openingOrderStop !== null && initialStop !== openingOrderStop) ||
    (initialStop === null && recordedStop !== null && openingOrderStop !== null && recordedStop !== openingOrderStop)
  const journalDistance = suspectPrices ? null : plannedPriceDistance(trade.side, entry, plannedStop)
  const derivedDistance = stopDistanceValue(symbol, journalDistance)
  const stopNeedsReview = suspectPrices || (entry !== null && plannedStop !== null && journalDistance === null) ||
    (registeredDistance !== null && derivedDistance !== null && !sameStopDistance(registeredDistance, derivedDistance))
  const initialDistance = stopNeedsReview ? null : plannedPriceDistance(trade.side, recordedEntry, initialStop)
  const quoteStopPoints = usesQuotePoints
    ? { registered: trade.stopLossPoints ?? null, planned: initialDistance, actual: actualStopDistance } : undefined
  return { brokerEntry, brokerExit, brokerStopExit, actualStopDistance,
    actualStopPips: distanceInPips(symbol, actualStopDistance),
    plannedStopPips: distanceInPips(symbol, initialDistance),
    ...(quoteStopPoints ? { quoteStopPoints } : {}),
    ...(stopNeedsReview ? { stopNeedsReview: true } : {}),
    ...(trade.initialStopTicks != null ? { registeredChartTicks: trade.initialStopTicks } : {}),
    registeredStopPips, recordedEntry,
    initialStop: stopNeedsReview ? null : initialStop,
    recordedStop: stopNeedsReview ? null : recordedStop }
}

export function plannedStopDistance(prices: ReviewPriceEvidence, side: Trade['side']): number | null {
  return prices.stopNeedsReview ? null : plannedPriceDistance(side, prices.recordedEntry, prices.initialStop ?? prices.recordedStop)
}

export function tradingViewStopEvidence(symbol: string, prices: ReviewPriceEvidence, side: Trade['side']) {
  const tickSize = tradingViewTickSize(symbol)
  if (tickSize === null) return null
  const registered = usesBtcQuotePoints(symbol) ? prices.quoteStopPoints?.registered : prices.registeredStopPips
  return { tickSize,
    registered: registered == null ? null : registeredDistanceTicks(symbol, registered),
    planned: distanceInTradingViewTicks(symbol, plannedStopDistance(prices, side)),
    actual: distanceInTradingViewTicks(symbol, prices.actualStopDistance),
  }
}
