import type { ReviewAnswer } from './contracts'
import type { AgentExecutionMode, AgentThinkingMode, RichReviewAnswer } from './agentContracts'
import type { AssistantScope } from './conversationEvidence'
import type { AssistantQuestionPlan } from './assistantQuestion'
import type { ReadinessFilter } from './weeklyReviewQuestion'
import type { ChosenAction } from './useAssistantConversation'

const HISTORY_PREFIX = 'atlas.reviewAssistant.history.v1.'
const LAYOUT_KEY = 'atlas.reviewAssistant.layout.v1'
const AGENT_PREF_KEY = 'atlas.reviewAssistant.agentPref.v1'
const MAX_SCOPES = 20
const MAX_TURNS_PER_SCOPE = 12

export interface AssistantAgentPref {
  thinkingMode: AgentThinkingMode
  executionMode: AgentExecutionMode
}

const DEFAULT_AGENT_PREF: AssistantAgentPref = {
  thinkingMode: 'fast',
  executionMode: 'confirm',
}

function stripNonSerializableAnswer(answer: ReviewAnswer): ReviewAnswer {
  const richAnswer = answer as RichReviewAnswer
  if (!richAnswer.rich?.executionReceipt?.rollback) return answer
  const { rollback: _rollback, ...serializableReceipt } = richAnswer.rich.executionReceipt
  return {
    ...richAnswer,
    rich: {
      ...richAnswer.rich,
      executionReceipt: serializableReceipt,
    },
  } as ReviewAnswer
}

export interface PersistedTurn {
  id: string
  question: string
  answer: ReviewAnswer
  source: 'atlas' | 'deepseek'
  plan: AssistantQuestionPlan
  evidenceTradeIds?: Record<string, string>
  scopeHint?: string
  readinessFilter?: ReadinessFilter
}

export interface PersistedConversation {
  scopeKey: string
  scopeLabel: string
  scope: AssistantScope
  updatedAt: number
  turns: PersistedTurn[]
  chosen: ChosenAction | null
  followUpRef?: string
}

export interface AssistantLayoutPref {
  mode: 'floating' | 'docked'
  dockedWidth: number
}

const DEFAULT_LAYOUT: AssistantLayoutPref = { mode: 'floating', dockedWidth: 440 }

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

export function hashLibraryIdentity(identity: string): string {
  let hash = 2166136261
  for (let i = 0; i < identity.length; i++) {
    hash ^= identity.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

export function loadPersistedConversations(libraryKey: string): Record<string, PersistedConversation> {
  const storage = safeStorage()
  if (!storage || !libraryKey) return {}
  try {
    const raw = storage.getItem(HISTORY_PREFIX + libraryKey)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return {}
    const map: Record<string, PersistedConversation> = {}
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const candidate = item as Partial<PersistedConversation>
      if (typeof candidate.scopeKey !== 'string' || !candidate.scopeKey ||
        !candidate.scope || typeof candidate.scope !== 'object' ||
        !Array.isArray(candidate.turns)) continue
      map[candidate.scopeKey] = {
        scopeKey: candidate.scopeKey,
        scopeLabel: typeof candidate.scopeLabel === 'string' && candidate.scopeLabel ? candidate.scopeLabel : '历史对话',
        scope: candidate.scope,
        updatedAt: typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt) ? candidate.updatedAt : Date.now(),
        turns: candidate.turns.slice(-MAX_TURNS_PER_SCOPE).map(turn => ({
          ...turn, answer: stripNonSerializableAnswer(turn.answer),
        })),
        chosen: candidate.chosen ?? null,
        ...(typeof candidate.followUpRef === 'string' ? { followUpRef: candidate.followUpRef } : {}),
      }
    }
    return map
  } catch {
    return {}
  }
}

export function savePersistedConversations(libraryKey: string, items: PersistedConversation[]): void {
  const storage = safeStorage()
  if (!storage || !libraryKey) return
  try {
    const trimmed = [...items]
      .filter(item => item.turns.length > 0 || item.chosen !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SCOPES)
      .map(item => ({
        ...item,
        turns: item.turns.slice(-MAX_TURNS_PER_SCOPE).map(turn => ({
          ...turn,
          answer: stripNonSerializableAnswer(turn.answer),
        })),
      }))
    if (!trimmed.length) {
      storage.removeItem(HISTORY_PREFIX + libraryKey)
      return
    }
    const key = HISTORY_PREFIX + libraryKey
    const value = JSON.stringify(trimmed)
    if (storage.getItem(key) !== value) storage.setItem(key, value)
  } catch {
    // 忽略配额溢出等本地存储异常
  }
}

export function readAssistantLayoutPref(): AssistantLayoutPref {
  const storage = safeStorage()
  if (!storage) return DEFAULT_LAYOUT
  try {
    const raw = storage.getItem(LAYOUT_KEY)
    if (!raw) return DEFAULT_LAYOUT
    const parsed = JSON.parse(raw) as Partial<AssistantLayoutPref> | null
    const mode = parsed?.mode === 'docked' ? 'docked' : 'floating'
    const width = typeof parsed?.dockedWidth === 'number' && Number.isFinite(parsed.dockedWidth)
      ? Math.min(680, Math.max(360, Math.round(parsed.dockedWidth)))
      : DEFAULT_LAYOUT.dockedWidth
    return { mode, dockedWidth: width }
  } catch {
    return DEFAULT_LAYOUT
  }
}

export function saveAssistantLayoutPref(pref: AssistantLayoutPref): void {
  const storage = safeStorage()
  if (!storage) return
  try {
    storage.setItem(LAYOUT_KEY, JSON.stringify({
      mode: pref.mode === 'docked' ? 'docked' : 'floating',
      dockedWidth: Math.min(680, Math.max(360, Math.round(pref.dockedWidth))),
    }))
  } catch {
    // ignore
  }
}

export function readAssistantAgentPref(): AssistantAgentPref {
  const storage = safeStorage()
  if (!storage) return DEFAULT_AGENT_PREF
  try {
    const raw = storage.getItem(AGENT_PREF_KEY)
    if (!raw) return DEFAULT_AGENT_PREF
    const parsed = JSON.parse(raw) as Partial<AssistantAgentPref> | null
    return {
      thinkingMode: parsed?.thinkingMode === 'deep' ? 'deep' : 'fast',
      executionMode: parsed?.executionMode === 'auto-light' ? 'auto-light' : 'confirm',
    }
  } catch {
    return DEFAULT_AGENT_PREF
  }
}

export function saveAssistantAgentPref(pref: AssistantAgentPref): void {
  const storage = safeStorage()
  if (!storage) return
  try {
    storage.setItem(AGENT_PREF_KEY, JSON.stringify({
      thinkingMode: pref.thinkingMode === 'deep' ? 'deep' : 'fast',
      executionMode: pref.executionMode === 'auto-light' ? 'auto-light' : 'confirm',
    }))
  } catch {
    // ignore
  }
}
