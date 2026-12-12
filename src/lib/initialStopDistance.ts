import type { Trade } from '@/data/trades'
import { fxPipSize, plannedPriceDistance, stopDistanceField, tradingViewTickSize } from './stopDistance'
import { brokerSymbolKey } from './tradeSettlement'

export function storedDistancePerTick(symbol: string): number | null {
  const tick = tradingViewTickSize(symbol)
  if (tick === null) return null
  if (stopDistanceField(symbol) === 'stopLossPoints') return tick
  const pip = brokerSymbolKey(symbol) === 'XAUUSD' ? 0.01 : fxPipSize(symbol)
  return pip === null ? null : Number((tick / pip).toFixed(10))
}

export function registeredDistanceTicks(symbol: string, value: number): number | null {
  const scale = storedDistancePerTick(symbol)
  return scale === null ? null : Math.round(Number((value / scale).toFixed(8)))
}

export function storedStopDistance(symbol: string, ticks: number): number {
  // Instruments without a verified chart scale store manually entered ticks directly.
  return Number((ticks * (storedDistancePerTick(symbol) ?? 1)).toFixed(10))
}

export function formatRegisteredStopDistance(symbol: string, stored: number): string {
  const ticks = registeredDistanceTicks(symbol, stored)
  return ticks === null ? '待核对图表规格' : `${ticks} ticks`
}

export function initialStopDistance(trade: Trade) {
  // The journal symbol identifies the chart. A broker settlement can use another feed.
  const symbol = trade.symbol
  const tick = tradingViewTickSize(symbol)
  if (tick === null) return { field: 'initialStopTicks' as const, value: trade.initialStopTicks ?? null }
  const field = stopDistanceField(symbol)
  const registered = trade[field]
  if (registered != null) return { field, value: registeredDistanceTicks(symbol, registered) }
  const delta = trade.entry > 0 && trade.initialStopLoss != null && trade.initialStopLoss > 0
    ? plannedPriceDistance(trade.side, trade.entry, trade.initialStopLoss) : null
  return { field, value: delta === null ? null : Math.round(Number((delta / tick).toFixed(8))) }
}
