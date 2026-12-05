import type { Trade, TradeExecution } from '@/data/trades'
import { tradeExecutionLabel } from '@/lib/tradeSettlement'
import { distanceInPips, plannedPriceDistance, usesBtcQuotePoints } from '@/lib/stopDistance'
import type { ReviewPriceEvidence } from './contracts'

function price(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value !== 0 ? value : null
}

function averagePrice(fills: TradeExecution[]) {
  const position = fills.reduce((total, fill) => total + fill.quantity, 0)
  return position > 0 ? Number((fills.reduce((n, fill) => n + fill.price * fill.quantity, 0) / position).toFixed(10)) : null
}

export function tradePriceEvidence(trade: Trade): ReviewPriceEvidence {
  const fills = trade.settlement?.executions ?? []
  const closes = fills.filter(fill => fill.kind === 'close')
  const brokerEntry = averagePrice(fills.filter(fill => fill.kind === 'open'))
  const brokerExit = averagePrice(closes)
  const brokerStopExit = averagePrice(closes.filter(fill => tradeExecutionLabel(fill) === '止损'))
  const actualStopDistance = brokerEntry !== null && brokerStopExit !== null
    ? Number(Math.abs(brokerStopExit - brokerEntry).toFixed(10)) : null
  const symbol = trade.settlement?.symbol ?? trade.symbol
  const recordedEntry = price(trade.entry)
  const initialStop = price(trade.initialStopLoss)
  const recordedStop = price(trade.stopLoss)
  const registeredStopPips = trade.stopLossPips ?? null
  const initialDistance = plannedPriceDistance(trade.side, recordedEntry, initialStop)
  const quoteStopPoints = usesBtcQuotePoints(symbol)
    ? { registered: trade.stopLossPoints ?? null, planned: initialDistance, actual: actualStopDistance } : undefined
  return { brokerEntry, brokerExit, brokerStopExit, actualStopDistance,
    actualStopPips: distanceInPips(symbol, actualStopDistance),
    plannedStopPips: distanceInPips(symbol, initialDistance),
    ...(quoteStopPoints ? { quoteStopPoints } : {}),
    registeredStopPips, recordedEntry, initialStop, recordedStop }
}

export function plannedStopDistance(prices: ReviewPriceEvidence, side: Trade['side']): number | null {
  return plannedPriceDistance(side, prices.recordedEntry, prices.initialStop ?? prices.recordedStop)
}
