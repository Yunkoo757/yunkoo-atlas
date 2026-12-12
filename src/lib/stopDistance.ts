import type { Trade } from '@/data/trades'
import { brokerSymbolKey } from './tradeSettlement'

const STANDARD_FX_CURRENCIES = new Set(['AUD', 'CAD', 'CHF', 'EUR', 'GBP', 'JPY', 'NZD', 'USD'])

export function usesBtcQuotePoints(symbol: string): boolean {
  return /^(?:BTCUSD|BTCUSDT|BTCUSDC)$/.test(brokerSymbolKey(symbol))
}

export function stopDistanceField(symbol: string): 'stopLossPoints' | 'stopLossPips' {
  return usesBtcQuotePoints(symbol) ? 'stopLossPoints' : 'stopLossPips'
}

export function stopDistanceUnit(symbol: string): '点' | 'pips' | null {
  return usesBtcQuotePoints(symbol) ? '点' : brokerSymbolKey(symbol) === 'XAUUSD' || fxPipSize(symbol) !== null ? 'pips' : null
}

export function stopDistanceValue(symbol: string, distance: number | null): number | null {
  if (brokerSymbolKey(symbol) === 'XAUUSD' && distance !== null) return Number((distance * 100).toFixed(6))
  return usesBtcQuotePoints(symbol) ? distance : distanceInPips(symbol, distance)
}

export function fxPipSize(rawSymbol: string): number | null {
  const symbol = brokerSymbolKey(rawSymbol)
  const base = symbol.slice(0, 3)
  const quote = symbol.slice(3)
  if (base === quote || !STANDARD_FX_CURRENCIES.has(base) || !STANDARD_FX_CURRENCIES.has(quote)) return null
  return quote === 'JPY' ? 0.01 : 0.0001
}

export function distanceInPips(symbol: string, distance: number | null): number | null {
  const size = fxPipSize(symbol)
  if (size === null || distance === null || !Number.isFinite(distance) || distance < 0) return null
  return Number((distance / size).toFixed(4))
}

export function tradingViewTickSize(symbol: string): number | null {
  // Offline specifications verified from TradingView symbol metadata (minmov / pricescale).
  // Unqualified journal names use the trader's reference charts. Explicit feeds stay distinct.
  const key = symbol.trim().toUpperCase().replace(/[\/_-]/g, '')
  switch (key) {
    case 'FOREXCOM:EURUSD': case 'OANDA:EURUSD': case 'EURUSD': return 0.00001
    case 'FOREXCOM:XAUUSD': case 'XAUUSD': return 0.01
    case 'BINANCE:BTCUSDT.P': case 'BTCUSDT.P': case 'BTCUSDT': case 'BTCUSD': return 0.1
    default: return null
  }
}

export function distanceInTradingViewTicks(symbol: string, distance: number | null): number | null {
  const size = tradingViewTickSize(symbol)
  if (size === null || distance === null || !Number.isFinite(distance) || distance < 0) return null
  return Math.round(Number((distance / size).toFixed(8)))
}

export function stopPipsToTicks(symbol: string, pips: number | null): number | null {
  const size = fxPipSize(symbol)
  return distanceInTradingViewTicks(symbol, pips === null || size === null ? null : pips * size)
}

export function ticksToStopPips(symbol: string, ticks: number): number | null {
  const size = tradingViewTickSize(symbol)
  const pip = fxPipSize(symbol)
  if (size === null || pip === null || !Number.isFinite(ticks) || ticks < 0) return null
  return Number((ticks * size / pip).toFixed(10))
}

export function plannedPriceDistance(side: Trade['side'], entry: number | null, stop: number | null): number | null {
  if (entry === null || stop === null) return null
  const distance = side === 'long' ? entry - stop : stop - entry
  return distance > 0 && Number.isFinite(distance) ? Number(distance.toFixed(10)) : null
}
