import type { ReviewAnswer } from './contracts'

export const DEFAULT_AI_BASE_URL = 'https://api.deepseek.com'
export const PLAYBOOK_LIMIT = 2400
export const REVIEW_ASSISTANT_TOGGLE_EVENT = 'atlas:ai-toggle'
export const REVIEW_ASSISTANT_OPEN_EVENT = 'atlas:ai-open'

export const AGENT_CHANNELS = {
  playbook: 'review-assistant:playbook',
  agentStep: 'review-assistant:agent-step',
} as const

export const AGENT_MESSAGE_LIMIT = 64
export const AGENT_STEP_TOOL_CALL_LIMIT = 8

export type AgentContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }

export interface AgentToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export type AgentMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | AgentContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: AgentToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string }

export interface AgentToolDef {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export type AgentExecutionMode = 'confirm' | 'auto-light'
export type AgentThinkingMode = 'fast' | 'deep'

export interface AgentStepRequest {
  id: string
  messages: AgentMessage[]
  tools?: AgentToolDef[]
  maxTokens?: number
  thinkingMode?: AgentThinkingMode
  expectedEndpoint?: { name: string; baseUrl: string }
  independentChartRead?: true
}

export interface AgentStepResponse {
  content: string
  toolCalls: AgentToolCall[]
  finishReason: string | null
  usage?: { inputTokens: number; outputTokens: number; cachedTokens?: number }
}

/** 迷你对比条图卡片（由 compute_metrics 分组结果自动生成） */
export interface AssistantMetricBarItem {
  label: string
  winRate: number | null
  netUsd: number | null
  averageR: number | null
  count: number
}

export interface AssistantMetricChart {
  title: string
  dimension: 'strategy' | 'session' | 'symbol' | 'week'
  items: AssistantMetricBarItem[]
}

/** 工作台筛选联动提案 */
export interface AssistantWorkbenchProposal {
  label: string
  path: string
  search: string
  matchedCount: number
}

export interface AssistantRichExtras {
  toolSteps?: string[]
  charts?: AssistantMetricChart[]
  workbenchProposal?: AssistantWorkbenchProposal
  navigation?: import('./assistantNavigation').AssistantNavigationReference[]
  attachedImageCount?: number
  actionPlan?: import('./agentActionPlan').AgentActionPlan
  executionReceipt?: import('./agentActionPlan').AgentExecutionReceipt
}

export interface RichReviewAnswer extends ReviewAnswer {
  rich?: AssistantRichExtras
}

export const AI_PROVIDER_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    visionDefault: true,
  },
  {
    id: 'gemini',
    label: 'Google Gemini（支持看图）',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    visionDefault: true,
  },
  {
    id: 'openai',
    label: 'OpenAI（支持看图）',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'o4-mini'],
    visionDefault: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter（多模型/看图）',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['google/gemini-2.5-flash', 'anthropic/claude-3.7-sonnet', 'openai/gpt-4o'],
    visionDefault: true,
  },
] as const

export function normalizeAiBaseUrl(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined
  if (typeof input !== 'string') throw new Error('API 地址格式无效。')
  const trimmed = input.trim().replace(/\/+$/, '')
  if (!trimmed || trimmed === DEFAULT_AI_BASE_URL) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('请输入有效的 HTTPS API 地址。')
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('API 地址仅支持 https://（或本机 http://localhost）。')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('API 地址不能包含账号、查询参数或锚点。')
  }
  return trimmed
}

export function inferVisionSupport(model: string, baseUrl?: string): boolean {
  const lower = model.toLowerCase()
  if (/deepseek/.test(lower) && (!baseUrl || /^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(baseUrl)))
    return ['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp'].includes(lower)
  return /(gpt-4o|gpt-4\.1|gpt-5|o3|o4|gemini|claude-3|claude-4|claude-sonnet|claude-opus|qwen.*vl|vl|vision|pixtral)/i.test(lower)
}
