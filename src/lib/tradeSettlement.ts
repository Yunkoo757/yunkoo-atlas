import type { Trade, TradeExecution, TradeSettlement } from '@/data/trades'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { toMoneyCents } from '@/lib/money'

function isMoney(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER / 100 &&
    toMoneyCents(value) / 100 === value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isExecution(value: unknown): value is TradeExecution {
  return isRecord(value) && (value.kind === 'open' || value.kind === 'close') &&
    typeof value.id === 'string' && value.id.trim().length > 0 &&
    typeof value.at === 'string' && isCanonicalIsoInstant(value.at) &&
    typeof value.quantity === 'number' && Number.isFinite(value.quantity) && value.quantity > 0 &&
    typeof value.price === 'number' && Number.isFinite(value.price) &&
    (value.commission === null || isMoney(value.commission)) &&
    (value.reason === undefined || typeof value.reason === 'string') &&
    (value.attachedStopPrice === undefined || (value.kind === 'open' && typeof value.attachedStopPrice === 'number' &&
      Number.isFinite(value.attachedStopPrice) && value.attachedStopPrice !== 0))
}

export function isTradeSettlement(value: unknown): value is TradeSettlement {
  if (!isRecord(value) || (value.source !== 'oanda' && value.source !== 'ctrader') ||
    typeof value.symbol !== 'string' || !value.symbol.trim() || value.currency !== 'USD' ||
    !isMoney(value.net) || (value.gross !== null && !isMoney(value.gross)) ||
    (value.commission !== null && !isMoney(value.commission)) ||
    (value.financing != null && !isMoney(value.financing)) ||
    !Array.isArray(value.executions) || !value.executions.every(isExecution)) return false
  return new Set(value.executions.map((fill) => `${fill.kind}:${fill.id}`)).size === value.executions.length
}

const legacySummary = /<p><strong>OANDA 开平仓佣金 USD ([\d.]+)<\/strong>（开仓 ([\d.]+)，平仓 ([\d.]+)） · 扣佣前 ([+−\d.]+) · <strong>净盈亏 ([+−\d.]+)<\/strong><\/p>/
const legacyGroup = /^(?:<p>原 TRD-\d+ 第 \d+\/\d+ 次开仓 · 下方保留原记录的正文和截图。<\/p>)?((?:<p>开仓 [^<]+(?:<br\s*\/?\s*>[^<]+)+<\/p>)+)/
const legacyExecution = /^(开仓|市价平仓|止损|止盈) (\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2}) · (订单|Deal) (\d+) · ([\d.]+) @ (-?[\d.]+) · 佣金 ([\d.]+)$/

export function brokerSymbolKey(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/^.*:/, '').replace(/\.P$/, '').replace(/[\/_-]/g, '')
}

export function tradeExecutionLabel(fill: TradeExecution): string {
  if (fill.kind === 'open') return '开仓'
  switch (fill.reason) {
    case 'Take Profit': return '止盈'
    case 'Stop Loss': return '止损'
    case 'Market Close': return '市价平仓'
    default: return fill.reason || '平仓'
  }
}

/** Read the exact settlement block added by the prior, audited OANDA reconciliation. */
export function migrateLegacySettlement(trade: Trade): Trade {
  if (trade.tradeKind !== 'live' || trade.settlement || trade.pnl === null || trade.cashCurrency !== 'USD') return trade
  const summary = legacySummary.exec(trade.note)
  if (!summary) return trade
  const bodyStart = summary.index + summary[0].length
  const groups = legacyGroup.exec(trade.note.slice(bodyStart))
  if (!groups) return trade
  const [fee, openFee, closeFee, gross, net] = summary.slice(1).map(text => Number(text.replace('−', '-')))
  if (![fee, openFee, closeFee, gross, net, trade.pnl].every(isMoney)) return trade
  const cents = toMoneyCents
  if (cents(net!) !== cents(trade.pnl) || cents(openFee!) + cents(closeFee!) !== cents(fee!) ||
    cents(gross!) - cents(fee!) !== cents(net!)) return trade
  const executions: TradeExecution[] = []
  for (const item of groups[1]!.split(/<\/?p>|<br\s*\/?\s*>/).filter(Boolean)) {
    const result = legacyExecution.exec(item)
    if (!result) return trade
    const [, reason, month, day, clock, , id, qty, price, commission] = result
    const kind = reason === '开仓' ? 'open' : 'close'
    const anchor = kind === 'open' ? trade.openedAt : trade.closedAt
    const at = new Date(`${anchor?.slice(0, 4)}-${month}-${day}T${clock}+08:00`)
    if (!anchor || !Number.isFinite(at.getTime()) || Math.abs(at.getTime() - Date.parse(anchor)) > 3 * 86400000) return trade
    executions.push({ kind, at: at.toISOString(), id: id!, quantity: Number(qty), price: Number(price), commission: Number(commission), reason })
  }
  if (!executions.every(isExecution) || ['open', 'close'].some(kind => !executions.some(fill => fill.kind === kind))) return trade
  const sumFee = (kind: TradeExecution['kind']) =>
    executions.filter(fill => fill.kind === kind).reduce((sum, fill) => sum + cents(fill.commission!), 0)
  if (sumFee('open') !== cents(openFee!) || sumFee('close') !== cents(closeFee!)) return trade
  const symbol = brokerSymbolKey(trade.symbol) === 'BTCUSDT' ? 'BTCUSD' : brokerSymbolKey(trade.symbol)
  const settlement = { source: 'oanda', symbol, currency: 'USD', net, gross, commission: fee, executions }
  if (!isTradeSettlement(settlement)) return trade
  return { ...trade, settlement, note: trade.note.slice(0, summary.index) + trade.note.slice(bodyStart + groups[0].length) }
}
