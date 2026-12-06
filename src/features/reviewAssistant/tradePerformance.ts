import type { Trade } from '@/data/trades'
import { buildWeeklyReviewMetrics, type WeeklyReviewTradeSelection } from '@/data/weeklyReviews'
import { fmtMoney, fmtR } from '@/lib/format'
import { assistantSession, type AssistantFacets } from './assistantFacets'
import type { ReviewAnswer } from './contracts'
import type { AssistantContext } from './conversationEvidence'

type PerformanceMetric = 'winRate' | 'netUsd' | 'averageR'
type Dimension = 'strategy' | 'session' | 'symbol' | 'overall'

export interface PerformanceRequest {
  metrics: PerformanceMetric[]
  dimension: Dimension
  order?: 'highest' | 'lowest'
}

const metricLabels: Record<PerformanceMetric, string> = { winRate: '胜率', netUsd: '净盈亏', averageR: '平均 R' }
const dimensionLabels: Record<Dimension, string> = { strategy: '策略', session: '交易时段', symbol: '品种', overall: '' }

export function performanceRequest(question: string, facets: AssistantFacets, previous?: PerformanceRequest): PerformanceRequest | undefined {
  if (/为什么|为何|原因|建议|应该|如何提升|怎样提高|哪(?:一|几)?笔.{0,10}(?:最大|最高|最多)|最大.{0,4}(?:盈利|亏损)/.test(question)) return undefined
  const metrics: PerformanceMetric[] = []
  if (/胜率|赢率|获胜率|胜出率/.test(question)) metrics.push('winRate')
  if (/净盈亏|净盈利|净亏损|净利润|净赚|净亏|总盈亏|总盈利|赚了多少|亏了多少|盈亏(?:合计|是多少|多少|怎么样|如何|咋样|呢)/.test(question) &&
    !/平均(?:每笔)?净盈亏|净盈亏(?:的)?均值/.test(question)) metrics.push('netUsd')
  if (/平均\s*R\b|R\s*(?:值|倍数)?\s*(?:均值|平均)|每笔\s*R\s*(?:的)?(?:均值|平均)/i.test(question)) metrics.push('averageR')
  if (!metrics.length && previous && /^(?:那(?:么)?|再|换成|改成|改为)?(?:按|分)(?:交易)?(?:策略|时段|盘别|品种)(?:分组|拆开|统计|比较|看)?(?:呢)?[？?。]?$/u.test(question)) {
    metrics.push(...previous.metrics)
  }
  if (!metrics.length) return undefined
  const order = /最低|垫底/.test(question) ? 'lowest' : /最高|排名|第一|最好/.test(question) ? 'highest' : undefined
  let dimension: Dimension = 'overall'
  if (/(?:各|各个|哪个|按|分|每个)(?:交易)?(?:时段|盘别)|时段(?:对比|排名)/.test(question)) dimension = 'session'
  else if (/(?:各|各个|哪个|按|分|每个)品种|品种(?:对比|排名)/.test(question)) dimension = 'symbol'
  else if (/(?:各|各个|哪个|哪种|按|分|每个)(?:个)?策略|几个策略|策略(?:对比|排名)/.test(question)) dimension = 'strategy'
  else if (facets.strategyIds.length) dimension = 'strategy'
  else if (facets.sessions.length || /时段|盘别/.test(question)) dimension = 'session'
  else if (/策略/.test(question)) dimension = 'strategy'
  else if (previous && previous.dimension !== 'overall') dimension = previous.dimension
  else if (order) dimension = 'symbol'
  return { metrics, dimension, order }
}

interface PerformanceGroup {
  label: string
  stats: ReturnType<typeof buildWeeklyReviewMetrics>
  refs: string[]
}

export interface PerformanceReport {
  request: PerformanceRequest
  groups: PerformanceGroup[]
  missed: number
}

export function buildPerformanceReport(
  selection: WeeklyReviewTradeSelection, missed: number, request: PerformanceRequest, facets: AssistantFacets,
  requested: ReadonlySet<string>, strategyNames: ReadonlyMap<string, string>,
): PerformanceReport {
  const grouped = new Map<string, { label: string; trades: Trade[] }>()
  const labelOf = (key: string) => request.dimension === 'strategy' ? strategyNames.get(key) ?? '未分类' : key
  for (const trade of selection.trades) {
    if (requested.size && !requested.has(trade.ref.toUpperCase())) continue
    const session = request.dimension === 'session' ? assistantSession(trade) : null
    const key = request.dimension === 'strategy' ? trade.strategyId
      : request.dimension === 'session' ? session && (facets.sessions.includes(session.specific) ? session.specific : session.broad)
      : request.dimension === 'symbol' ? trade.symbol : '当前范围'
    if (key == null || (request.dimension === 'strategy' && !strategyNames.has(key))) continue
    const group = grouped.get(key) ?? { label: labelOf(key), trades: [] }
    group.trades.push(trade)
    grouped.set(key, group)
  }
  const namedGroups = request.dimension === 'strategy' ? facets.strategyIds : request.dimension === 'session' ? facets.sessions : []
  for (const key of namedGroups) if (!grouped.has(key)) grouped.set(key, { label: labelOf(key), trades: [] })
  const eligibility = {
    eligibleMetricIds: new Set(selection.eligibleMetricIds), rIds: new Set(selection.rIds),
    conflictResultIds: new Set(selection.conflictResultIds), missingResultIds: new Set(selection.missingResultIds),
  }
  const pnlIds = new Set(selection.pnlIds)
  const groups = [...grouped.values()].map(group => {
    const ids = group.trades.map(trade => trade.id)
    const subset = {
      eligibleMetricIds: ids.filter(id => eligibility.eligibleMetricIds.has(id)),
      rIds: ids.filter(id => eligibility.rIds.has(id)),
      conflictResultIds: ids.filter(id => eligibility.conflictResultIds.has(id)),
      missingResultIds: ids.filter(id => eligibility.missingResultIds.has(id)),
    }
    return { label: group.label, stats: buildWeeklyReviewMetrics(group.trades, [], ids.filter(id => pnlIds.has(id)), subset),
      refs: group.trades.map(trade => trade.ref) }
  })
  const metric = request.metrics[0]
  groups.sort((a, b) => {
    const left = valueFor(a.stats, metric)
    const right = valueFor(b.stats, metric)
    if (left === null || right === null) return Number(left === null) - Number(right === null)
    return (request.order === 'lowest' ? left - right : right - left) || a.label.localeCompare(b.label, 'zh', { numeric: true })
  })
  return { request, groups, missed }
}

function valueFor(stats: PerformanceGroup['stats'], metric: PerformanceMetric) {
  if (metric === 'winRate') return stats.winRate
  if (metric === 'averageR') return stats.averageR
  return stats.pnlCount ? stats.totalPnl : null
}

export function performanceAnswer(context: AssistantContext): ReviewAnswer | undefined {
  const report = context.performance
  if (!report) return undefined
  const { request, groups, missed } = report
  const { metrics, dimension, order } = request
  const label = metrics.map(metric => metricLabels[metric]).join('、')
  const title = dimension === 'overall' ? (metrics.length > 1 ? '交易结果' : label) : dimensionLabels[dimension] + label
  const aliases = new Map(context.records.map(row => [row.displayRef, row.ref]))
  const value = (stats: PerformanceGroup['stats'], metric: PerformanceMetric) => {
    const result = valueFor(stats, metric)
    if (result === null) return '无有效样本'
    if (metric === 'netUsd') return `${fmtMoney(result, 'USD')}（${stats.pnlCount} 笔）`
    if (metric === 'averageR') return `${fmtR(result)}（${stats.rCount} 笔）`
    const { winCount, lossCount, breakevenCount, evaluatedCount } = stats
    return `${result.toLocaleString('en-US', { maximumFractionDigits: 2 })}%（${winCount} 胜 ${lossCount} 负${breakevenCount ? ` ${breakevenCount} 保本` : ''} / ${evaluatedCount} 笔）`
  }
  const basis = metrics.includes('winRate') ? '胜率按有效已平仓结果计算，保本计入样本。' : ''
  const evidence = (groups: PerformanceGroup[]) => groups.flatMap(group => group.refs.flatMap(ref => aliases.has(ref) ? [aliases.get(ref)!] : []))
  const anySamples = groups.some(group => metrics.some(metric => valueFor(group.stats, metric) !== null))
  if (!anySamples) return { blocks: [{ title: groups.length === 1 && dimension !== 'overall' ? groups[0].label + label : title,
    text: '当前范围没有可计入这些指标的已平仓结果。', evidence: evidence(groups) }], actions: [] }
  if (groups.length > 1 && metrics.length === 1 && order) {
    const metric = metrics[0]
    const first = valueFor(groups[0].stats, metric)
    const leaders = groups.filter(group => valueFor(group.stats, metric) === first)
    const names = leaders.slice(0, 3).map(group => group.label).join('、') + (leaders.length > 3 ? '等' : '')
    const heading = names + (leaders.length > 1 ? '并列' : '') + (order === 'highest' ? '最高' : '最低')
    return { blocks: [{ title: heading, text: basis, evidence: evidence(groups), facts: groups.map(group =>
      ({ label: group.label, value: value(group.stats, metric), ...(metric === 'netUsd' ? { private: true } : {}) })) }], actions: [] }
  }
  return { blocks: groups.map(group => ({
    title: dimension === 'overall' ? title : group.label + label,
    text: basis + (missed && dimension === 'overall' ? `另有 ${missed} 笔错过机会。` : ''),
    facts: metrics.map(metric => ({ label: metricLabels[metric], value: value(group.stats, metric),
      ...(metric === 'netUsd' ? { private: true } : {}) })),
    evidence: evidence([group]),
  })), actions: [] }
}
