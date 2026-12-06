import type { Trade } from '@/data/trades'
import { resolveTradeCashCurrencyFact } from '@/lib/cashCurrency'
import { fmtMoney, fmtR } from '@/lib/format'
import { ticksToStopPips } from '@/lib/stopDistance'
import { brokerSymbolKey } from '@/lib/tradeSettlement'
import { resolveTradeTruth } from '@/lib/tradeTruth'
import type { LegacyCashCurrencyAssumption } from '@/storage/types'
import type { ReviewAnswer } from './contracts'
import type { AssistantContext } from './conversationEvidence'
import { plannedStopDistance, tradePriceEvidence, tradingViewStopEvidence } from './priceEvidence'
import { formatPositionQuantity, positionMetric, tradePositionEvidence, type PositionMetric } from './positionEvidence'

const quotePattern = /(USDT|USDC|USD|JPY|EUR|GBP|CAD|AUD|NZD|CHF)$/
const currencies = /^(USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|USDT|USDC)$/
const namedSymbols: Record<string, string> = {
  比特币: 'BTC', 以太坊: 'ETH', 黄金: 'XAU', 白银: 'XAG', 原油: 'USOIL',
  纳指: 'NAS100', 标普: 'SPX500', 道指: 'US30',
  欧元兑美元: 'EURUSD', 欧美: 'EURUSD', 英镑兑美元: 'GBPUSD', 镑美: 'GBPUSD',
  美元兑日元: 'USDJPY', 美日: 'USDJPY', 英镑兑日元: 'GBPJPY', 镑日: 'GBPJPY',
  澳元兑美元: 'AUDUSD', 澳美: 'AUDUSD', 美元兑加元: 'USDCAD', 美加: 'USDCAD',
  美元兑瑞郎: 'USDCHF', 美瑞: 'USDCHF', 纽元兑美元: 'NZDUSD', 纽美: 'NZDUSD',
}

export function questionSymbols(question: string, symbols: readonly string[], preferred: readonly string[] = []): string[] {
  const words = new Set((question.normalize('NFKC').toUpperCase().match(/[A-Z0-9][A-Z0-9./_:-]*/g) ?? [])
    .filter(word => !/^(?:TRD|CAS|BT|BKT)-\d+/.test(word)).map(word => brokerSymbolKey(word.replace(/[.:]+$/, ''))))
  for (const [name, alias] of Object.entries(namedSymbols)) {
    if (question.includes(name)) words.add(alias)
  }
  const catalog = symbols.map(name => ({ name, key: brokerSymbolKey(name) }))
  const matches = new Set<string>()
  for (const token of words) {
    const exact = catalog.filter(item => item.key === token)
    const resolved = exact.length ? exact : catalog.filter(item => !currencies.test(token) &&
      quotePattern.test(item.key) && item.key.replace(quotePattern, '') === token)
    const inPeriod = resolved.filter(item => preferred.includes(item.name))
    const selected = inPeriod.length ? inPeriod : resolved
    selected.forEach(item => matches.add(item.name))
    // A fully specified pair with no journal history is still an explicit scope.
    if (!selected.length && !currencies.test(token) && /^[A-Z0-9]{2,12}$/.test(token) && quotePattern.test(token)) matches.add(token)
  }
  return [...matches]
}

export type WeeklyAverageMetric = 'stop' | 'plannedStop' | 'netUsd' | 'r' | 'commission' | 'riskUsd' | PositionMetric
const averageCue = /平均|均值|均下来|(?:一笔|每笔|逐笔).{0,8}(?:平均|通常|一般)|(?:大概|通常|一般).{0,8}(?:几|多少)/
const stopMetric = /止损.*(?:点|价差|距离|幅度|多远|宽|ticks?)|(?:多少|几(?:个)?).{0,4}(?:点|pips?|ticks?)|(?:平均|均值)(?:的)?(?:实际|计划|初始)?止损\s*(?:是多少|多少|多大|[？?]|$)/i

export function weeklyAverageMetric(question: string): WeeklyAverageMetric | undefined {
  if (!averageCue.test(question) || /为什么|为何|多少合适|应该|建议|怎么设|如何设|这笔|该笔|这单/.test(question)) return undefined
  const quantity = positionMetric(question)
  if (quantity) return quantity
  if (/止损/.test(question) && stopMetric.test(question)) return /计划|初始|预设/.test(question) ? 'plannedStop' : 'stop'
  const cash = /净盈亏|盈亏|净亏损|净盈利/.test(question)
  const r = /平均\s*(?:每笔\s*)?R\b|R\s*(?:值)?\s*(?:均值|平均)/i.test(question)
  const commission = /佣金|手续费/.test(question)
  const risk = /(?:计划|开仓|初始)风险(?:金额)?/.test(question) && !/仓位|手数/.test(question)
  if (Number(cash) + Number(r) + Number(commission) + Number(risk) !== 1) return undefined
  return cash ? 'netUsd' : r ? 'r' : risk ? 'riskUsd' : 'commission'
}

interface AverageSample {
  ref: string
  value: number
}

export interface WeeklyAverageGroup {
  label: string
  sourceLabel?: string
  unit: string
  total: number
  samples: AverageSample[]
}

export interface WeeklyAverage {
  metric: WeeklyAverageMetric
  groups: WeeklyAverageGroup[]
}

const titles: Record<WeeklyAverageMetric, string> = {
  stop: '平均实际止损距离', plannedStop: '平均计划止损距离', netUsd: '平均净盈亏', r: '平均 R', commission: '平均佣金',
  recordedSize: '平均登记仓位', openedSize: '平均券商开仓数量', riskUsd: '平均开仓计划风险',
}

function measured(trade: Trade, metric: WeeklyAverageMetric, legacyCurrency: LegacyCashCurrencyAssumption | null | undefined) {
  if (metric === 'stop' || metric === 'plannedStop') {
    const prices = tradePriceEvidence(trade)
    const ticks = tradingViewStopEvidence(trade.symbol, prices, trade.side)
    if (ticks) return { unit: 'ticks', value: metric === 'stop' ? ticks.actual : ticks.planned }
    const symbol = brokerSymbolKey(trade.settlement?.symbol ?? trade.symbol)
    const quote = symbol.match(quotePattern)?.[0]
    const unit = quote ? `${quote} 报价价差` : '报价价差'
    if (prices.quoteStopPoints) {
      return { unit: quote ? `${quote} 报价点` : '报价点',
        value: metric === 'stop' ? prices.quoteStopPoints.actual : prices.quoteStopPoints.planned ?? plannedStopDistance(prices, trade.side) }
    }
    if (metric === 'stop') {
      return { unit: prices.actualStopPips === null ? unit : 'pips', value: prices.actualStopPips ?? prices.actualStopDistance }
    }
    return { unit: prices.plannedStopPips == null ? unit : 'pips', value: prices.plannedStopPips ?? plannedStopDistance(prices, trade.side) }
  }
  if (metric === 'commission') return { unit: 'USD', value: trade.settlement?.commission ?? null }
  if (metric === 'riskUsd') return { unit: 'USD', value: trade.openingRisk?.confirmedAt ? trade.openingRisk.amountUsd : null }
  if (metric === 'recordedSize' || metric === 'openedSize') {
    const { recorded, opened } = tradePositionEvidence(trade)
    return { unit: '', value: metric === 'recordedSize' ? recorded : opened }
  }
  const result = resolveTradeTruth(trade)
  if (!result.isResultComplete || result.hasConflict) return { unit: '', value: null }
  if (metric === 'r') return { unit: 'R', value: trade.rMultiple }
  return { unit: 'USD', value: resolveTradeCashCurrencyFact(trade, legacyCurrency).isUsdEligible ? trade.pnl : null }
}

export function summarizeWeeklyAverage(
  trades: Trade[], metric: WeeklyAverageMetric, symbols: string[], requestedRefs: ReadonlySet<string>,
  legacyCurrency?: LegacyCashCurrencyAssumption | null,
): WeeklyAverage {
  const selected = trades.filter(trade => (!requestedRefs.size || requestedRefs.has(trade.ref.toUpperCase())) &&
    (!symbols.length || symbols.includes(trade.symbol)))
  const groups = new Map<string, WeeklyAverageGroup>()
  const quoteMetric = metric === 'stop' || metric === 'plannedStop'
  const position = metric === 'recordedSize' || metric === 'openedSize'
  for (const trade of selected) {
    const label = quoteMetric || position || symbols.length > 1 ? trade.symbol : symbols[0] ?? ''
    const settlement = trade.settlement
    const brokerSymbol = settlement ? brokerSymbolKey(settlement.symbol) : ''
    const sourceLabel = position ? settlement
      ? `${settlement.source === 'oanda' ? 'OANDA' : 'cTrader'} ${brokerSymbol}` : '未关联券商账单' : undefined
    const key = metric === 'stop' ? `${label}:${brokerSymbol || brokerSymbolKey(trade.symbol)}` : `${label}:${sourceLabel ?? ''}`
    const group = groups.get(key) ?? { label, sourceLabel, unit: '', total: 0, samples: [] }
    const { unit, value } = measured(trade, metric, legacyCurrency)
    group.total++
    if (value !== null && Number.isFinite(value)) {
      group.unit = unit
      group.samples.push({ ref: trade.ref, value })
    }
    groups.set(key, group)
  }
  return { metric, groups: [...groups.values()] }
}

export function weeklyAverageAnswer(context: AssistantContext, question = ''): ReviewAnswer | undefined {
  const summary = context.weeklyAverage
  if (!summary) return undefined
  const { metric, groups } = summary
  const title = titles[metric]
  const aliases = new Map(context.records.map(row => [row.displayRef, row.ref]))
  if (!groups.length) return { blocks: [{ title, text: '当前范围没有可纳入统计的已平仓交易。', evidence: [] }], actions: [] }
  return {
    blocks: groups.map(group => {
      const { label, total, samples, unit, sourceLabel } = group
      const heading = label ? `${label} ${title}` : title
      const source = sourceLabel ? `${sourceLabel} · ` : ''
      if (!samples.length) return { title: heading, text: `${source}${total} 笔已平仓交易里没有可核对的样本。`, evidence: [] }
      const mean = samples.reduce((sum, sample) => sum + sample.value, 0) / samples.length
      const formatted = (value: number) => {
        if (metric === 'r') return fmtR(value)
        if (metric === 'netUsd') return fmtMoney(value, 'USD')
        if (metric === 'commission' || metric === 'riskUsd') return fmtMoney(value, 'USD').replace(/^\+/, '')
        if (!unit) return formatPositionQuantity(value)
        if (unit === 'ticks' && /pips?\b/i.test(question) && !/trading\s*view|ticks?\b/i.test(question)) {
          const pips = ticksToStopPips(label, value)
          if (pips !== null) return `${pips.toLocaleString('en-US', { maximumFractionDigits: 8 })} pips`
        }
        return `${value.toLocaleString('en-US', { maximumFractionDigits: /报价(?:价差|点)$/.test(unit) && value >= 1 ? 2 : 8 })} ${unit}`
      }
      const basis = metric === 'stop' ? '按券商标记的止损平仓与开仓成交价之差计算，每笔等权。'
        : metric === 'plannedStop' ? '按可核对的登记入场价与止损价计算。缺价或止损字段待核对的记录未计入。'
        : metric === 'recordedSize' ? '取 Atlas 仓位栏的登记数量，每笔等权。'
        : metric === 'openedSize' ? '每笔先合计券商开仓成交数量，再按笔平均。'
        : metric === 'riskUsd' ? '取开仓时已确认的计划风险金额。' : ''
      const cash = metric === 'netUsd' || metric === 'commission' || metric === 'riskUsd'
      const shown = samples.slice(0, 4).map(sample =>
        cash ? sample.ref : `${sample.ref} ${formatted(sample.value)}`).join('、')
      const details = sourceLabel ? '' : `\n\n${shown}${samples.length > 4 ? ' 等' : ''}。`
      return {
        title: heading,
        text: `${source}${cash ? '' : `**${formatted(mean)}**，`}计入 ${samples.length} / ${total} 笔已平仓交易。${basis}${details}`,
        ...(cash ? { facts: [{ label: title, value: formatted(mean), private: true }] } : {}),
        evidence: samples.flatMap(sample => {
          const ref = aliases.get(sample.ref)
          return ref ? [ref] : []
        }),
      }
    }), actions: [],
    followUps: metric === 'stop' ? ['那计划止损的呢？', '那上周呢？']
      : metric === 'plannedStop' ? ['那实际止损的呢？', '那上周呢？']
      : metric === 'recordedSize' ? ['那实际成交的呢？', '那上周呢？']
      : metric === 'openedSize' ? ['那登记仓位的呢？', '那上周呢？'] : undefined,
  }
}
