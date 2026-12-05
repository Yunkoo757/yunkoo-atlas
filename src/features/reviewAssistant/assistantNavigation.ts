import type { QuickNote } from '@/data/quickNotes'
import type { Strategy } from '@/data/strategies'
import { formatWeeklyReviewRange, type WeeklyReview } from '@/data/weeklyReviews'
import { projectPath, type BacktestProject } from '@/lib/backtestProjects'
import type { LiveStage } from '@/lib/liveStages'
import { QUICK_NOTES_PATH, quickNotePath } from '@/lib/quickNoteRoute'
import { quickNoteMatches } from '@/lib/quickNoteSearch'
import { strategyNavigationSearch } from '@/lib/strategyNavigation'
import { parseTradeFacets, serializeTradeFacets } from '@/lib/workbenchTrades'

const modules = {
  trades: { title: '交易日志', href: '/list' },
  board: { title: '交易看板', href: '/board' },
  cases: { title: '案例库', href: '/review-cases' },
  'weekly-review': { title: '周期复盘', href: '/weekly-review', alias: '周复盘' },
  'annual-review': { title: '年度趋势', href: '/weekly-review?tab=year' },
  dashboard: { title: '统计分析', href: '/dashboard' },
  'quick-notes': { title: '随记', href: QUICK_NOTES_PATH, alias: '随记库' },
  backtests: { title: '回测项目', href: '/backtests' },
  'review-session': { title: '随机复盘', href: '/review-session' },
  'paper-trades': { title: '模拟盘', href: '/list?kind=paper' },
  'live-history': { title: '历史实盘', href: '/list?liveStage=all' },
  'trade-trash': { title: '回收站', href: '/trade-trash' },
  'tag-library': { title: '标签库', href: '/settings/tags' },
  strategies: { title: '策略管理', href: '/settings/strategies' },
  risk: { title: '风险管理设置', href: '/settings/risk', alias: '风险管理' },
  playbook: { title: '交易系统手册', href: '/settings/review-assistant?section=playbook', alias: 'Playbook' },
  'assistant-settings': { title: '复盘助手设置', href: '/settings/review-assistant' },
  'profile-settings': { title: '个人资料设置', href: '/settings/profile' },
  shortcuts: { title: '快捷键设置', href: '/settings/shortcuts' },
  symbols: { title: '品种设置', href: '/settings/symbols' },
  'review-templates': { title: '复盘起稿设置', href: '/settings/review-templates' },
  'display-settings': { title: '显示设置', href: '/settings/display' },
  'data-settings': { title: '数据设置', href: '/settings/data' },
  updates: { title: '应用更新', href: '/settings/updates' },
  'import-data-health': { title: '导入数据健康', href: '/import-data-health' },
} as const

export type AssistantModule = keyof typeof modules
export const ASSISTANT_MODULES = Object.keys(modules) as AssistantModule[]

export type AssistantDestination =
  | { kind: 'module'; id: AssistantModule; query?: string }
  | { kind: 'note' | 'backtest' | 'strategy' | 'week'; id: string }

export interface AssistantNavigationReference {
  token: string
  label: string
  destination: AssistantDestination
  requested?: boolean
}

export interface AssistantNavigationData {
  quickNotes: readonly QuickNote[]
  backtestProjects: readonly BacktestProject[]
  strategies: readonly Strategy[]
  weeklyReviews: readonly WeeklyReview[]
  liveStages?: readonly LiveStage[]
}
export interface ResolvedAssistantLink {
  label: string
  href?: string
}

export function assistantModule(value: unknown): AssistantModule | undefined {
  return ASSISTANT_MODULES.find(id => id === value)
}

export function moduleTitle(id: AssistantModule) {
  return modules[id].title
}

export function registerAssistantReference(
  references: AssistantNavigationReference[], destination: AssistantDestination, label: string, requested = false,
) {
  const existing = references.find(item => item.destination.kind === destination.kind && item.destination.id === destination.id &&
    (item.destination.kind !== 'module' || (destination.kind === 'module' && item.destination.query === destination.query)))
  if (existing) {
    if (requested) existing.requested = true
    return { reference: existing.token, title: existing.label }
  }
  const token = 'REF' + (references.length + 1)
  references.push({ token, label, destination, ...(requested ? { requested } : {}) })
  return { reference: token, title: label }
}

export function weeklyReferenceLabel(review: WeeklyReview): string {
  return review.weekStart.slice(0, 4) + '年 · ' + formatWeeklyReviewRange(review.weekStart) + ' 周复盘'
}

function resolvedModule(id: AssistantModule, query: string | undefined, data: AssistantNavigationData) {
  const [path, defaults] = modules[id].href.split('?')
  const params = new URLSearchParams(defaults)
  const raw = new URLSearchParams(query)
  if (id === 'trades' || id === 'board' || id === 'cases' || id === 'paper-trades' || id === 'live-history') {
    const stage = raw.get('liveStage')
    if (stage && (id === 'trades' || id === 'board') &&
        (stage === 'all' || data.liveStages?.some(item => item.id === stage))) params.set('liveStage', stage)
    const facets = parseTradeFacets(raw)
    if (facets.strategyId && !data.strategies.some(item => item.id === facets.strategyId)) return undefined
    for (const [key, value] of new URLSearchParams(serializeTradeFacets(facets))) params.set(key, value)
  } else if (id === 'quick-notes') {
    const keyword = raw.get('q')?.trim()
    if (keyword) params.set('q', keyword.slice(0, 200))
  } else if (id === 'dashboard') {
    const range = raw.get('range')
    if (range === 'this-week' || range === 'this-month') params.set('range', range)
  }
  return params.size ? path + '?' + params.toString() : path
}

export function resolveAssistantDestination(destination: AssistantDestination, data: AssistantNavigationData): ResolvedAssistantLink | undefined {
  switch (destination.kind) {
    case 'module': {
      const id = assistantModule(destination.id)
      if (id) return { label: moduleTitle(id), href: resolvedModule(id, destination.query, data) }
      break
    }
    case 'note': {
      const note = data.quickNotes.find(item => item.id === destination.id)
      if (note) return { label: note.title, href: quickNotePath(note.id) }
      break
    }
    case 'backtest': {
      const project = data.backtestProjects.find(item => item.id === destination.id)
      if (project) return { label: project.name, href: projectPath(project.id) }
      break
    }
    case 'strategy': {
      const strategy = data.strategies.find(item => item.id === destination.id)
      if (strategy) return { label: strategy.name, href: '/list' + strategyNavigationSearch(strategy.id, '') }
      break
    }
    case 'week': {
      const review = data.weeklyReviews.find(item => item.id === destination.id && item.liveStageId && !item.legacyPeriodQuarantine)
      if (review) return {
        label: weeklyReferenceLabel(review),
        href: '/weekly-review?' + new URLSearchParams({ week: review.weekStart, review: review.id, liveStage: review.liveStageId! }),
      }
      break
    }
  }
  return undefined
}

export function assistantModuleLinks(data: AssistantNavigationData): ReadonlyMap<string, ResolvedAssistantLink> {
  return new Map(ASSISTANT_MODULES.flatMap(id => {
    const link = resolveAssistantDestination({ kind: 'module', id }, data)!
    const config = modules[id]
    return [[config.title, link] as const, ...('alias' in config ? [[config.alias, link] as const] : [])]
  }))
}

export function legacyAssistantReference(
  proposal: { path: string; search: string; label: string }, answer: string, data: AssistantNavigationData,
): AssistantNavigationReference | undefined {
  const id = ASSISTANT_MODULES.find(id => modules[id].href === proposal.path) ??
    (proposal.path === '/quick-notes' ? 'quick-notes' : undefined)
  if (!id) return undefined
  let label = proposal.label.trim() || moduleTitle(id)
  const raw = new URLSearchParams(proposal.search)
  const strategy = raw.get('strategy')
  if (strategy && !raw.has('strategyId')) raw.set('strategyId', strategy)
  let destination: AssistantDestination = { kind: 'module', id, query: raw.toString() }
  if (id === 'quick-notes') {
    const included = data.quickNotes.filter(note => note.title.length >= 4 && answer.includes(note.title))
    const hint = label.match(/[（(]([^）)]+)[）)]/)?.[1]?.split('·')[0].trim()
    const keyword = raw.get('q')?.trim() || hint
    const matches = included.length || !keyword ? included : data.quickNotes.filter(note =>
      quickNoteMatches(note, keyword) && legacyNoteDateMatches(note, label))
    if (matches.length === 1) return {
      token: 'LEGACY', label: matches[0].title, destination: { kind: 'note', id: matches[0].id }, requested: true,
    }
    label = keyword ? `搜索随记 · ${keyword}` : moduleTitle(id)
    destination = { kind: 'module', id, query: keyword ? new URLSearchParams({ q: keyword }).toString() : '' }
  }
  return { token: 'LEGACY', label, destination, requested: true }
}

function legacyNoteDateMatches(note: QuickNote, label: string) {
  const match = label.match(/(\d{1,2})月(\d{1,2})日/)
  if (!match) return true
  const day = match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0')
  return [note.createdAt, note.updatedAt].some(value => value.slice(5, 10) === day)
}

export function assistantLinksForAnswer(
  references: readonly AssistantNavigationReference[],
  text: string,
  data: AssistantNavigationData,
) {
  const links = new Map(assistantModuleLinks(data))
  const requested = new Map<string, ResolvedAssistantLink>()
  const labels = new Map<string, ResolvedAssistantLink[]>()
  for (const reference of references) {
    if (!reference?.destination || typeof reference.label !== 'string' || typeof reference.token !== 'string') continue
    const target = resolveAssistantDestination(reference.destination, data)
    const link = { label: reference.label, href: target?.href }
    const marker = '[[' + reference.token + ']]'
    links.set(marker, link)
    const exactLabel = (reference.destination.kind !== 'module' || !reference.destination.query) && target?.label
    for (const label of new Set([reference.label, exactLabel].filter((item): item is string => Boolean(item)))) {
      const matches = labels.get(label) ?? []
      matches.push(link)
      labels.set(label, matches)
    }
    if (link.href && reference.requested && !text.includes(marker) && !text.includes(reference.label) &&
        !(exactLabel && text.includes(exactLabel))) requested.set(link.href, link)
  }
  for (const [label, matches] of labels) {
    if (matches.length === 1) links.set(label, matches[0])
  }
  return { links, requested: [...requested.values()] }
}

export function assistantNavigationRequestName(question: string): string | undefined {
  const match = /^(?:请(?:帮我)?|帮我)?\s*(?:打开|跳转(?:到)?|进入)\s*(.+?)\s*[。！？?]?$/u.exec(question.trim())
  return match?.[1].replace(/^[《「“]|[》」”]$/g, '').trim()
}

export function directAssistantNavigation(name: string, data: AssistantNavigationData): AssistantNavigationReference | undefined {
  const module = ASSISTANT_MODULES.find(id => {
    const config = modules[id]
    return config.title === name || ('alias' in config && config.alias.toLowerCase() === name.toLowerCase())
  })
  if (module) return { token: 'REF1', label: moduleTitle(module), destination: { kind: 'module', id: module } }
  const matches = [
    ...data.quickNotes.filter(note => note.title === name).map(note => ({ kind: 'note' as const, id: note.id })),
    ...data.backtestProjects.filter(project => project.name === name).map(project => ({ kind: 'backtest' as const, id: project.id })),
    ...data.strategies.filter(strategy => strategy.name === name).map(strategy => ({ kind: 'strategy' as const, id: strategy.id })),
    ...data.weeklyReviews.filter(review => !review.legacyPeriodQuarantine && weeklyReferenceLabel(review) === name)
      .map(review => ({ kind: 'week' as const, id: review.id })),
  ]
  if (matches.length === 1) return { token: 'REF1', label: name, destination: matches[0] }
  return undefined
}
