import { isCalendarDay, shiftCalendarDay } from '@/lib/calendarDay'
import { weekStartFor } from '@/data/weeklyReviews'
import type { Strategy } from '@/data/strategies'
import type { Trade } from '@/data/trades'
import { requestedRecordRefs } from './contracts'
import type { ReviewJournalField } from './journalFieldsContract'
import type { AssistantScope } from './conversationEvidence'
import { readAssistantFacets, type AssistantFacets } from './assistantFacets'
import { positionMetric, type PositionMetric } from './positionEvidence'
import { requestedJournalFields } from './journalFacts'
import { parseRecordRepair, type RecordRepairIntent } from './recordRepairIntent'
import { stopRegistrationField, type StopRegistrationField } from './stopRegistration'
import { questionSymbols, weeklyAverageMetric, type WeeklyAverageMetric } from './weeklyAverage'
import { weeklyReviewRequest, type WeeklyReviewRequest } from './weeklyReviewQuestion'
import { performanceRequest, type PerformanceRequest } from './tradePerformance'
import { WEEKLY_EVIDENCE_QUESTION, type ReviewAssistantTarget } from './reviewTarget'

type AssistantTopic = WeeklyReviewRequest
  | { kind: 'average'; metric: WeeklyAverageMetric }
  | { kind: 'position'; metric: PositionMetric }
  | { kind: 'performance'; request: PerformanceRequest }
  | { kind: 'fields'; fields: ReviewJournalField[] }
  | { kind: 'repair'; intent: RecordRepairIntent }
  | { kind: 'stop-registration'; field: StopRegistrationField }
  | { kind: 'general'; question: string }

export interface AssistantQuestionFocus {
  scope: AssistantScope
  topic: AssistantTopic
  symbols: string[]
  facets: AssistantFacets
  refs: string[]
  workbenchWeek?: string
}

export interface AssistantQuestionPlan extends AssistantQuestionFocus {
  question: string
  reviewTask?: { kind: 'patterns' } | {
    kind: 'assessment' | 'rules'
    question: string
    lookup?: import('./systemRules').SystemNavigation
    caseOnly?: boolean
    followUp?: string
  }
  followUpRef?: string
}

const singular = /这(?:一)?笔|该笔|这单|这条|这个案例|单笔/
const plural = /哪(?:些|几笔|笔|个|条)|这几笔|这些(?:交易|记录)|全部|所有|合计|总体|几笔|笔数|分别/
const followUpLead = /^(?:那|再看|接着|同样|换成|改看|按(?:策略|时段|品种)分组|刚才|所以|也)/
const followUpEnding = /(?:呢|也一样)[？！?!]?$/
const switchOnly = /^(?:那(?:么)?|再看看?|换成|改看|同样看)?(?:只看|仅看)?(?:的)?(?:呢|是多少|多少|怎么样|如何|也看看)?$/

function explicitWeek(question: string, currentWeek: string) {
  const day = question.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0]
  if (day && isCalendarDay(day) && /周/.test(question)) return weekStartFor(day)
  if (/(?:上上周|上上星期|上上礼拜)/.test(question)) return shiftCalendarDay(currentWeek, -14)
  if (/(?:上周|上星期|上一周|上礼拜)/.test(question)) return shiftCalendarDay(currentWeek, -7)
  return /本周|这周|本星期|这(?:个)?礼拜|这星期|这一周/.test(question) ? currentWeek : undefined
}

function carriedAverage(question: string, previous: WeeklyAverageMetric): WeeklyAverageMetric | undefined {
  if (previous === 'recordedSize' || previous === 'openedSize') {
    if (/^(?:那(?:么)?)?的?(?:实际(?:成交)?|券商(?:成交)?|成交)(?:仓位|数量)?的?(?:呢|多少)?$/.test(question)) return 'openedSize'
    if (/^(?:那(?:么)?)?的?(?:登记|记录|录入)(?:仓位|数量)?的?(?:呢|多少)?$/.test(question)) return 'recordedSize'
  }
  if (/^(?:那(?:么)?\s*)?(?:按)?(?:计划|初始|预设|实际|成交)(?:止损)?的?(?:呢|是多少|多少)?[？?]?$/.test(question) &&
    (previous === 'stop' || previous === 'plannedStop')) {
    return /实际|成交/.test(question) ? 'stop' : 'plannedStop'
  }
  if (/^(?:那(?:么)?)?的?(?:佣金|手续费)(?:呢|是多少|多少)?$/.test(question)) return 'commission'
  return undefined
}

export function planAssistantQuestion(input: {
  question: string
  scope: AssistantScope
  currentWeek: ReviewAssistantTarget
  symbolCatalog: readonly string[]
  symbolsFor(target: ReviewAssistantTarget): string[]
  findRecord(ref: string): Trade | undefined
  currentRecordSymbol?: string
  workbenchSymbols?: readonly string[]
  strategies?: readonly Pick<Strategy, 'id' | 'name'>[]
  previous?: AssistantQuestionFocus
  openedRef?: string
}): AssistantQuestionPlan {
  const { scope, currentWeek, previous, openedRef, findRecord, symbolsFor } = input
  const question = input.question.normalize('NFKC').trim()
  const repair = parseRecordRepair(input.question.trim())
  const scopeQuestion = repair?.targetText.normalize('NFKC') ?? question
  const position = positionMetric(question)
  const explicitRefs = requestedRecordRefs(scopeQuestion)
  const recordQuestion = singular.test(scopeQuestion) || explicitRefs.length > 0
  const date = question !== WEEKLY_EVIDENCE_QUESTION && !singular.test(scopeQuestion) ? explicitWeek(scopeQuestion, currentWeek.weekStart) : undefined
  const mentionsWeek = date !== undefined || /周内|周度|全周|整周|当周/.test(scopeQuestion)
  const leadsWithFollowUp = followUpLead.test(question) || Boolean(position && /我.{0,3}(?:登记|录入|填写|填)了/.test(question))
  const isFollowUp = !recordQuestion && (repair !== undefined || leadsWithFollowUp || followUpEnding.test(question))
  const previousWeek = scope.kind !== 'workbench' && previous?.scope.kind === 'week' && isFollowUp ? previous.scope : undefined
  const previousList = scope.kind === 'workbench' && previous?.scope.kind === 'workbench' && isFollowUp
  const selectedWeek = scope.kind === 'week' ? scope : undefined
  const base = previousWeek?.target ?? selectedWeek?.target ?? currentWeek
  const target = date && date !== base.weekStart ? { ...base, weekStart: date } : base
  const near = scope.kind === 'workbench' && input.workbenchSymbols ? input.workbenchSymbols : symbolsFor(target)
  const parsed = readAssistantFacets(scopeQuestion, input.strategies ?? [])
  const mentioned = questionSymbols(parsed.remaining, [...new Set([...near, ...input.symbolCatalog])], near)
  const allSymbols = /(?:全部|所有|各个)品种|全品种|不限品种/.test(scopeQuestion)
  const remaining = parsed.remaining.replace(/\b\d{4}-\d{2}-\d{2}\b|上上周|上上星期|上上礼拜|上周|上星期|上礼拜|上一周|本周|这周|本星期|这星期|这(?:个)?礼拜|这一周|当周|全周|整周|(?:全部|所有|各个)品种|全品种|不限品种/g, '')
    .replace(/[A-Za-z0-9][A-Za-z0-9./_:-]*|比特币|以太坊|黄金|白银|原油|纳指|标普|道指|欧元兑美元|欧美|英镑兑美元|镑美|美元兑日元|美日|英镑兑日元|镑日|澳元兑美元|澳美|美元兑加元|美加|美元兑瑞郎|美瑞|纽元兑美元|纽美/g, '').replace(/[\s？?！!，,。]/g, '')
  const namedFacets = Boolean(parsed.strategyIds.length || parsed.sessions.length || parsed.allStrategies || parsed.allSessions)
  const previousGroup = previousWeek || previousList
  const sameTopic = Boolean(previousGroup && (date || mentioned.length || allSymbols || namedFacets) && switchOnly.test(remaining))
  const inherits = previousGroup && (!mentionsWeek || leadsWithFollowUp || sameTopic)
  const facets: AssistantFacets = {
    strategyIds: parsed.strategyIds.length || parsed.allStrategies ? parsed.strategyIds : inherits ? previous?.facets.strategyIds ?? [] : [],
    sessions: parsed.sessions.length || parsed.allSessions ? parsed.sessions : inherits ? previous?.facets.sessions ?? [] : [],
  }
  const priorAverage = previousGroup && previous?.topic.kind === 'average' ? previous.topic.metric : undefined
  const foreignSymbol = mentioned.some(symbol => symbol !== input.currentRecordSymbol)
  const positionOnRecord = recordQuestion || (!mentionsWeek && !foreignSymbol && !allSymbols && !namedFacets && !plural.test(question) &&
    (scope.kind === 'record' || (isFollowUp && (openedRef || previous?.scope.kind === 'record'))))
  const average = (!singular.test(question) ? weeklyAverageMetric(question) : undefined) ??
    (priorAverage && isFollowUp ? carriedAverage(remaining, priorAverage) : undefined) ??
    (position && !positionOnRecord ? position : undefined)
  const review = weeklyReviewRequest(question)
  const registration = /为什么|为何|原因|如何|怎么/.test(question) ? undefined : stopRegistrationField(question)
  const previousPerformance = inherits && previous?.topic.kind === 'performance' ? previous.topic.request : undefined
  const performance = (!positionOnRecord || /胜率|赢率|平均\s*R/i.test(question)) &&
    performanceRequest(question, facets, previousPerformance)
  const inheritedTopic = sameTopic ? previous?.topic : undefined
  const fields = requestedJournalFields(question)
  const narrowedPerformance = inheritedTopic?.kind === 'performance' && namedFacets
    ? { ...inheritedTopic.request, dimension: parsed.strategyIds.length ? 'strategy' as const
      : parsed.sessions.length ? 'session' as const : inheritedTopic.request.dimension, order: undefined } : undefined
  const report = performance || narrowedPerformance
  const topic: AssistantTopic = repair ? { kind: 'repair', intent: repair }
    : report && !/缺|漏|没登记|没填/.test(question) ? { kind: 'performance', request: report }
    : average ? { kind: 'average', metric: average }
    : position ? { kind: 'position', metric: position }
    : review?.kind === 'readiness' ? review
    : registration ? { kind: 'stop-registration', field: registration }
    : fields.length ? { kind: 'fields', fields }
    : review ?? inheritedTopic ?? { kind: 'general', question }
  const followsPriorTopic = sameTopic && topic === previous?.topic
  const asksAcrossRecords = topic.kind === 'readiness' && scope.kind === 'record'
    ? /哪些(?:交易|案例|记录)|哪几笔|这几笔|全部|所有/.test(scopeQuestion) : plural.test(scopeQuestion)
  const isGroup = mentionsWeek || topic.kind === 'average' || topic.kind === 'diagnosis' || topic.kind === 'performance' ||
    (topic.kind === 'repair' && (selectedWeek || (previousWeek && !topic.intent.field)) && !recordQuestion && !topic.intent.value) ||
    (!recordQuestion && (asksAcrossRecords || foreignSymbol || allSymbols || namedFacets)) || followsPriorTopic
  const focusRecord = !explicitRefs.length && (singular.test(scopeQuestion) || (!isGroup && isFollowUp))
    ? openedRef ?? (previous?.scope.kind === 'record' ? previous.refs[0] : undefined)
    : undefined
  const refs = explicitRefs.length ? explicitRefs : focusRecord ? [focusRecord] : []
  const useRecord = !isGroup && (!foreignSymbol || singular.test(scopeQuestion) || Boolean(repair && explicitRefs.length === 1))
  const matchingRecord = useRecord && refs.length === 1 ? findRecord(refs[0]) : undefined
  const record = matchingRecord && (scope.kind !== 'workbench' || scope.visibleIds?.includes(matchingRecord.id))
    ? matchingRecord : undefined
  if (record || (scope.kind === 'record' && !isGroup && !refs.length)) {
    const resolvedScope: AssistantScope = record ? { kind: 'record', tradeId: record.id, librarySession: currentWeek.librarySession } : scope
    return { scope: resolvedScope, topic, symbols: [], facets: { strategyIds: [], sessions: [] }, refs, question, followUpRef: focusRecord }
  }

  const defaultSymbols = inherits && previous ? previous.symbols : selectedWeek?.symbol ? [selectedWeek.symbol] : []
  const symbols = mentioned.length ? mentioned : allSymbols ? [] : defaultSymbols
  if (scope.kind === 'workbench') {
    let workbench = scope
    const prior = previous?.scope
    if (inherits && !scope.selectedSubset && prior?.kind === 'workbench' && prior.selectedSubset &&
      prior.librarySession === scope.librarySession && prior.key === scope.key &&
      !/全部记录|所有记录|整个列表|当前列表|全库|未勾选|取消筛选/.test(question)) {
      const previousIds = new Set(prior.visibleIds)
      workbench = { ...scope, selectedSubset: true, visibleIds: scope.visibleIds?.filter(id => previousIds.has(id)) ?? [] }
    }
    return { scope: workbench, topic, symbols, facets, refs, question, followUpRef: focusRecord,
      workbenchWeek: date ?? (inherits ? previous?.workbenchWeek : undefined) }
  }
  const mode = topic.kind === 'diagnosis' ? 'weekly-trades' : selectedWeek?.mode ?? 'weekly-trades'
  return { scope: { kind: 'week', mode, target, symbol: symbols.length === 1 ? symbols[0] : '' },
    topic, symbols, facets, refs, question, followUpRef: focusRecord }
}
