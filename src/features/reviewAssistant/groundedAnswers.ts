import { fmtMoney, fmtPrice, fmtR } from '@/lib/format'
import { distanceInPips } from '@/lib/stopDistance'
import type { AssistantContext } from './conversationEvidence'
import type { AssistantQuestionPlan } from './assistantQuestion'
import { REVIEW_GAP_LABELS, type ReviewAnswer, type ReviewAnswerFact, type ReviewEvidenceItem } from './contracts'
import { DRAFT_REQUEST, stopLineDraft } from './stopLinePolicy'
import { plannedStopDistance, tradingViewStopEvidence } from './priceEvidence'
import { feedbackStopOrder, type FeedbackCitation } from './feedbackMemory'
import { formatPositionQuantity } from './positionEvidence'
import { hasRequestedStop, type StopRegistrationField } from './stopRegistration'
import { weeklyAverageAnswer } from './weeklyAverage'
import { localReadinessAnswer, localWeeklyDiagnosis, READINESS_FILTER_GAPS } from './weeklyReviewQuestion'
import { performanceAnswer } from './tradePerformance'
import { journalFieldsAnswer } from './journalFacts'
import { RECORD_REPAIR_LABELS } from './recordRepairIntent'

const interpretive = /为什么|为何|原因|解释|建议|评价|合理|应该|怎么办|怎么做|如何|诊断|怎么看|复盘|下周|改进|行动|验收|值得|策略|信号|判断|概率|预期|长期|下次/
const analyticalOverMetric = /为什么|为何|原因|解释|建议|评价|合理|应该|怎么办|怎么做|如何|诊断|怎么看|下周|改进|行动|验收|分析一下|帮我分析|点评/
const actionOrCorrection = /去掉|去除|删掉|删除|移除|清除|清空|改为|改成|改一下|修改|替换|合并|加上|添加|补上|换大|换小|标星|加星|记一笔|随记|没意义|没有意义|有没有必要|能不能|可以吗|要不要|是不是|我觉得|感觉|帮我|我是让你|不是让你|重命名|整理|提炼|生成/
const stop = /止损.{0,8}(多少|几点|点数|价差|距离|价格|成交价)|(?:多少|几(?:个)?).{0,5}(?:止损|PIPS?)/i
const financial = /净亏|净盈亏|净盈利|净赚|亏了多少|赚了多少|盈利多少|手续费|佣金|结果是|R\s*(?:值|倍|多少)|(?:计划|开仓).{0,4}风险.{0,5}(?:多少|金额)/i
const clock = /几点(?:开仓|平仓)|(?:开仓|平仓)(?:的)?(?:时间|几点|时刻)/
const elapsed = /(?:重进|上(?:一)?笔(?:净)?亏|上次(?:净)?亏).{0,17}(?:多久|多长|间隔|几秒|几分|隔了)|(?:间隔|隔了多久).{0,10}(?:重进|上一笔)/
const marked = /停做线.{0,10}(?:前|后|触发|还有|再开)|连亏.{0,10}(?:后|再开)|(?:发生|算|哪些|多少|几次).{0,9}(?:停做线|快速重进)|快速重进.{0,8}(?:哪些|多少|几次)/
const weekly = /(?:多少|几笔).{0,7}(?:交易|平仓|错过)|(?:交易|平仓|错过).{0,8}(?:多少|几笔|笔数)|净(?:盈亏|盈利|亏损)|平均\s*R|赚了多少|亏了多少/i
const ranking = /最大.{0,4}(?:盈利|亏损)|(?:净亏|净赚|盈利|亏损).{0,6}最大|哪(?:几笔|笔).{0,9}(?:赚得最多|亏得最多|盈亏最大|拖累|拉动)/

const fact = (label: string, value: string, confidential = false): ReviewAnswerFact => ({
  label, value, ...(confidential ? { private: true } : {}),
})
const one = (title: string, text: string, evidence: string[] = [], facts?: ReviewAnswerFact[]): ReviewAnswer => ({
  blocks: [{ title, text, evidence, ...(facts?.length ? { facts } : {}) }], actions: [],
})
function elapsedText(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  return minutes ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`
}
function priceOrUnknown(value: number | null | undefined) {
  return typeof value === 'number' ? fmtPrice(value) : '待核对'
}

function stopAnswer(record: ReviewEvidenceItem, question: string): ReviewAnswer {
  const p = record.prices
  const ticks = p && !/pips?\b/i.test(question) ? tradingViewStopEvidence(record.symbol, p, record.side) : null
  if (/计划|初始|预设/.test(question)) {
    if (p?.stopNeedsReview) return one('止损字段待核对', `${record.displayRef} 请对照开仓原订单核对止损登记。`, [record.ref])
    const stop = p?.initialStop ?? p?.recordedStop
    const provenance = p?.initialStop != null ? '已保存的初始止损价' : 'Atlas 当前记录的止损价'
    const distance = p ? plannedStopDistance(p, record.side) : null
    if (stop == null || p?.recordedEntry == null) {
      return one('计划止损资料待核对', `${record.displayRef} 缺少可配对的计划入场价或初始止损价。实际成交可在证据中查看。`,
        [record.ref])
    }
    if (distance === null) return one('计划止损方向待核对', `${record.displayRef} 的登记止损价与入场方向不符或等于入场价。`, [record.ref])
    return one('计划止损价差', `按${provenance}和记录入场价计算。`, [record.ref], [
      fact('记录入场价', fmtPrice(p.recordedEntry)),
      fact(p.initialStop == null ? '记录止损价' : '初始止损价', fmtPrice(stop)),
      ticks || p.quoteStopPoints?.planned == null ? fact('价格距离', fmtPrice(distance))
        : fact('初始止损点数', `${p.quoteStopPoints.planned} 点`),
      ...(ticks?.planned != null ? [fact('计划止损距离', `${ticks.planned} ticks`)]
        : p.plannedStopPips == null ? [] : [fact('初始止损点数', `${p.plannedStopPips} pips`)]),
    ])
  }
  if (p?.actualStopDistance == null) return one('实际止损价差待核对',
    `${record.displayRef} 缺少可配对的开仓成交价或标为止损的平仓成交。请打开逐笔证据核对。`, [record.ref])
  return one(`${record.displayRef} 的实际止损`, '按券商成交的加权价格计算。', [record.ref], [
    fact('开仓成交价', priceOrUnknown(p.brokerEntry)),
    fact('止损成交价', priceOrUnknown(p.brokerStopExit)),
    ticks || p.quoteStopPoints?.actual == null ? fact('实际价差', fmtPrice(p.actualStopDistance))
      : fact('实际止损点数', `${p.quoteStopPoints.actual} 点`),
    ...(ticks?.actual != null ? [fact('实际止损距离', `${ticks.actual} ticks`)]
      : p.actualStopPips === null ? [] : [fact('标准外汇点', `${p.actualStopPips} pips`)]),
  ])
}

export function answerTradingViewStopDistance(context: AssistantContext, plan: AssistantQuestionPlan,
  feedback: readonly FeedbackCitation[] = [],
): ReviewAnswer | undefined {
  const question = plan.question.normalize('NFKC')
  if (/缺不缺|缺少|是否登记|有没有登记|是否填|补录|补上/.test(question)) return undefined
  const order = /止损/.test(question) && !/pips?\b|为什么|为何|合适|建议|怎么设|先.{0,30}(?:再|然后|接着)/i.test(question)
    ? feedbackStopOrder(feedback) : undefined
  const comparison = (/trading\s*view|ticks?\b/i.test(question) && /止损|价差|pips?\b|ticks?\b/i.test(question)) ||
    /(?:为什么|为啥|为何|怎么).{0,80}\d+(?:\.\d+)?\s*pips?\b/i.test(question)
  const singleStop = /止损.{0,8}(?:多少|几(?:个)?点|点数|距离)|(?:多少|几(?:个)?).{0,5}(?:止损|pips?)/i.test(question)
  if ((!order && !comparison && (!singleStop || /pips?\b/i.test(question) || /为什么|为何|合适|建议|怎么看|怎么设/.test(question))) ||
    (plan.topic.kind !== 'general' && plan.topic.kind !== 'stop-registration')) return undefined
  const rows = plan.refs.length ? context.records.filter(row => plan.refs.includes(row.displayRef.toUpperCase()))
    : context.summary.type.startsWith('single-') ? context.records : []
  if (rows.length !== 1 || plan.refs.length > 1) return undefined
  const [row] = rows
  const prices = row.prices
  if (!prices) return undefined
  const ticks = tradingViewStopEvidence(row.symbol, prices, row.side)
  if (!ticks) return undefined
  if (!order && !comparison && plan.topic.kind === 'general') return stopAnswer(row, question)
  const stop = prices.initialStop ?? prices.recordedStop
  const distance = plannedStopDistance(prices, row.side)
  const equivalentPips = distanceInPips(row.symbol, distance)
  const answer = one(`${row.displayRef} · TradingView 止损距离`,
    `这份 ${row.symbol} 报价每变动 ${ticks.tickSize} 为 1 tick。TradingView 仓位工具按 tick 计数。`, [row.ref], [
      ...(prices.recordedEntry == null ? [] : [fact('登记入场价', fmtPrice(prices.recordedEntry))]),
      ...(stop == null ? [] : [fact('登记止损价', fmtPrice(stop))]),
      ...(ticks.planned != null && distance != null ? [fact('计划止损距离', `${ticks.planned} ticks`), fact('计划止损价差', fmtPrice(distance))]
        : prices.stopNeedsReview ? [fact('计划止损距离', '价格与登记有冲突，待核对')]
          : ticks.registered != null ? [fact('登记止损距离', `${ticks.registered} ticks`)] : [fact('计划止损距离', '缺少可核对价格')]),
      ...(comparison && equivalentPips != null ? [fact('同一计划价差的标准外汇点', `${equivalentPips} pips`)] : []),
      ...(ticks.actual != null && prices.brokerEntry != null && prices.brokerEntry !== prices.recordedEntry
        ? [fact('开仓成交价', fmtPrice(prices.brokerEntry))] : []),
      ...(ticks.actual != null && prices.brokerStopExit != null ? [fact('止损成交价', fmtPrice(prices.brokerStopExit)),
        fact('实际止损成交距离', `${ticks.actual} ticks`)] : []),
    ])
  if (order && ticks.planned != null && ticks.actual != null) {
    const planned = fact('计划止损距离', `${ticks.planned} ticks`)
    const actual = fact('实际止损成交距离', `${ticks.actual} ticks`)
    const rest = answer.blocks[0].facts?.filter(item => item.label !== planned.label && item.label !== actual.label) ?? []
    answer.blocks[0].facts = [...(order.actualFirst ? [actual, planned] : [planned, actual]), ...rest]
    answer.appliedFeedback = [order.memory]
  }
  return answer
}

function recordFacts(record: ReviewEvidenceItem, question: string) {
  if (elapsed.test(question)) return one('距上一笔净亏的间隔',
    record.gapSeconds === null ? '当前范围没有核实到这笔的快速重进间隔。' : `${record.displayRef} 距上一笔净亏平仓 ${elapsedText(record.gapSeconds)}开仓。`,
    [record.ref])
  if (marked.test(question)) return one('停做线核对', record.afterStop
    ? `${record.displayRef} 开在同品种当天第二笔连续净亏平仓之后。`
    : `当前证据未将 ${record.displayRef} 标记为停做线触发后开仓。`, [record.ref])
  if (clock.test(question)) return one(`${record.displayRef} 的成交时间`, '按本地时间显示。', [record.ref],
    [fact('开仓', record.opened ?? '待核对'), fact('平仓', record.closed ?? '待核对')])
  if (financial.test(question)) {
    const recorded = record.netUsd === null ? record.journal?.recordedPnl : undefined
    return one(`${record.displayRef} 的交易数据`, recorded ? '展示原币登记金额，USD 净盈亏按统计口径单独核算。'
      : '已平仓结果采用当前已核实的口径。', [record.ref], [
      recorded ? fact('登记盈亏（原币）', recorded, true) : fact('净盈亏', fmtMoney(record.netUsd, 'USD'), true),
      fact('实际 R', fmtR(record.r)), fact('佣金', fmtMoney(record.feeUsd, 'USD').replace(/^\+/, ''), true),
      ...(/风险/.test(question) ? [fact('已确认开仓风险', fmtMoney(record.plannedRiskUsd, 'USD').replace(/^\+/, ''), true)] : []),
    ])
  }
  return undefined
}

function stopRegistrationAnswer(context: AssistantContext, field: StopRegistrationField, rows: ReviewEvidenceItem[]) {
  if (rows.length === 1 && !context.stopRegistration) {
    const [row] = rows
    const prices = row.prices
    if (!prices) return one('止损登记待核对', '这条记录没有可核对的止损字段。', [row.ref])
    if (prices.stopNeedsReview) return one('止损字段待核对', `${row.displayRef} 请对照开仓原订单核对止损登记。`, [row.ref])
    const quote = prices.quoteStopPoints
    const ticks = tradingViewStopEvidence(row.symbol, prices, row.side)
    if (field === 'pips' && quote && !ticks) return one(`${row.displayRef} 的止损点数登记`, 'BTC 报价每变动 1 为 1 点。', [row.ref], [
      fact('登记止损点数', quote.registered == null ? '未登记' : `${quote.registered} 点`),
      ...(quote.planned == null ? [] : [fact('初始止损距离', `${quote.planned} 点`)]),
      ...(quote.actual == null ? [] : [fact('实际止损成交距离', `${quote.actual} 点`)]),
      ...(prices.registeredStopPips == null ? [] : [fact('旧点数登记', `${prices.registeredStopPips} pips`)]),
    ])
    if (field === 'pips' && ticks) return one(`${row.displayRef} 的止损距离登记`, '按 TradingView 的最小报价变动折算。', [row.ref], [
      fact('初始止损距离', ticks.registered == null ? '未登记' : `${ticks.registered} ticks`),
      ...(ticks.planned == null ? [] : [fact('计划止损距离', `${ticks.planned} ticks`)]),
      ...(ticks.actual == null ? [] : [fact('实际止损成交距离', `${ticks.actual} ticks`)]),
    ])
    if (field === 'pips' && prices.registeredChartTicks != null) return one(row.displayRef, '按手工登记的图表 Ticks 核对。', [row.ref], [
      fact('初始止损距离', `${prices.registeredChartTicks} ticks`),
    ])
    if (field === 'pips') return one(`${row.displayRef} 的止损点数登记`, '按日志的点数栏核对。', [row.ref], [
      fact('登记止损点数', prices.registeredStopPips == null ? '未登记' : `${prices.registeredStopPips} pips`),
      ...(prices.plannedStopPips == null ? [] : [fact('初始止损折算', `${prices.plannedStopPips} pips`)]),
      ...(prices.actualStopPips == null ? [] : [fact('实际止损成交距离', `${prices.actualStopPips} pips`)]),
    ])
    return one(`${row.displayRef} 的止损登记`, row.status === 'missed' ? '这条是错过机会。' : '按 Atlas 的价格字段核对。', [row.ref], [
      fact('初始止损价', prices.initialStop === null ? '未登记' : fmtPrice(prices.initialStop)),
      ...(field === 'registered' ? [fact('记录止损价', prices.recordedStop === null ? '未登记' : fmtPrice(prices.recordedStop))] : []),
      fact('券商止损成交价', prices.brokerStopExit === null ? '无止损成交记录' : fmtPrice(prices.brokerStopExit)),
    ])
  }
  const audit = context.stopRegistration
  if (!audit && !rows.length && (context.summary.type !== 'weekly-trades' || context.records.length !== context.eligibleCount)) {
    return undefined
  }
  const inspected = rows.length ? rows : context.records.filter(row => ['win', 'loss', 'breakeven'].includes(row.status))
  const checked = audit?.checked ?? inspected.length
  const missed = audit?.missed ?? (context.summary.type === 'weekly-trades' ? context.summary.missed : 0)
  const missing = audit?.missing ?? inspected.flatMap(row => {
    const p = row.prices
    if (!p || p.stopNeedsReview || hasRequestedStop(p, field)) return []
    return [{ displayRef: row.displayRef, brokerStop: p.brokerStopExit !== null }]
  })
  const label = field === 'pips' ? '初始止损距离' : field === 'initial' ? '初始止损价' : '止损价'
  const source = rows.length ? `核对指定的 ${checked} 条记录。`
    : `核对当前范围内 ${checked} 笔已平仓交易${missed ? `，${missed} 笔错过机会未计入` : ''}。`
  const basis = field === 'pips' ? '以日志登记的初始止损距离为准。'
    : field === 'initial' ? '以初始止损价是否填写为准。' : '初始止损价和记录止损价均为空，计为未登记。'
  const conflicts = audit?.conflicts ?? inspected.filter(row => row.prices?.stopNeedsReview).map(row => row.displayRef)
  if (!missing.length && !conflicts.length) return one(checked ? `已核对的记录均有登记${label}` : '当前范围没有已平仓交易', source + basis)
  const aliases = new Map(context.records.map(row => [row.displayRef, row.ref]))
  const blocks = one(missing.length ? `${missing.length} 笔未登记${label}` : '止损字段待核对', source + basis).blocks
  if (conflicts.length) blocks.push({ title: `${conflicts.length} 笔请对照开仓原订单`, text: conflicts.join('、'),
    evidence: conflicts.flatMap(ref => aliases.has(ref) ? [aliases.get(ref)!] : []) })
  for (const [brokerStop, title] of [
    [true, '券商账单有止损成交'], [false, '账单未见止损成交'],
  ] as const) {
    const refs = missing.filter(row => row.brokerStop === brokerStop).map(row => row.displayRef)
    if (refs.length) blocks.push({ title, text: refs.join('、'), evidence: refs.flatMap(ref => aliases.has(ref) ? [aliases.get(ref)!] : []) })
  }
  return { blocks, actions: [] }
}

export function answerAssistantQuestion(context: AssistantContext, plan: AssistantQuestionPlan, canThink: boolean): ReviewAnswer | undefined {
  const { topic, refs } = plan
  if (canThink && actionOrCorrection.test(plan.question) && !answerStopLineReview(context, plan.question)) {
    return undefined
  }
  const evidence = refs.flatMap(ref => context.records.filter(row => row.displayRef.toUpperCase() === ref))
  if (refs.length > evidence.length) return one('当前范围查不到指定记录',
    '可以调整当前筛选，或直接打开该记录详情提问。')
  if (!refs.length && context.summary.type.startsWith('single-') && context.records[0]) evidence.push(context.records[0])
  if (topic.kind === 'repair') {
    const present = evidence.length || context.eligibleCount || context.weeklyReadiness?.rows.length
    if (!present) return one('当前范围没有可编辑的记录', '可以指定交易编号或从记录详情打开补录。')
    if (topic.intent.field === 'initialStop' && !topic.intent.value) return one('止损价修正待确认',
      '对照开仓原订单后，预览会列出变更前后的价格和来源。', evidence.map(row => row.ref))
    if (!topic.intent.value) return one('已准备自动补录', '逐笔核对可用证据，预览里会列出可填写的值和出处。', evidence.map(row => row.ref))
    const field = topic.intent.field ? RECORD_REPAIR_LABELS[topic.intent.field] : '需要更新的字段'
    return one('可以直接补录或修正', `打开补录，核对记录和${field}，再预览并保存。`, evidence.map(row => row.ref))
  }
  if ((topic.kind === 'average' || topic.kind === 'performance') &&
    context.summary.type === 'workbench' && context.summary.kind === 'cases') {
    return one('当前范围是案例库', '案例可逐笔查看原交易证据。要统计成交表现，可以切到交易日志或周复盘。')
  }
  if (topic.kind === 'average') return canThink && analyticalOverMetric.test(plan.question) ? undefined : weeklyAverageAnswer(context, plan.question)
  if (topic.kind === 'performance' && context.performance) {
    return canThink && analyticalOverMetric.test(plan.question) ? undefined : performanceAnswer(context)
  }
  if (topic.kind === 'fields') {
    return canThink && analyticalOverMetric.test(plan.question) ? undefined
      : journalFieldsAnswer(evidence.length ? evidence : context.records, topic.fields,
        evidence.length ? evidence.length : context.eligibleCount)
  }
  if (topic.kind === 'position') {
    if (!evidence.length) return one('选择要核对的交易', '可在提问里带上交易编号。')
    return { blocks: evidence.map(row => {
      const opened = topic.metric === 'openedSize'
      const label = opened ? '券商开仓数量' : '登记仓位'
      const quantity = opened ? row.position?.opened : row.position?.recorded
      return {
        title: `${row.displayRef} 的${label}`,
        text: quantity == null ? opened ? '当前账单没有可核对的开仓成交数量。' : 'Atlas 仓位栏未登记有效数量。'
          : opened ? '按券商开仓成交汇总。' : '取 Atlas 仓位栏的数量。',
        facts: quantity == null ? [] : [fact(label, formatPositionQuantity(quantity))],
        evidence: [row.ref],
      }
    }), actions: [] }
  }
  if (topic.kind === 'stop-registration') return stopRegistrationAnswer(context, topic.field, evidence)
  if (topic.kind === 'readiness') {
    if (evidence.length === 1 && !context.weeklyReadiness) {
      const [row] = evidence
      const filter = topic.filter
      const gaps = (row.reviewGaps ?? []).filter(gap => filter === 'all' || READINESS_FILTER_GAPS[filter].includes(gap))
      return one(`${row.displayRef} 的复盘资料`, gaps.length ? `${gaps.map(gap => REVIEW_GAP_LABELS[gap]).join('、')}。`
        : '所问的资料已填写。', [row.ref])
    }
    return localReadinessAnswer(context, topic.filter)
  }
  if (topic.kind === 'diagnosis') {
    if (canThink && (context.eligibleCount || context.weeklyReadiness?.checked)) return undefined
    return context.summary.type === 'workbench' ? localReadinessAnswer(context, 'all') : localWeeklyDiagnosis(context)
  }

  const text = topic.kind === 'performance' ? plan.question : topic.question
  if (context.summary.type === 'workbench' && !refs.length) {
    const summary = context.summary
    const count = /多少|几(?:笔|条|个)|数量|笔数/.test(text)
    if (count && /(?:案例|交易|记录|列表|平仓|错过|一共|总共)/.test(text) && !stop.test(text) && !interpretive.test(text)) {
      return summary.kind === 'cases'
        ? one(`当前范围有 ${summary.total} 个案例`, '按案例库当前筛选统计。')
        : one(`当前范围有 ${summary.total} 条记录`, '按交易日志当前筛选统计。', [], [
          fact('已平仓', `${summary.closed} 笔`), fact('错过机会', `${summary.missed} 笔`),
        ])
    }
    if (summary.total === 0) return one('当前筛选没有匹配记录', '可以调整筛选或切换诊断范围。')
  }
  const draft = !refs.length ? answerStopLineReview(context, text) : undefined
  if (draft || interpretive.test(text)) return draft
  const record = evidence.length === 1 ? evidence[0] : undefined
  if (record && stop.test(text)) return stopAnswer(record, text)
  if (record) return recordFacts(record, text)
  if (!evidence.length && stop.test(text)) return one('先选一笔交易',
    '实际止损点数按单笔成交核算。输入交易编号，或先打开一笔证据。',
    context.records.filter(row => row.prices?.brokerStopExit != null).slice(0, 3).map(row => row.ref))
  if (context.summary.type !== 'weekly-trades' || refs.length) return undefined
  const summary = context.summary
  if (marked.test(text) && !/为什么/.test(text)) {
    const picked = context.records.filter(row => /停做线|连亏/.test(text) ? row.afterStop : row.gapSeconds !== null)
    return one(/停做线|连亏/.test(text) ? '停做线触发后开仓' : '快速重进',
      `当前范围内记录到亏损后重进 ${summary.reentry.fast} 次，停做线触发后开仓 ${summary.reentry.afterStop} 笔。`,
      picked.slice(0, 5).map(row => row.ref))
  }
  if (ranking.test(text) && context.records.length === context.eligibleCount) {
    const amountRows = context.records.filter(row => row.netUsd !== null)
    const ordered = [...amountRows].sort((a, b) => (b.netUsd ?? 0) - (a.netUsd ?? 0))
    const highest = ordered[0]
    const lowest = ordered.at(-1)
    const largest = (highest?.netUsd ?? 0) > 0 ? highest : undefined
    const loss = (lowest?.netUsd ?? 0) < 0 ? lowest : undefined
    if (largest || loss) return one('净盈亏影响最大的记录', '按已计入 USD 净盈亏的单笔结果比较。',
      [largest?.ref, loss?.ref].filter((ref): ref is string => Boolean(ref)), [
        ...(largest ? [fact(`最大盈利 · ${largest.displayRef}`, fmtMoney(largest.netUsd, 'USD'), true)] : []),
        ...(loss ? [fact(`最大亏损 · ${loss.displayRef}`, fmtMoney(loss.netUsd, 'USD'), true)] : []),
      ])
  }
  if (weekly.test(text)) return one('交易结果', `净盈亏计入 ${summary.usdCount} 笔，平均 R 计入 ${summary.rCount} 笔。`, [], [
    fact('净盈亏 USD', fmtMoney(summary.usdNet, 'USD'), true), fact('平均 R', fmtR(summary.averageR)),
    fact('已平仓', `${summary.closed} 笔`), fact('错过机会', `${summary.missed} 笔`),
  ])
  return undefined
}

export const STOP_LINE_REVIEW_QUESTION = '核对停做线执行情况，并按现有规则起草行动。'

function answerStopLineReview(context: AssistantContext, text: string): ReviewAnswer | undefined {
  if (context.summary.type !== 'weekly-trades' || !DRAFT_REQUEST.test(text) ||
    !/核对.{0,6}停做线|按.{0,8}停做线.{0,4}规则/.test(text) ||
    /为什么|为何|原因|分析|怎么判断/.test(text)) return undefined
  const report = context.summary.reentry
  const refs = context.records.filter(row => row.afterStop).map(row => row.ref).slice(0, 8)
  const triggered = report.episodes.filter(episode => episode.triggerTime !== null && episode.openingsAfterStop > 0)
  const title = report.afterStop ? `停做线触发后开仓 ${report.afterStop} 笔` : '当前范围未核实到停做线触发后开仓'
  const breakdown = triggered.map(episode =>
    `${episode.day.slice(5)} ${episode.symbol} 于 ${episode.triggerTime} 触发，之后开仓 ${episode.openingsAfterStop} 笔。`)
  const textByScope = breakdown.length ? breakdown.join('\n') : '按当前范围内同品种的平仓与开仓时序核对。'
  return { ...one(title, textByScope, refs), actions: [stopLineDraft(refs)] }
}
