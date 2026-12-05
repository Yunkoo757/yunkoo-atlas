import type { Trade } from '@/data/trades'
import type { ReviewPositionEvidence } from './contracts'

export type PositionMetric = 'recordedSize' | 'openedSize'

export function positionMetric(question: string): PositionMetric | undefined {
  if (!/仓位|持仓数量|手数|几手|开仓(?:成交)?量|开仓(?:成交)?数量|下单数量|开了多少(?:手|张|份)|下了多少(?:手|张|份)/.test(question) ||
    /为什么|为何|原因|建议|应该|多少合适|合理|怎么|如何|占比|百分比|风险|加仓|减仓|剩余|当前持仓/.test(question)) return undefined
  if (/登记|录入|填写|填的|记了|计划/.test(question)) return 'recordedSize'
  return /实际|券商|成交|开仓量|开仓数量|开了多少/.test(question) ? 'openedSize' : 'recordedSize'
}

export function tradePositionEvidence(trade: Trade, source?: Trade): ReviewPositionEvidence {
  const execution = source ?? (trade.tradeKind === 'case' ? undefined : trade)
  const executed = execution?.settlement?.executions.reduce((quantity, fill) =>
    quantity + (fill.kind === 'open' ? fill.quantity : 0), 0)
  const positive = (value: number | undefined) => value && Number.isFinite(value) && value > 0 ? value : null
  return { recorded: positive(trade.size), opened: positive(executed) }
}

export function formatPositionQuantity(value: number) {
  return value.toLocaleString('en-US', { maximumFractionDigits: 12 })
}
