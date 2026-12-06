export const SYSTEM_RULE_CHANNELS = {
  read: 'review-assistant:system-rules-read',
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
  lines.forEach((text, index) => {
    const fence = /^\s*(`{3,}|~{3,})/.exec(text)?.[1]
    if (fence) {
      if (!codeFence) codeFence = fence
      else if (codeFence[0] === fence[0] && fence.length >= codeFence.length) codeFence = ''
      return
    }
    if (codeFence) return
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
    navigations,
    excerpts,
    quotes,
    declaredVersion: /手册[^\n]{0,100}?(\d+(?:\.\d+)+)\s*版/.exec(markdown)?.[1],
    declaredDay: /规则更新于\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(markdown)?.slice(1).map(value => value.padStart(2, '0')).join('-'),
  }
}
