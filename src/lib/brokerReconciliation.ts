import type { Trade, TradeExecution, TradeSettlement, TradeSide } from '@/data/trades'
import { parseCsv, type CsvParseResult } from '@/lib/csvImport'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { toMoneyCents } from '@/lib/money'
import { getTradingDayKey } from '@/lib/periods'
import { closedTradingDayKey } from '@/lib/riskBudget'
import { pnlToStatus } from '@/lib/tradeCalc'
import { isExecutedClosed } from '@/lib/tradeStatus'
import { brokerSymbolKey, isTradeSettlement, migrateLegacySettlement, tradeExecutionLabel } from '@/lib/tradeSettlement'
import { projectTradeUpsert } from '@/lib/tradeUpsert'
import { brokerSession } from './brokerSession'
import { getTradeSessionMeta } from './tradeView'
import { plannedPriceDistance, stopDistanceField, stopDistanceValue } from './stopDistance'
import { resultRFromOpeningRisk, resultRFromRiskAmount } from '@/lib/openingRisk'

export interface BrokerResult {
  id: string
  settlement: TradeSettlement
  side: TradeSide
  openedAt: string | null
  closedAt: string
  quantity: number
  entry: number | null
  exit: number | null
}

export interface BrokerReport {
  results: BrokerResult[]
  unmatched: string[]
  assumedUsd?: boolean
}

export interface BrokerWeekScope {
  stageId: string
  weekStart: string
  weekEnd: string
  startHour: number
}

type SingleBrokerRow<State, Target> = { state: State; evidence: BrokerResult; trade: Target; candidates: Trade[] }

export type ReconciliationRow =
  | SingleBrokerRow<'same', Trade>
  | SingleBrokerRow<'changed', Trade>
  | SingleBrokerRow<'missing', null>
  | (SingleBrokerRow<'unmatched', null> & { blocked?: boolean })
  | { state: 'split'; trade: Trade; parts: BrokerResult[] }

export function unverifiedLocalBrokerTrades(trades: readonly Trade[], rows: readonly ReconciliationRow[], scope: BrokerWeekScope) {
  const linked = new Set(rows.map(row => row.trade?.id))
  return trades.filter(trade => {
    if (trade.tradeKind !== 'live' || trade.liveStageId !== scope.stageId || trade.deletedAt ||
      !isExecutedClosed(trade.status) || trade.settlement?.source !== 'oanda' || linked.has(trade.id)) return false
    const day = closedTradingDayKey(trade, scope.startHour)
    return day !== null && day >= scope.weekStart && day <= scope.weekEnd
  })
}

function numberOf(value: string | undefined): number | null {
  const text = value?.trim().replace(/[\u00a0\u202f ]/g, '')
  if (!text || !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null
  const number = Number(text)
  return Number.isFinite(number) ? number : null
}

function usdCell(value: string | undefined): number | null {
  const money = numberOf(value)
  if (money === null || Math.abs(money) > Number.MAX_SAFE_INTEGER / 100) return null
  return toMoneyCents(money) / 100 === money ? money : null
}

function csvObjects(table: CsvParseResult): CsvRecord[] {
  return table.rows.map(row => Object.fromEntries(table.headers.map((header, index) => [header, row[index] ?? ''])))
}

const combinedColumns = ['记录类型', '券商', '账户', '时间（UTC）', '品种', '订单编号', '方向', '状态', '成交数量',
  '成交均价', '止损价', '佣金', '成交编号', '平仓方向', '平仓数量', '平仓价', '已实现盈亏']

function readCombinedRows(text: string): CsvRecord[] {
  const table = parseCsv(text.replace(/^\uFEFF/, ''))
  if (!combinedColumns.every(column => table.headers.includes(column))) {
    throw new Error('无法识别报表。请选择包含订单历史和仓位历史的 OANDA 合并 CSV。')
  }
  const rows = csvObjects(table)
  const account = rows[0]?.['账户']?.trim()
  if (rows.length && (!account || rows.some(row => row['券商']?.trim().toUpperCase() !== 'OANDA' || row['账户']?.trim() !== account))) {
    throw new Error('请选择同一个 OANDA 账户的合并 CSV。')
  }
  return rows
}

interface OandaOrder extends TradeExecution {
  symbol: string
  signedSide: 'buy' | 'sell'
}

export type OandaOpeningOrder = Pick<OandaOrder, 'id' | 'symbol' | 'signedSide' | 'price' | 'quantity' | 'at'> & { attachedStopPrice: number }

interface OandaDeal extends TradeExecution {
  symbol: string
  openedSide: 'buy' | 'sell'
  gross: number
  financing: number | null
}

type CsvRecord = Record<string, string>

function parseOandaOrders(rows: readonly CsvRecord[], unmatched: string[]): OandaOrder[] {
  const orders: OandaOrder[] = []
  const ids = new Set<string>()
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const row of rows) {
    if (row['记录类型'] !== '订单历史' || row['状态'] !== '已成交') continue
    const id = row['订单编号'] ?? ''
    if (seen.has(id)) duplicates.add(id)
    seen.add(id)
    const symbol = brokerSymbolKey(row['品种'] ?? '')
    const quantity = numberOf(row['成交数量'])
    const price = numberOf(row['成交均价'])
    const signedSide = row['方向'] === '买入' ? 'buy' : row['方向'] === '卖出' ? 'sell' : null
    const at = combinedUtc(row['时间（UTC）'])
    if (!id || ids.has(id) || !symbol || !signedSide || !at || !quantity || quantity < 0 || price === null) {
      unmatched.push(`OANDA 订单 ${id || '无编号'} 缺少可核对的成交信息`)
      continue
    }
    ids.add(id)
    const fee = usdCell(row['佣金'])
    const stop = numberOf(row['止损价'])
    const attachedStopPrice = stop !== null && stop !== 0 && (signedSide === 'buy' ? stop < price : stop > price) ? stop : undefined
    orders.push({ symbol, id, quantity, price, at, signedSide, kind: 'open', commission: fee === null ? null : -fee,
      ...(attachedStopPrice !== undefined ? { attachedStopPrice } : {}) })
  }
  for (const order of orders) if (duplicates.has(order.id)) delete order.attachedStopPrice
  return orders
}

export function readOandaOpeningOrders(text: string): OandaOpeningOrder[] {
  return parseOandaOrders(readCombinedRows(text), []).flatMap(order => order.attachedStopPrice === undefined ? [] : [{
    id: order.id, symbol: order.symbol, signedSide: order.signedSide, price: order.price, quantity: order.quantity,
    at: order.at, attachedStopPrice: order.attachedStopPrice,
  }])
}

function parseOandaDeals(rows: readonly CsvRecord[], unmatched: string[], uncertainSymbols: Set<string>): OandaDeal[] {
  const deals: OandaDeal[] = []
  const ids = new Set<string>()
  for (const row of rows) {
    const id = row['成交编号'] ?? ''
    const symbol = brokerSymbolKey(row['品种'] ?? '')
    const quantity = numberOf(row['平仓数量'])
    const price = numberOf(row['平仓价'])
    const gross = usdCell(row['已实现盈亏'])
    // The export carries the closed position's side. Its closing order has the opposite side.
    const openedSide = row['平仓方向'] === '买入' ? 'buy' : row['平仓方向'] === '卖出' ? 'sell' : null
    const at = combinedUtc(row['时间（UTC）'])
    const financing = usdCell(row['融资'])
    if (!id || ids.has(id) || !symbol || !openedSide || !at || !quantity || quantity < 0 || price === null || gross === null ||
      (row['融资']?.trim() && financing === null)) {
      unmatched.push(`OANDA 成交 ${id || '无编号'} 缺少可核对的平仓结果`)
      if (symbol) uncertainSymbols.add(symbol)
      continue
    }
    ids.add(id)
    deals.push({
      symbol, id, quantity, price, openedSide, kind: 'close', commission: null, at, gross, financing, reason: row['平仓原因'],
    })
  }
  return deals
}

function pairOandaExecutions(
  orders: readonly OandaOrder[], deals: readonly OandaDeal[], unmatched: string[], uncertainSymbols: Set<string>,
): BrokerReport {
  const result: BrokerResult[] = []
  const closeByOrder = new Map<string, OandaDeal>()
  for (const deal of deals) {
    const candidates = orders.filter(order => order.symbol === deal.symbol && order.signedSide !== deal.openedSide &&
      order.quantity === deal.quantity && order.price === deal.price &&
      Math.abs(Date.parse(order.at) - Date.parse(deal.at)) <= 1000)
    if (candidates.length !== 1 || closeByOrder.has(candidates[0]!.id)) {
      unmatched.push(`OANDA 成交 ${deal.id} 无法唯一对应平仓订单`)
      uncertainSymbols.add(deal.symbol)
      continue
    }
    const order = candidates[0]!
    closeByOrder.set(order.id, { ...deal, commission: order.commission })
  }
  type Position = { opened: OandaOrder; quantity: number; exits: OandaDeal[]; ambiguous: boolean }
  const open = new Map<string, Position>()
  for (const order of [...orders].sort((a, b) => a.at.localeCompare(b.at))) {
    if (uncertainSymbols.has(order.symbol)) continue
    const deal = closeByOrder.get(order.id)
    const side = deal?.openedSide ?? order.signedSide
    const key = `${order.symbol}:${side}`
    const pos = open.get(key)
    if (!deal) {
      if (!pos) open.set(key, { opened: order, quantity: order.quantity, exits: [], ambiguous: false })
      else {
        pos.quantity += order.quantity
        pos.ambiguous = true
      }
      continue
    }
    if (!pos || deal.at <= pos.opened.at || deal.quantity > pos.quantity + 1e-8) {
      unmatched.push(`OANDA 成交 ${deal.id} 缺少可配对开仓`)
      open.delete(key)
      continue
    }
    pos.quantity -= deal.quantity
    pos.exits.push(deal)
    if (Math.abs(pos.quantity) > 1e-8) continue
    open.delete(key)
    if (pos.ambiguous || pos.opened.commission === null || pos.exits.some(fill => fill.commission === null)) {
      unmatched.push(`OANDA 成交 ${deal.id} 涉及重叠开仓或缺少佣金，待人工核实`)
      continue
    }

    const executions: TradeExecution[] = [pos.opened, ...pos.exits].map(fill => ({
      id: fill.id, kind: fill.kind, at: fill.at, quantity: fill.quantity, price: fill.price,
      commission: fill.commission, reason: fill.reason,
      ...(fill.kind === 'open' && fill.attachedStopPrice !== undefined ? { attachedStopPrice: fill.attachedStopPrice } : {}),
    }))
    const centsGross = pos.exits.reduce((sum, fill) => sum + toMoneyCents(fill.gross), 0)
    const centsFee = executions.reduce((sum, fill) => sum + toMoneyCents(fill.commission!), 0)
    const centsFinancing = pos.exits.reduce((sum, fill) => sum + (fill.financing === null ? 0 : toMoneyCents(fill.financing)), 0)
    const settlement: TradeSettlement = {
      source: 'oanda', currency: 'USD', symbol: order.symbol,
      net: (centsGross - centsFee + centsFinancing) / 100, gross: centsGross / 100,
      commission: centsFee / 100,
      financing: pos.exits.every(fill => fill.financing === null) ? null : centsFinancing / 100,
      executions,
    }
    if (!isTradeSettlement(settlement)) {
      unmatched.push(`OANDA 成交 ${deal.id} 的费用或结果无法核实`)
      continue
    }
    result.push({
      id: `oanda:${pos.opened.id}`, settlement, side: side === 'buy' ? 'long' : 'short',
      openedAt: pos.opened.at, closedAt: deal.at, quantity: pos.opened.quantity, entry: pos.opened.price,
      exit: pos.exits.reduce((sum, fill) => sum + fill.quantity * fill.price, 0) / pos.opened.quantity,
    })
  }
  for (const pos of open.values()) {
    if (pos.exits.length) unmatched.push(`OANDA 订单 ${pos.opened.id} 尚有数量未平仓，已保留`)
  }
  return { results: result, unmatched }
}

function combinedUtc(value: string | undefined): string {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value ?? '')
  if (!match) return ''
  const at = `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z`
  return isCanonicalIsoInstant(at) ? at : ''
}

export function readBrokerReport(text: string): BrokerReport {
  const rows = readCombinedRows(text)
  const unmatched: string[] = []
  const uncertainSymbols = new Set<string>()
  const orderRows: CsvRecord[] = []
  const dealRows: CsvRecord[] = []
  let assumedUsd = false
  for (const [index, row] of rows.entries()) {
    const type = row['记录类型']
    if (type === '订单历史' && row['状态'] !== '已成交') continue
    const symbol = brokerSymbolKey(row['品种'] ?? '')
    const label = `OANDA 合并报表第 ${index + 2} 行${symbol ? `（${symbol}）` : ''}`
    if (type !== '订单历史' && type !== '仓位历史') {
      unmatched.push(`${label}的记录类型待核实`)
      if (symbol) uncertainSymbols.add(symbol)
      continue
    }
    const fee = row['手续费']?.trim()
    const currencies = ['币种', '佣金币种', '手续费币种'].map(key => row[key]?.trim().toUpperCase()).filter(Boolean)
    if (currencies.some(currency => currency !== 'USD') || (fee && usdCell(fee) !== 0)) {
      unmatched.push(`${label}含非 USD 金额或单列手续费，需人工核实结算`)
      if (symbol) uncertainSymbols.add(symbol)
      continue
    }
    if (type === '订单历史') {
      assumedUsd ||= !row['佣金币种']?.trim() && Boolean(row['佣金']?.trim())
      orderRows.push(row)
    } else {
      assumedUsd ||= !row['币种']?.trim() && Boolean(row['已实现盈亏']?.trim())
      dealRows.push(row)
    }
  }
  const orders = parseOandaOrders(orderRows, unmatched)
  const deals = parseOandaDeals(dealRows, unmatched, uncertainSymbols)
  return { ...pairOandaExecutions(orders, deals, unmatched, uncertainSymbols), assumedUsd }
}

function belongsTo(evidence: BrokerResult, trade: Trade) {
  const existing = trade.settlement
  return trade.side === evidence.side && (!existing || existing.source === evidence.settlement.source) &&
    brokerSymbolKey(existing?.symbol ?? trade.symbol) === brokerSymbolKey(evidence.settlement.symbol)
}

function near(left: string | null, right: string | null): boolean {
  return !!left && !!right && left.includes('T') && right.includes('T') &&
    Math.abs(Date.parse(left) - Date.parse(right)) <= 1000
}

function sameBrokerInstant(recorded: string | null, evidence: string): boolean {
  if (recorded === evidence) return true
  return !!recorded?.includes('T') && Date.parse(recorded) === Date.parse(evidence)
}

function closeIds(result: BrokerResult): string[] {
  return result.settlement.executions.filter(fill => fill.kind === 'close').map(fill => fill.id)
}

function executionKeys(settlement: TradeSettlement | undefined): string[] {
  return settlement?.executions.map(fill => settlement.source + ':' + fill.kind + ':' + fill.id) ?? []
}

export function brokerExecutionOwners(trades: readonly Trade[]): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>()
  for (const trade of trades) {
    if (trade.tradeKind !== 'live' || trade.deletedAt || trade.status === 'missed') continue
    for (const key of executionKeys(trade.settlement)) {
      const ids = owners.get(key) ?? new Set<string>()
      ids.add(trade.id)
      owners.set(key, ids)
    }
  }
  return owners
}

export function brokerResultExecutionKeys(result: BrokerResult): string[] {
  return executionKeys(result.settlement)
}

export function hasCompleteBrokerOpening(result: BrokerResult): boolean {
  const opens = result.settlement.executions.filter(fill => fill.kind === 'open')
  const closes = result.settlement.executions.filter(fill => fill.kind === 'close')
  return result.settlement.source === 'oanda' && result.openedAt !== null &&
    opens.length === 1 && closes.length > 0 && opens[0]!.at === result.openedAt &&
    opens[0]!.price === result.entry && opens[0]!.quantity === result.quantity &&
    closes.every(fill => fill.at > result.openedAt! && fill.at <= result.closedAt) &&
    closes.some(fill => fill.at === result.closedAt) &&
    Math.abs(closes.reduce((total, fill) => total + fill.quantity, 0) - result.quantity) <= 1e-8
}

function independentOpenings(parts: BrokerResult[]): BrokerResult[] | null {
  if (parts.length < 2 || !parts.every(hasCompleteBrokerOpening)) return null
  const ordered = [...parts].sort((a, b) => a.openedAt!.localeCompare(b.openedAt!))
  const keys = ordered.flatMap(brokerResultExecutionKeys)
  if (new Set(keys).size !== keys.length ||
    ordered.some((part, index) => index > 0 && ordered[index - 1]!.closedAt >= part.openedAt!)) return null
  return ordered
}

function candidateSymbol(evidence: BrokerResult, trade: Trade): boolean {
  return belongsTo(evidence, trade) || (!trade.settlement && trade.side === evidence.side &&
    brokerSymbolKey(evidence.settlement.symbol) === 'BTCUSD' && brokerSymbolKey(trade.symbol) === 'BTCUSDT')
}

function exactTrade(evidence: BrokerResult, trade: Trade): boolean {
  return belongsTo(evidence, trade) &&
    ((near(trade.closedAt, evidence.closedAt) && (trade.size === evidence.quantity || trade.entry === evidence.entry)) ||
      (near(trade.openedAt, evidence.openedAt) && trade.size === evidence.quantity))
}

function matchedRow(evidence: BrokerResult, trade: Trade, candidates: Trade[], startHour: number, riskAmount: number | null): ReconciliationRow {
  return { evidence, trade, candidates,
    state: previewBrokerCorrection(trade, evidence, startHour, riskAmount).fields.length ? 'changed' : 'same' }
}

export function reconcileBrokerWeek(
  evidence: readonly BrokerResult[], trades: readonly Trade[], scope: BrokerWeekScope, riskAmount: number | null = null,
): ReconciliationRow[] {
  const dayOf = (time: string) => time.includes('T') ? getTradingDayKey(new Date(time), scope.startHour) : time
  const inWeek = (time: string) => {
    const day = dayOf(time)
    return day >= scope.weekStart && day <= scope.weekEnd
  }
  const own = trades.filter(trade => trade.tradeKind === 'live' && trade.liveStageId === scope.stageId &&
    !trade.deletedAt && trade.status !== 'missed')
  const remaining = new Set(evidence.filter(row => inWeek(row.closedAt)))
  const results: ReconciliationRow[] = []
  const taken = new Set<string>()
  const owners = brokerExecutionOwners(trades)
  const isClaimed = (row: BrokerResult, byOtherThan?: string) => brokerResultExecutionKeys(row).some(
    key => [...(owners.get(key) ?? [])].some(id => id !== byOtherThan),
  )

  for (const trade of own) {
    const known = trade.settlement?.executions.filter(fill => fill.kind === 'close').map(fill => fill.id) ?? []
    if (!known.length) continue
    const group = [...remaining].filter(item => belongsTo(item, trade) && !isClaimed(item, trade.id) &&
      closeIds(item).length && closeIds(item).every(id => known.includes(id)))
    const ids = group.flatMap(closeIds)
    if (ids.length !== known.length || new Set(ids).size !== known.length) continue
    const parts = independentOpenings(group)
    const recordedOpenKeys = executionKeys(trade.settlement).filter(key => key.startsWith('oanda:open:'))
    if (group.length > 1 && (!parts || !recordedOpenKeys.every(key => parts.some(item =>
      brokerResultExecutionKeys(item).includes(key))))) continue
    taken.add(trade.id)
    group.forEach(item => remaining.delete(item))
    results.push(parts ? { state: 'split', trade, parts } : matchedRow(group[0]!, trade, [], scope.startHour, riskAmount))
  }

  // For a legacy combined trade, both boundary timestamps and the total must corroborate the group.
  const possibleSplits = own.flatMap(trade => {
    if (trade.settlement || taken.has(trade.id) || !trade.closedAt || !isExecutedClosed(trade.status) ||
      trade.pnl === null || (trade.cashCurrency !== undefined && trade.cashCurrency !== 'USD')) return []
    const start = Date.parse(trade.openedAt)
    const end = Date.parse(trade.closedAt)
    if (!Number.isFinite(start) || !Number.isFinite(end) || !trade.openedAt.includes('T') || !trade.closedAt.includes('T')) return []
    const parts = independentOpenings([...remaining].filter(row => !isClaimed(row) && candidateSymbol(row, trade) &&
      row.openedAt !== null && Date.parse(row.openedAt) >= start - 1000 && Date.parse(row.closedAt) <= end + 1000))
    if (!parts || !near(trade.openedAt, parts[0]!.openedAt) || !near(trade.closedAt, parts.at(-1)!.closedAt)) return []
    const amount = toMoneyCents(trade.pnl)
    const valueMatches = (field: 'net' | 'gross') => parts.every(row => row.settlement[field] !== null) &&
      parts.reduce((sum, row) => sum + toMoneyCents(row.settlement[field]!), 0) === amount
    const size = parts.reduce((sum, row) => sum + row.quantity, 0)
    const qualified = (valueMatches('net') || valueMatches('gross')) &&
      (trade.size === 0 || Math.abs(trade.size - size) <= 1e-8) &&
      (trade.entry === 0 || trade.entry === parts[0]!.entry) &&
      !parts.some(row => own.some(other => other.id !== trade.id && !taken.has(other.id) && exactTrade(row, other)))
    return [{ trade, parts, qualified }]
  })
  const ambiguousParts = new Set<BrokerResult>()
  for (const candidate of possibleSplits) {
    const { trade, parts, qualified } = candidate
    if (!qualified || possibleSplits.some(other => other !== candidate && other.parts.some(row => parts.includes(row)))) {
      parts.forEach(row => ambiguousParts.add(row))
      continue
    }
    taken.add(trade.id)
    parts.forEach(row => remaining.delete(row))
    results.push({ state: 'split', trade, parts })
  }

  const possible = [...remaining].map(row => {
    const blocked = isClaimed(row) || ambiguousParts.has(row)
    const candidates = blocked ? [] : own.filter(trade => !taken.has(trade.id) &&
      !trade.settlement?.executions.length && candidateSymbol(row, trade) &&
      ((trade.closedAt && inWeek(trade.closedAt)) || inWeek(trade.openedAt)))
    return { row, blocked, candidates, exact: candidates.filter(trade => exactTrade(row, trade)) }
  })
  for (const { row, blocked, candidates, exact } of possible) {
    const chosen = exact.length === 1 && possible.filter(item => item.exact.some(trade => trade.id === exact[0]!.id)).length === 1
      ? exact[0]! : null
    if (chosen) taken.add(chosen.id)
    results.push(chosen ? matchedRow(row, chosen, candidates, scope.startHour, riskAmount) :
      { evidence: row, trade: null, candidates, blocked, state: 'unmatched' })
  }
  return results.map(row => {
    if (row.state === 'same' || row.state === 'changed') {
      return { ...row, candidates: row.candidates.filter(trade => trade.id !== row.trade.id && !taken.has(trade.id)) }
    }
    if (row.state !== 'unmatched' || row.blocked) return row
    const candidates = row.candidates.filter(trade => !taken.has(trade.id))
    return { ...row, candidates, state: candidates.length ? 'unmatched' : 'missing' }
  })
}

function brokerOpeningFields(trade: Trade, evidence: BrokerResult, executions: TradeExecution[]): Partial<Trade> {
  if (!hasCompleteBrokerOpening(evidence)) return {}
  const patch: Partial<Trade> = {}
  if (!getTradeSessionMeta(trade)) patch.session = brokerSession(evidence.openedAt)
  const opening = executions.find(fill => fill.kind === 'open')
  const stop = opening?.attachedStopPrice
  // 平仓价可能包含滑点。只认同一笔开仓附带的止损，保留手动移动过的止损及距离。
  if (!opening || !stop || stop <= 0 || opening.price <= 0 || trade.side !== evidence.side ||
    (trade.initialStopLoss ?? trade.stopLoss ?? stop) !== stop) return patch
  const delta = plannedPriceDistance(trade.side, opening.price, stop)
  if (!delta) return patch
  if (trade.initialStopLoss == null) patch.initialStopLoss = stop
  if (trade.stopLoss == null) patch.stopLoss = stop
  const field = stopDistanceField(trade.symbol)
  const value = stopDistanceValue(trade.symbol, delta)
  if (value !== null && trade[field] == null && trade.initialStopTicks == null) patch[field] = value
  return patch
}

export function applyBrokerResult(trade: Trade, evidence: BrokerResult, startHour: number, riskAmount: number | null = null): Trade {
  const existing = migrateLegacySettlement(trade)
  const statement = evidence.settlement
  const previous = existing.settlement
  const executions = statement.source === 'oanda' && previous?.source === statement.source &&
    brokerSymbolKey(previous.symbol) === brokerSymbolKey(statement.symbol) ? statement.executions.map(fill => {
      if (fill.kind !== 'open' || fill.attachedStopPrice !== undefined) return fill
      const retained = previous.executions.find(old => old.kind === 'open' && old.id === fill.id &&
        old.at === fill.at && old.price === fill.price && old.quantity === fill.quantity)
      return retained?.attachedStopPrice === undefined ? fill : { ...fill, attachedStopPrice: retained.attachedStopPrice }
    }) : statement.executions
  const pnl = statement.net
  const automaticR = resultRFromOpeningRisk({ ...trade, cashCurrency: statement.currency }, pnl)
  const existingR = pnl === trade.pnl && (trade.cashCurrency === undefined || trade.cashCurrency === statement.currency) ? trade.rMultiple : null
  const policyR = statement.currency === 'USD' ? resultRFromRiskAmount(pnl, riskAmount) : null
  const r = automaticR ?? policyR ?? existingR
  return {
    ...existing,
    ...brokerOpeningFields(existing, evidence, executions),
    settlement: executions === statement.executions ? statement : { ...statement, executions },
    pnl, rMultiple: r, resultSource: r === null ? 'pnl' : 'imported', cashCurrency: statement.currency,
    status: isExecutedClosed(trade.status) && trade.status === 'breakeven' ? 'breakeven' : pnlToStatus(pnl),
    openedAt: evidence.openedAt ?? trade.openedAt,
    closedAt: evidence.closedAt, closedTradingDayKey: getTradingDayKey(new Date(evidence.closedAt), startHour),
  }
}

const settlementFields = ['commission', 'gross', 'financing'] as const
const tradeFields = ['session', 'stopLoss', 'initialStopLoss', 'stopLossPips', 'stopLossPoints', 'rMultiple', 'status', 'closedTradingDayKey', 'reviewStatus'] as const
export type BrokerCorrectionField = (typeof settlementFields)[number] | (typeof tradeFields)[number] |
  'pnl' | 'cashCurrency' | 'openedAt' | 'closedAt' | 'settlement' | 'executions'

const executionFields = ['at', 'quantity', 'price', 'commission', 'attachedStopPrice', 'reason'] as const
export type BrokerExecutionField = (typeof executionFields)[number]
type ExecutionValue = string | number | null
export interface BrokerExecutionChange {
  action: 'added' | 'updated' | 'removed'
  execution: Pick<TradeExecution, 'id' | 'kind'>
  fields: { field: BrokerExecutionField; before: ExecutionValue; after: ExecutionValue }[]
}

function executionFieldValue(fill: TradeExecution | null, field: BrokerExecutionField): ExecutionValue {
  if (!fill) return null
  if (field === 'reason') return fill.kind === 'close' ? tradeExecutionLabel(fill) : null
  return fill[field] ?? null
}

function compareExecutionFields(before: TradeExecution | null, after: TradeExecution | null): BrokerExecutionChange['fields'] {
  return executionFields.flatMap(field => {
    const current = executionFieldValue(before, field)
    const next = executionFieldValue(after, field)
    const same = field === 'at' && before && after ? sameBrokerInstant(before.at, after.at) : current === next
    return same ? [] : [{ field, before: current, after: next }]
  })
}

export function previewBrokerCorrection(trade: Trade, evidence: BrokerResult, startHour: number, riskAmount: number | null = null) {
  const after = projectTradeUpsert(trade, applyBrokerResult(trade, evidence, startHour, riskAmount), startHour)
  const previous = trade.settlement
  const settlement = after.settlement ?? evidence.settlement
  const fields: BrokerCorrectionField[] = []
  if (trade.pnl !== after.pnl) fields.push('pnl')
  else if (trade.cashCurrency !== after.cashCurrency) fields.push('cashCurrency')
  for (const field of settlementFields) {
    if ((previous?.[field] ?? null) !== (settlement[field] ?? null)) fields.push(field)
  }
  if (!sameBrokerInstant(trade.openedAt, after.openedAt)) fields.push('openedAt')
  if (after.closedAt && !sameBrokerInstant(trade.closedAt, after.closedAt)) fields.push('closedAt')
  for (const field of tradeFields) {
    if (trade[field] !== after[field]) fields.push(field)
  }
  if (!previous || previous.source !== settlement.source || previous.symbol !== settlement.symbol ||
    (previous.net !== settlement.net && trade.pnl === after.pnl)) {
    fields.push('settlement')
  }

  const keyOf = (fill: TradeExecution) => fill.kind + ':' + fill.id
  const oldFills = new Map(previous?.executions.map(fill => [keyOf(fill), fill]))
  const executionChanges: BrokerExecutionChange[] = []
  for (const fill of settlement.executions) {
    const old = oldFills.get(keyOf(fill)) ?? null
    const changes = compareExecutionFields(old, fill)
    if (changes.length) executionChanges.push({ action: old ? 'updated' : 'added', execution: { id: fill.id, kind: fill.kind }, fields: changes })
    oldFills.delete(keyOf(fill))
  }
  for (const fill of oldFills.values()) {
    executionChanges.push({ action: 'removed', execution: { id: fill.id, kind: fill.kind }, fields: compareExecutionFields(fill, null) })
  }
  if (executionChanges.length) fields.push('executions')
  return { after, fields, executionChanges }
}
