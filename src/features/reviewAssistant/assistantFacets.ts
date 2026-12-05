import type { Strategy } from '@/data/strategies'
import type { Trade } from '@/data/trades'
import { getTradeSessionMeta, SESSION_PRESETS, type SessionPresetValue } from '@/lib/tradeView'

export interface AssistantFacets {
  strategyIds: string[]
  sessions: string[]
}

const broadSessions = SESSION_PRESETS.filter(preset => !/Open|Close/.test(preset.value))
const aliases: Partial<Record<SessionPresetValue, RegExp>> = {
  'New York': /纽约(?:盘|时段)?|美盘|new\s*york(?:\s*session)?|ny\s*session/i,
  London: /伦敦(?:盘|时段)?|欧盘|london(?:\s*session)?/i,
  Asia: /亚盘|亚洲时段|东京盘|\basia(?:n)?\b/i,
  'Out of Session': /盘外(?:时段)?|非交易时段|out of session|outside session/i,
}

export function readAssistantFacets(question: string, strategies: readonly Pick<Strategy, 'id' | 'name'>[]) {
  let remaining = question
  const strategyIds: string[] = []
  for (const strategy of [...strategies].sort((a, b) => b.name.length - a.name.length)) {
    const parts = strategy.name.replace(/\s/g, '').split('').map(char => char.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&'))
    if (!parts.length) continue
    const pattern = new RegExp(parts.join('\\s*') + (/\d$/.test(strategy.name) ? '(?!\\d)' : ''), 'i')
    if (!pattern.test(remaining)) continue
    strategyIds.push(strategy.id)
    remaining = remaining.replace(pattern, '')
  }
  const sessions: string[] = []
  for (const preset of broadSessions) {
    const phases = SESSION_PRESETS.filter(phase => phase.kind === preset.kind && phase.value !== preset.value)
    const exact = phases.filter(phase => remaining.includes(phase.label) || remaining.toLowerCase().includes(phase.value.toLowerCase()))
    for (const phase of exact) {
      sessions.push(phase.label)
      remaining = remaining.replace(phase.label, '').replace(new RegExp(phase.value, 'i'), '')
    }
    const alias = aliases[preset.value]
    if (!alias?.test(remaining)) continue
    sessions.push(preset.label)
    remaining = remaining.replace(alias, '')
  }
  const allStrategies = /(?:全部|所有|不限)(?:的)?策略|全策略/.test(question)
  const allSessions = /(?:全部|所有|不限)(?:的)?(?:交易)?时段|全时段/.test(question)
  return { strategyIds, sessions, allStrategies, allSessions, remaining: remaining.replace(
    /(?:全部|所有|不限)(?:的)?(?:策略|(?:交易)?时段)|全策略|全时段/g, '',
  ) }
}

export function assistantSession(trade: Trade) {
  const session = getTradeSessionMeta(trade)
  const broad = session && (broadSessions.find(preset => preset.kind === session.kind)?.label ?? session.label)
  return session && broad ? { specific: session.label, broad } : null
}

export function matchesAssistantFacets(trade: Trade, facets: AssistantFacets) {
  if (facets.strategyIds.length && !facets.strategyIds.includes(trade.strategyId)) return false
  if (!facets.sessions.length) return true
  const session = assistantSession(trade)
  return Boolean(session && (facets.sessions.includes(session.specific) || facets.sessions.includes(session.broad)))
}
