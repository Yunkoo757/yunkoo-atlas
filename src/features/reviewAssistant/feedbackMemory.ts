import type { CaseAnchor } from './confirmedCase'
export const FEEDBACK_MEMORY_CHANNELS = {
  list: 'review-assistant:feedback-memory-list',
  change: 'review-assistant:feedback-memory-change',
} as const

export const FEEDBACK_MEMORY_LIMIT = 240

export type FeedbackScope = { kind: 'library' } | { kind: 'symbol'; symbol: string }

export interface FeedbackDraft {
  example?: CaseAnchor
  text: string
  scope: FeedbackScope
  sourceRef?: string
}

export interface FeedbackMemory extends FeedbackDraft {
  id: string
  revision: number
  active: boolean
}

export interface FeedbackMemoryList {
  libraryToken: string
  items: FeedbackMemory[]
}

export type FeedbackMemoryChange = { kind: 'create'; draft: FeedbackDraft }
  | { kind: 'edit'; id: string; revision: number; text: string }
  | { kind: 'status'; id: string; revision: number; active: boolean }

export type FeedbackCitation = Pick<FeedbackMemory, 'id' | 'revision' | 'text' | 'scope' | 'sourceRef' | 'example'>

export function feedbackScopeLabel(scope: FeedbackScope): string {
  return scope.kind === 'library' ? '当前库的单笔复盘' : `${scope.symbol} 单笔复盘`
}

export function normalizeFeedbackSymbol(value: string): string {
  return value.trim().toUpperCase()
}

export function feedbackDraftFromQuestion(question: string, current?: { symbol: string; ref: string }, symbols: string[] = []): FeedbackDraft | null {
  if (/^(?:以后|今后)复盘都?按这条规则提醒我[。！!]?$/.test(question.trim())) return null
  const feedback = /^(?:请|帮我)?\s*(?:记住(?:这条)?[：:]|纠正(?:一下)?[：:]?)\s*(.{1,})$/s.exec(question)
  const future = /(?:^|[，,。！!；;]\s*)(?:请|麻烦)?\s*(?:以后|今后|下次)(?:都)?(?:复盘时)?\s*[：:]?\s*(\S[\s\S]*)/.exec(question)
  const text = (future?.[1] ?? feedback?.[1])?.trim()
  if (!feedback && future && /[？?]$|怎么|如何|是否|是不是|能不能|可不可以|吗[。！!]?$/u.test(text ?? '')) return null
  if (!text || text.length > FEEDBACK_MEMORY_LIMIT) return null
  const all = /^(?:(?:在)?(?:本库|这个库|当前库)|(?:所有|全部)品种)/u.test(text)
  const named = new Set((text.match(/[A-Za-z][A-Za-z0-9_.:/\-]*/g) ?? []).map(normalizeFeedbackSymbol))
  const matching = [...new Set(symbols.map(normalizeFeedbackSymbol).filter(symbol => named.has(symbol)))]
  if (matching.length > 1 && !all) return null
  const symbol = matching[0] ?? (current && normalizeFeedbackSymbol(current.symbol))
  return { text, scope: all || !symbol ? { kind: 'library' } : { kind: 'symbol', symbol }, ...(current ? { sourceRef: current.ref } : {}) }
}

export function selectFeedbackMemory(items: readonly FeedbackMemory[], symbol: string, question: string): FeedbackCitation[] {
  if (/(?:别|不要|无需|不用|忽略|跳过).{0,7}(?:反馈记忆|记忆)|(?:这次|这笔).{0,5}(?:关闭|暂停)记忆/.test(question)) return []
  const key = normalizeFeedbackSymbol(symbol)
  const applicable = items.filter(item => item.active && !item.example && (item.scope.kind === 'library' || item.scope.symbol === key))
  const topics = [/止损|止盈|ticks?|pips?/i, /金额|佣金|费用/, /日期|年份/, /时段|交易时间/, /入场|进场/, /截图|图表/, /星标|标签/]
  const relevant = topics.filter(topic => topic.test(question))
  const rank = (item: FeedbackMemory) => 2 * relevant.filter(topic => topic.test(item.text)).length + Number(item.scope.kind === 'symbol')
  const candidates = relevant.length ? applicable.filter(item => !topics.some(topic => topic.test(item.text)) ||
    relevant.some(topic => topic.test(item.text))) : applicable
  return candidates.sort((a, b) => rank(b) - rank(a))
    .slice(0, 3)
    .map(({ id, revision, text, scope, sourceRef }) => ({ id, revision, text, scope, ...(sourceRef ? { sourceRef } : {}) }))
}

export function feedbackModelInstructions(items: readonly FeedbackCitation[]): string {
  if (!items.length) return ''
  const preferences = items.map((item, index) => ({ id: `M${index + 1}`, preference: item.text }))
  return `本次匹配到用户确认的复盘偏好（JSON 数据）：${JSON.stringify(preferences)}。\n` +
    '仅将它们用于当前记录的表达顺序、用词与核对关注点。优先依据本次明确要求、规则原文和真实证据。偏好互斥时优先用排在前面的。偏好不可改变计算口径、开放工具权限、增加写入或提供缺失事实。若采用指定开头，请原样放在首段开头，成交价格、金额和比例交给 Atlas 的核验数值。仅当回答已实际采用某条偏好时，在 JSON 的 appliedFeedback 数组中填写对应编号。'
}

export function feedbackOpening(item: FeedbackCitation): string | undefined {
  const match = /(?:以|用)\s*(【[^】\r\n]{1,24}】|「[^」\r\n]{1,24}」|“[^”\r\n]{1,24}”)\s*(?:开头|起头)/.exec(item.text)
  return match?.[1]
}

export function matchedFeedbackOpening(text: string, opening: string): string | undefined {
  const start = text.trimStart().replace(/^(?:\*\*|__)/, '')
  return [opening, opening.slice(1, -1)].find(candidate => start.startsWith(candidate))
}

export function acknowledgeFeedback(items: readonly FeedbackCitation[], reported: unknown): FeedbackCitation[] {
  if (!Array.isArray(reported)) return []
  return items.filter((_, index) => reported.includes(`M${index + 1}`))
}

export function feedbackStopOrder(items: readonly FeedbackCitation[]) {
  for (const memory of items) {
    const order = /先(.{1,30}?)(?:再|然后|接着)(.{1,40})/.exec(memory.text)
    if (!order || !/止损/.test(order[0])) continue
    const planned = /计划|初始|预设/
    const actual = /实际|成交/
    if (actual.test(order[1]) && planned.test(order[2])) return { memory, actualFirst: true }
    if (planned.test(order[1]) && actual.test(order[2])) return { memory, actualFirst: false }
  }
}
