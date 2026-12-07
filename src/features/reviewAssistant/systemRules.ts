import { isCalendarDay } from '../../lib/calendarDay'

export const SYSTEM_RULE_CHANNELS = {
  read: 'review-assistant:system-rules-read',
  list: 'review-assistant:system-rules-list',
  save: 'review-assistant:system-rules-save',
} as const

export const SYSTEM_RULE_LIMIT = 18_000
export const SYSTEM_NAVIGATIONS = [1, 2, 3, 4, 5] as const
export type SystemNavigation = typeof SYSTEM_NAVIGATIONS[number]

export interface SystemRuleVersion {
  id: string
  label: string
  fileName: string
  markdown: string
}

export interface SystemRuleExcerpt {
  id: string
  versionLabel?: string
  heading: string
  line: number
  text: string
  navigation: SystemNavigation | null
}

export function indexSystemRules(markdown: string) {
  if (!markdown.trim() || markdown.length > SYSTEM_RULE_LIMIT || markdown.includes('\0')) {
    throw new Error('请选择不超过 18,000 字的 UTF-8 Markdown 手册。')
  }
  const lines = markdown.split(/\r?\n/)
  const navigations = new Map<SystemNavigation, string>()
  const excerpts: SystemRuleExcerpt[] = []
  let heading = ''
  let navigation: SystemNavigation | null = null
  let codeFence = ''
  let effectiveDay: string | undefined
  let effectiveLine = -1
  lines.forEach((text, index) => {
    const fence = /^\s*(`{3,}|~{3,})/.exec(text)?.[1]
    if (fence) {
      if (!codeFence) codeFence = fence
      else if (codeFence[0] === fence[0] && fence.length >= codeFence.length) codeFence = ''
      return
    }
    if (codeFence) return
    if (navigation === null && /^\s*生效日期\s*[：:]/u.test(text)) {
      const day = text.replace(/^\s*生效日期\s*[：:]/u, '').trim()
      if (!isCalendarDay(day) || effectiveDay) throw new Error('手册开头应只写一个有效的生效日期，格式为 YYYY-MM-DD（UTC）。')
      effectiveDay = day
      effectiveLine = index
      return
    }
    const title = /^(#{1,6})\s+(.+)$/.exec(text)
    if (title) {
      heading = title[2].trim()
      const number = /^导航\s*([1-5])(?=\s|[·：:、]|$)/.exec(heading)
      if (number) {
        navigation = Number(number[1]) as SystemNavigation
        if (navigations.has(navigation)) throw new Error(`手册中有重复的导航 ${navigation} 标题。`)
        navigations.set(navigation, heading)
      } else if (title[1].length <= 2) {
        navigation = null
      }
      return
    }
    if (heading && text.trim() && !/^\s*\|[ |:\-]+\|\s*$/.test(text)) {
      const line = index + 1
      excerpts.push({ id: `R${line}`, heading, line, text, navigation })
    }
  })
  if (SYSTEM_NAVIGATIONS.some(number => !navigations.has(number) || !excerpts.some(rule => rule.navigation === number))) {
    throw new Error('手册须包含导航 1～5 的标题和正文。')
  }
  const quotes = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const { text } of excerpts) {
    const row = /^\|\s*([A-Z0-9]+)(?:[（(][^|]*)?\s*\|\s*`([A-Z0-9_]+:[A-Z0-9_.-]+)`\s*\|/.exec(text)
    if (!row) continue
    if (quotes.has(row[1]) && quotes.get(row[1]) !== row[2]) ambiguous.add(row[1])
    quotes.set(row[1], row[2])
  }
  for (const symbol of ambiguous) quotes.delete(symbol)
  return {
    effectiveDay,
    ruleBody: lines.filter((_,i) => i !== effectiveLine).join('\n').trim(),
    navigations,
    excerpts,
    quotes,
    declaredVersion: /手册[^\n]{0,100}?(\d+(?:\.\d+)+)\s*版/.exec(markdown)?.[1],
    declaredDay: /规则更新于\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(markdown)?.slice(1).map(value => value.padStart(2, '0')).join('-'),
  }
}

/** Use explicit UTC effective days. Import order and editorial update dates have no historical meaning. */
export function historicalRuleResolver(versions: readonly SystemRuleVersion[]) {
  const parsed = versions.map(version => ({version, index:indexSystemRules(version.markdown)}))
  const annotated = new Set(parsed.filter(row => row.index.effectiveDay).map(row => row.index.ruleBody))
  const entries = parsed.filter(row => row.index.effectiveDay || !annotated.has(row.index.ruleBody))
    .map(({version,index}) => ({version,day:index.effectiveDay}))
  return (openedAt: string) => {
    if (!entries.length) return {reason:'请导入交易当时适用的规则手册。'}
    if (entries.length === 1 && !entries[0].day) return {version:entries[0].version,
      reason:'唯一手册未注明生效日期，本次按该版条件核对，历史适用性待确认。'}
    if (entries.some(entry => !entry.day)) return {reason:'多版手册中有版本缺生效日期，无法确定交易当天的规则。请在对应手册开头补充生效日期。'}
    const instant = Date.parse(openedAt)
    if (!isCalendarDay(openedAt.slice(0,10)) || !Number.isFinite(instant) || (openedAt.length > 10 && !/(?:Z|[+-]\d\d:\d\d)$/i.test(openedAt))) return {reason:'记录缺少有效入场日期，无法选定当时的规则版本。'}
    const day = new Date(instant).toISOString().slice(0,10)
    const eligible = entries.filter(entry => entry.day! <= day).sort((a,b) => b.day!.localeCompare(a.day!))
    if (!eligible.length) return {reason:day+' 早于已导入规则的生效日期，请补当时的手册。'}
    if (eligible[0].day === eligible[1]?.day) return {reason:eligible[0].day+' 有多个版本同时生效，请核实版本归属。'}
    return {version:eligible[0].version, reason:eligible[0].version.label+'（'+eligible[0].day+' 起生效，UTC）'}
  }
}
