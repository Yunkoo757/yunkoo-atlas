import type { Trade } from '@/data/trades'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { quantizeDecimal, toMoneyCents } from '@/lib/money'

export function isPositiveUsd(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && value <= Number.MAX_SAFE_INTEGER / 100 &&
    Number.isFinite(value) && toMoneyCents(value) / 100 === value
}

export function estimateInitialStopRiskUsd(trade: Trade, multiplier = trade.openingRisk?.usdPerPriceUnit): number | undefined {
  if (trade.openingRisk?.confirmedAt && multiplier === trade.openingRisk.usdPerPriceUnit) return trade.openingRisk.stopRiskUsd
  if (!multiplier || !Number.isFinite(multiplier) || multiplier < 0 || !trade.stopLoss ||
    !Number.isFinite(trade.entry) || trade.entry === 0 || trade.size <= 0) return undefined
  const distance = trade.side === 'long' ? trade.entry - trade.stopLoss : trade.stopLoss - trade.entry
  const estimate = distance * trade.size * multiplier
  if (!Number.isFinite(estimate) || estimate <= 0 || estimate > Number.MAX_SAFE_INTEGER / 100) return undefined
  return toMoneyCents(estimate) / 100 || undefined
}

export function confirmOpeningRisk(trade: Trade, amountUsd: number | undefined, timestamp: string): Trade {
  if (trade.tradeKind !== 'live' || trade.openingRisk?.confirmedAt) return trade
  const amount = trade.openingRisk?.amountUsd ?? amountUsd
  if (!isPositiveUsd(amount)) return trade
  return {
    ...trade,
    openingRisk: { ...trade.openingRisk, amountUsd: amount, confirmedAt: timestamp,
      stopRiskUsd: trade.openingRisk?.stopRiskUsd ?? estimateInitialStopRiskUsd(trade) },
  }
}

export function resultRFromOpeningRisk(trade: Trade, pnl: number | null): number | null {
  const risk = trade.openingRisk
  if (pnl === null || !risk?.confirmedAt || !isCanonicalIsoInstant(risk.confirmedAt) ||
    (trade.cashCurrency !== undefined && trade.cashCurrency !== 'USD')) return null
  return resultRFromRiskAmount(pnl, risk.amountUsd)
}

export function resultRFromRiskAmount(pnl: number, amount: number | null): number | null {
  if (!isPositiveUsd(amount)) return null
  const r = pnl / amount
  if (!Number.isFinite(r) || Math.abs(r) > Number.MAX_SAFE_INTEGER / 10_000) return null
  return quantizeDecimal(r, 4) || r
}
