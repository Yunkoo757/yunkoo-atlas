import type { Trade, TradeExecution, TradeSettlement, TradeSide } from '@/data/trades'
import { parseCsv, type CsvParseResult } from '@/lib/csvImport'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { toMoneyCents } from '@/lib/money'
import { getTradingDayKey } from '@/lib/periods'
import { pnlToStatus } from '@/lib/tradeCalc'
import { isExecutedClosed } from '@/lib/tradeStatus'
import { brokerSymbolKey, isTradeSettlement, migrateLegacySettlement, tradeExecutionLabel } from '@/lib/tradeSettlement'
import { projectTradeUpsert } from '@/lib/tradeUpsert'
import { resultRFromOpeningRisk } from '@/lib/openingRisk'
import { isCalendarDay } from '@/lib/calendarDay'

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
  sources?: TradeSettlement['source'][]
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

export type OandaReportKind = 'oanda-deals' | 'oanda-orders'
type FileTable = { kind: 'ctrader' | OandaReportKind; table: CsvParseResult }
type SelectedBrokerFile = FileTable & { name: string }

export interface BrokerReportSelection {
  files: readonly SelectedBrokerFile[]
  missingOanda: OandaReportKind | null
  report: BrokerReport | null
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

function csvObjects(table: CsvParseResult) {
  return table.rows.map(row => Object.fromEntries(table.headers.map((header, index) => [header, row[index] ?? ''])))
}

function identifyReport(text: string): FileTable {
  const cleaned = text.replace(/^\uFEFF/, '')
  const statementHeader = cleaned.split(/\r?\n/).findIndex(line => line.includes('平仓时间') && line.includes('净盈利 USD'))
  if (statementHeader >= 0) {
    const section = cleaned.split(/\r?\n/).slice(statementHeader).join('\n').split(/^\s*概览\s*$/m)[0]!
    return { kind: 'ctrader', table: parseCsv(section) }
  }
  const table = parseCsv(cleaned)
  const has = (...headers: string[]) => headers.every(header => table.headers.includes(header))
  if (has('商品代码', 'Deal ID', '获利', '单位', '时间', '买/卖', '价格')) return { kind: 'oanda-deals', table }
  if (has('商品代码', '订单编号', '成交均价', '已成交数量', '佣金', '更新时间', '买/卖', '状态')) {
    return { kind: 'oanda-orders', table }
  }
  throw new Error('无法识别报表。请选择 OANDA 订单历史及已平仓交易，或 cTrader 的 USD 结单。')
}

function statementInstant(text: string, offset: string): string | null {
  const match = /^(\d{1,2})\s+(\d{1,2})\s*月\s+(\d{4})\s+(\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?$/.exec(text.trim())
  if (!match) return null
  const [, day, month, year, time, fraction] = match
  const date = `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`
  if (!isCalendarDay(date)) return null
  const stamp = new Date(`${date}T${time}.${(fraction ?? '').padEnd(3, '0')}${offset}`)
  return Number.isNaN(stamp.getTime()) ? null : stamp.toISOString()
}

function parseCTrader(table: CsvParseResult): BrokerReport {
  const timeHeader = table.headers.find(value => value.startsWith('平仓时间'))
  const match = timeHeader?.match(/UTC([+-])(\d{1,2})(?::([0-5]\d))?/)
  if (!match) throw new Error('cTrader 结单缺少平仓时区。请使用带 UTC 偏移的原始导出。')
  const offset = `${match[1]}${match[2]!.padStart(2, '0')}:${match[3] ?? '00'}`
  const results: BrokerResult[] = []
  const unmatched: string[] = []
  for (const [index, row] of csvObjects(table).entries()) {
    if (!row['交易品种']) continue
    const net = usdCell(row['净盈利 USD'])
    const closedAt = statementInstant(row[timeHeader!] ?? '', offset)
    const quantity = numberOf(row['平仓数量']?.replace(/手$/, ''))
    const side = row['开仓方向'] === '买入' ? 'long' : row['开仓方向'] === '卖出' ? 'short' : null
    if (net === null || closedAt === null || quantity === null || quantity <= 0 || !side) {
      unmatched.push(`cTrader 第 ${index + 1} 条记录缺少可核对的平仓信息`)
      continue
    }
    results.push({
      id: `ctrader:${index}:${closedAt}`, closedAt, openedAt: null, quantity, side,
      entry: numberOf(row['建仓价']), exit: numberOf(row['平仓价格']),
      settlement: { source: 'ctrader', symbol: row['交易品种'], currency: 'USD', net, gross: null, commission: null, executions: [] },
    })
  }
  return { results, unmatched }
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

function parseOandaOrders(table: CsvParseResult, unmatched: string[]): OandaOrder[] {
  const orders: OandaOrder[] = []
  const ids = new Set<string>()
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const row of csvObjects(table)) {
    if (row['状态'] !== '已成交') continue
    const id = row['订单编号'] ?? ''
    if (seen.has(id)) duplicates.add(id)
    seen.add(id)
    const quantity = numberOf(row['已成交数量'])
    const price = numberOf(row['成交均价'])
    const signedSide = row['买/卖'] === '买入' ? 'buy' : row['买/卖'] === '卖出' ? 'sell' : null
    const at = (row['更新时间'] ?? '').replace(' ', 'T') + '.000Z'
    if (!id || ids.has(id) || !row['商品代码'] || !signedSide || !isCanonicalIsoInstant(at) || !quantity || quantity < 0 || price === null) {
      unmatched.push(`OANDA 订单 ${id || '无编号'} 缺少可核对的成交信息`)
      continue
    }
    ids.add(id)
    const fee = usdCell(row['佣金'])
    const stop = numberOf(row['止损价格'])
    const attachedStopPrice = stop !== null && stop !== 0 && (signedSide === 'buy' ? stop < price : stop > price) ? stop : undefined
    orders.push({ symbol: row['商品代码'], id, quantity, price, at, signedSide, kind: 'open', commission: fee === null ? null : -fee,
      ...(attachedStopPrice !== undefined ? { attachedStopPrice } : {}) })
  }
  for (const order of orders) if (duplicates.has(order.id)) delete order.attachedStopPrice
  return orders
}

/** For older reconciled records the opening order can be recovered independently of the close report. */
export function readOandaOpeningOrders(text: string): OandaOpeningOrder[] {
  const { kind, table } = identifyReport(text)
  if (kind !== 'oanda-orders' || !table.headers.includes('止损价格')) {
    throw new Error('请选择含「止损价格」列的 OANDA 订单历史 CSV。')
  }
  return parseOandaOrders(table, []).flatMap(order => order.attachedStopPrice === undefined ? [] : [{
    id: order.id, symbol: order.symbol, signedSide: order.signedSide, price: order.price, quantity: order.quantity,
    at: order.at, attachedStopPrice: order.attachedStopPrice,
  }])
}

function parseOandaDeals(table: CsvParseResult, unmatched: string[]): OandaDeal[] {
  const deals: OandaDeal[] = []
  const ids = new Set<string>()
  for (const row of csvObjects(table)) {
    const id = row['Deal ID'] ?? ''
    const quantity = numberOf(row['单位'])
    const price = numberOf(row['价格'])
    const gross = usdCell(row['获利'])
    const openedSide = row['买/卖']?.toLowerCase()
    const ms = Date.parse(row['时间'] ?? '')
    const financing = usdCell(row['融资'])
    if (!id || ids.has(id) || !row['商品代码'] || (openedSide !== 'buy' && openedSide !== 'sell') ||
      !Number.isFinite(ms) || !quantity || quantity < 0 || price === null || gross === null ||
      (row['融资']?.trim() && financing === null)) {
      unmatched.push(`OANDA 成交 ${id || '无编号'} 缺少可核对的平仓结果`)
      continue
    }
    ids.add(id)
    deals.push({
      symbol: row['商品代码'], id, quantity, price, openedSide, kind: 'close',
      commission: null, at: new Date(ms).toISOString(), gross, financing, reason: row['原因'],
    })
  }
  return deals
}

function parseOanda(ordersTable: CsvParseResult, dealsTable: CsvParseResult): BrokerReport {
  const unmatched: string[] = []
  const result: BrokerResult[] = []
  const orders = parseOandaOrders(ordersTable, unmatched)
  const deals = parseOandaDeals(dealsTable, unmatched)
  const closeByOrder = new Map<string, OandaDeal>()
  const uncertainSymbols = new Set<string>()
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

function readBrokerTables(tables: readonly FileTable[]): BrokerReport {
  const statements = tables.filter(item => item.kind === 'ctrader')
  const dealFiles = tables.filter(item => item.kind === 'oanda-deals')
  const orderFiles = tables.filter(item => item.kind === 'oanda-orders')
  if (statements.length > 1 || dealFiles.length > 1 || orderFiles.length > 1) throw new Error('同一来源请每次核对一组报表。')
  if (dealFiles.length !== orderFiles.length) throw new Error('还缺少一份 OANDA 报表，请选齐已平仓交易和订单历史。')
  const reports = statements.map(item => parseCTrader(item.table))
  if (dealFiles[0] && orderFiles[0]) reports.push(parseOanda(orderFiles[0].table, dealFiles[0].table))
  return {
    results: reports.flatMap(report => report.results),
    unmatched: reports.flatMap(report => report.unmatched),
    sources: [...(statements.length ? ['ctrader'] as const : []), ...(dealFiles.length ? ['oanda'] as const : [])],
  }
}

export function readBrokerReports(texts: readonly string[]): BrokerReport {
  return readBrokerTables(texts.map(identifyReport))
}

export function appendBrokerReportFiles(
  previous: readonly SelectedBrokerFile[],
  additions: readonly { name: string; text: string }[],
): BrokerReportSelection {
  const incoming = additions.map(({ name, text }) => ({ ...identifyReport(text), name }))
  const kinds = new Set(incoming.map(file => file.kind))
  if (kinds.size !== incoming.length) throw new Error('一次请选择同类型的一份报表。')
  const files = [...previous.filter(file => !kinds.has(file.kind)), ...incoming]
  const hasDeals = files.some(file => file.kind === 'oanda-deals')
  const hasOrders = files.some(file => file.kind === 'oanda-orders')
  const missingOanda = hasDeals === hasOrders ? null : hasDeals ? 'oanda-orders' : 'oanda-deals'
  return { files, missingOanda, report: files.length && !missingOanda ? readBrokerTables(files) : null }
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

function matchedRow(evidence: BrokerResult, trade: Trade, candidates: Trade[], startHour: number): ReconciliationRow {
  return { evidence, trade, candidates,
    state: previewBrokerCorrection(trade, evidence, startHour).fields.length ? 'changed' : 'same' }
}

export function reconcileBrokerWeek(
  evidence: readonly BrokerResult[], trades: readonly Trade[], scope: BrokerWeekScope,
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
    results.push(parts ? { state: 'split', trade, parts } : matchedRow(group[0]!, trade, [], scope.startHour))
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
    results.push(chosen ? matchedRow(row, chosen, candidates, scope.startHour) :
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

export function applyBrokerResult(trade: Trade, evidence: BrokerResult, startHour: number): Trade {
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
  const r = automaticR ?? existingR
  return {
    ...existing,
    settlement: executions === statement.executions ? statement : { ...statement, executions },
    pnl, rMultiple: r, resultSource: r === null ? 'pnl' : 'imported', cashCurrency: statement.currency,
    status: isExecutedClosed(trade.status) && trade.status === 'breakeven' ? 'breakeven' : pnlToStatus(pnl),
    openedAt: evidence.openedAt ?? trade.openedAt,
    closedAt: evidence.closedAt, closedTradingDayKey: getTradingDayKey(new Date(evidence.closedAt), startHour),
  }
}

const settlementFields = ['commission', 'gross', 'financing'] as const
const tradeFields = ['rMultiple', 'status', 'closedTradingDayKey', 'reviewStatus'] as const
export type BrokerCorrectionField = (typeof settlementFields)[number] | (typeof tradeFields)[number] |
  'pnl' | 'cashCurrency' | 'openedAt' | 'closedAt' | 'settlement' | 'executions'

export function previewBrokerCorrection(trade: Trade, evidence: BrokerResult, startHour: number) {
  const after = projectTradeUpsert(trade, applyBrokerResult(trade, evidence, startHour), startHour)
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
  const changes = { added: 0, updated: 0, removed: 0 }
  for (const fill of settlement.executions) {
    const old = oldFills.get(keyOf(fill))
    if (!old) changes.added += 1
    else if (!sameBrokerInstant(old.at, fill.at) || old.quantity !== fill.quantity || old.price !== fill.price ||
      old.commission !== fill.commission || old.attachedStopPrice !== fill.attachedStopPrice ||
      tradeExecutionLabel(old) !== tradeExecutionLabel(fill)) changes.updated += 1
    oldFills.delete(keyOf(fill))
  }
  changes.removed = oldFills.size
  if (changes.added || changes.updated || changes.removed) fields.push('executions')
  return { after, fields, executions: changes }
}
