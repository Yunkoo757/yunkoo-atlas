import { requestedRecordRefs, type ReviewAnswer, type ReviewGap } from './contracts'
import type { AssistantContext } from './conversationEvidence'
import { fmtMoney, fmtR } from '@/lib/format'
import { stopLineDraft } from './stopLinePolicy'

export type ReadinessFilter = 'all' | 'note' | 'screenshots' | 'time' | 'session' | 'result'
export type WeeklyReviewRequest = { kind: 'diagnosis' } | { kind: 'readiness'; filter: ReadinessFilter }

export const WEEKLY_DIAGNOSIS_QUESTION = '诊断一下这周的交易情况。'
export const WEEKLY_READINESS_QUESTION = '看看本周哪些复盘资料需要补齐。'

export function weeklyReviewRequest(question: string): WeeklyReviewRequest | undefined {
  const gap = /缺|没|忘|漏|还未|未填|补|空白|只有|仅有|只贴|待核对|(?:有无|是否).{0,8}(?:登记|填写|录入|复盘|记录)/.test(question)
  if (gap && !/为什么|为何|原因/.test(question)) {
    const topics: [ReadinessFilter, RegExp][] = [
      ['session', /时段|盘别/],
      ['time', /(?:开仓|平仓|成交|交易|入场|出场).{0,3}(?:时间|时刻)|时间.{0,4}(?:没|漏|缺)/],
      ['screenshots', /截图.*(?:仅有|只(?:贴|放|填|有))|(?:仅有|只(?:贴|放|填|有)).{0,8}截图/],
      ['note', /文字|复盘(?:正文|没写|未写)|(?:没(?:有)?|忘(?:了)?|漏|还未).{0,3}(?:写|补|录).{0,4}复盘/],
      ['result', /盈亏|结果|R 值/],
    ]
    const matched = topics.filter(([, pattern]) => pattern.test(question)).map(([filter]) => filter)
    const filters = matched.filter(filter => filter !== 'note' || !matched.includes('screenshots'))
    if (filters.length) {
      return { kind: 'readiness', filter: filters.length > 1 || /止损/.test(question) ? 'all' : filters[0] }
    }
    if (/止损/.test(question)) return undefined
    if (/复盘资料|案例信息|交易信息|(?:资料|信息).{0,8}(?:补全|齐全|缺|漏)|缺项|字段|录入/.test(question)) return { kind: 'readiness', filter: 'all' }
  }
  if (/这笔|该笔|单笔|这个案例/.test(question) || requestedRecordRefs(question).length) return undefined
  const review = /诊断|分析|复盘|评估|总结|怎么样|情况怎样|情况如何|整体.{0,4}表现|看看.{0,12}(?:交易情况|执行|风控|整体|表现)/
  if (review.test(question) && /本周|这周|上周|上一周|本星期|上星期|这星期|这(?:个)?礼拜|上礼拜|周度|当周|全周|整周|当前(?:范围|列表)|案例库|交易日志/.test(question)) return { kind: 'diagnosis' }
  return undefined
}

export const READINESS_FILTER_GAPS: Record<Exclude<ReadinessFilter, 'all'>, ReviewGap[]> = {
  note: ['screenshotOnly', 'emptyNote'], screenshots: ['screenshotOnly'],
  time: ['missingOpenTime', 'missingCloseTime'], session: ['missingSession'], result: ['pendingResult'],
}

export function localWeeklyDiagnosis(context: AssistantContext): ReviewAnswer | undefined {
  const summary = context.summary
  if (summary.type !== 'weekly-trades') return undefined
  if (context.eligibleCount === 0 && !context.weeklyReadiness?.checked) {
    return { blocks: [{ title: '当前范围没有可诊断的实盘记录', text: '可以切换周次或品种继续核对。', evidence: [] }], actions: [] }
  }
  const verifiedRefs = context.records.filter(row => row.afterStop).map(row => row.ref).slice(0, 6)
  const risk = summary.reentry.afterStop > 0
    ? `停做线触发后开仓 ${summary.reentry.afterStop} 笔。`
    : '当前记录未核实到停做线触发后开仓。'
  const text = `已平仓 ${summary.closed} 笔，错过机会 ${summary.missed} 笔。${risk}`
  return {
    blocks: [{ title: '交易结果与执行', text, evidence: verifiedRefs, facts: [
      { label: '净盈亏 USD', value: fmtMoney(summary.usdNet, 'USD'), private: true },
      { label: '平均 R', value: fmtR(summary.averageR) },
    ] }],
    actions: summary.reentry.afterStop > 0 ? [stopLineDraft(verifiedRefs)] : [],
  }
}

export function localReadinessAnswer(context: AssistantContext, filter: ReadinessFilter): ReviewAnswer | undefined {
  if (!context.weeklyReadiness) return undefined
  const rows = filteredReadiness(context, filter)
  const identifiers = filter !== 'all' ? rows.slice(0, 5).map(row => row.trade.ref).join('、') : ''
  return { blocks: [{ title: '复盘资料核对', text: rows.length
    ? `找到 ${rows.length} 条需要核对的记录。${identifiers ? identifiers + (rows.length > 5 ? ' 等。' : '。') : ''}`
    : '当前范围未发现这一类缺项。', evidence: [] }], actions: [] }
}

export function filteredReadiness(context: AssistantContext, filter: ReadinessFilter) {
  const rows = context.weeklyReadiness?.rows ?? []
  if (filter === 'all') return rows
  const fields = READINESS_FILTER_GAPS[filter]
  return rows.filter(row => row.gaps.some(gap => fields.includes(gap)))
}
