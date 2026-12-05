import { useEffect, useRef, useState } from 'react'
import { getJournalBridge } from '@/storage/runtime'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import {
  REVIEW_HISTORY_LIMIT, type ReviewActionDraft, type ReviewAnswer, type ReviewQuestion,
} from './contracts'
import type { AssistantContext, AssistantScope } from './conversationEvidence'
import type { ReadinessFilter } from './weeklyReviewQuestion'
import type { AssistantQuestionPlan } from './assistantQuestion'
import type { AutofillReceipt } from './verifiedAutofill'

export interface AssistantTurn {
  id: string
  question: string
  context: AssistantContext
  answer: ReviewAnswer
  source: 'atlas' | 'deepseek'
  plan: AssistantQuestionPlan
  scopeHint?: string
  readinessFilter?: ReadinessFilter
  autofill?: AutofillReceipt
}

export interface ChosenAction {
  turnId: string
  index: number
  draft: ReviewActionDraft
  scope: AssistantScope
}

interface Conversation {
  turns: AssistantTurn[]
  input: string
  chosen: ChosenAction | null
  excerpt: string
  includeExcerpt: boolean
  followUpRef?: string
}

interface QuestionAttempt {
  scopeKey: string
  request: ReviewQuestion
  question: string
  context: AssistantContext
  plan: AssistantQuestionPlan
  scopeHint?: string
  readinessFilter?: ReadinessFilter
}

type RequestStatus =
  | { kind: 'waiting'; attempt: QuestionAttempt }
  | { kind: 'error'; attempt: QuestionAttempt; message: string }
  | { kind: 'cancelled'; attempt: QuestionAttempt }

const empty: Conversation = { turns: [], input: '', chosen: null, excerpt: '', includeExcerpt: false }
const joinAnswer = (answer: ReviewAnswer) => answer.blocks.map(block => [
  block.title, block.text, ...(block.facts?.map(fact => `${fact.label} ${fact.value}`) ?? []),
].filter(Boolean).join(' · ')).join('\n').slice(0, 1800)

export function useAssistantConversation(scopeKey: string) {
  const api = getJournalBridge()?.reviewAssistant
  const [conversations, setConversations] = useState<Record<string, Conversation>>({})
  const [statuses, setStatuses] = useState<Record<string, RequestStatus | undefined>>({})
  const [resetting, setResetting] = useState(false)
  const active = useRef<QuestionAttempt | null>(null)
  const cancellingForReset = useRef(false)

  useEffect(() => () => {
    const request = active.current
    active.current = null
    if (request) void api?.cancel(request.request.id).catch(() => {})
  }, [api])

  useEffect(() => {
    const request = active.current
    if (!request || request.scopeKey === scopeKey) return
    active.current = null
    setStatuses(previous => ({
      ...previous, [request.scopeKey]: { kind: 'cancelled', attempt: request },
    }))
    void api?.cancel(request.request.id).catch(() => {})
  }, [api, scopeKey])

  const conversation = conversations[scopeKey] ?? empty
  const status = statuses[scopeKey]
  const hasHistory = Object.values(conversations).some(thread =>
    thread.turns.length || thread.input || thread.chosen || thread.excerpt || thread.includeExcerpt || thread.followUpRef) ||
    Object.values(statuses).some(Boolean)
  const update = (patch: Partial<Conversation>) => setConversations(previous => ({
    ...previous, [scopeKey]: { ...(previous[scopeKey] ?? empty), ...patch },
  }))
  const mark = (key: string, next: RequestStatus | undefined) =>
    setStatuses(previous => ({ ...previous, [key]: next }))
  const append = (key: string, turn: AssistantTurn) => setConversations(previous => {
    const current = previous[key] ?? empty
    return { ...previous, [key]: { ...current, turns: [...current.turns, turn] } }
  })

  const run = async (attempt: QuestionAttempt) => {
    if (!api || active.current || cancellingForReset.current) return
    active.current = attempt
    mark(attempt.scopeKey, { kind: 'waiting', attempt })
    try {
      const reply = await api.ask(attempt.request)
      if (active.current !== attempt) return
      if (!reply.ok) throw new Error(reply.error)
      append(attempt.scopeKey, { id: attempt.request.id, question: attempt.question, answer: reply.value,
        context: attempt.context, source: 'deepseek', plan: attempt.plan, scopeHint: attempt.scopeHint,
        readinessFilter: attempt.readinessFilter })
      mark(attempt.scopeKey, undefined)
    } catch (error) {
      if (active.current !== attempt) return
      mark(attempt.scopeKey, { kind: 'error', attempt, message: userFacingErrorMessage(error, '本次提问失败，请重试。') })
    } finally {
      if (active.current === attempt) active.current = null
    }
  }

  const submit = (plan: AssistantQuestionPlan, context: AssistantContext, response: ReviewAnswer | undefined, options: {
    scopeHint?: string; readinessFilter?: ReadinessFilter; autofill?: AutofillReceipt
  }) => {
    const question = conversation.input.trim()
    if (!question || active.current || cancellingForReset.current) return
    const prompt = plan.scope.kind === 'week' ? plan.scope.mode : context.summary.type
    const request: ReviewQuestion = {
      id: crypto.randomUUID(), prompt, question: plan.question, summary: context.summary, records: context.records,
      followUpRef: plan.followUpRef,
      history: conversation.turns.slice(-REVIEW_HISTORY_LIMIT)
        .map(turn => ({ question: turn.question, answer: joinAnswer(turn.answer) })),
    }
    update({ input: '', followUpRef: plan.followUpRef })
    if (response) {
      append(scopeKey, { id: request.id, question, answer: response, context, source: 'atlas', plan,
        scopeHint: options.scopeHint, readinessFilter: options.readinessFilter, autofill: options.autofill })
      mark(scopeKey, undefined)
    } else {
      void run({ scopeKey, context, request, plan, question, scopeHint: options.scopeHint, readinessFilter: options.readinessFilter })
    }
  }
  const cancel = () => {
    const request = active.current
    if (!request || request.scopeKey !== scopeKey) return
    active.current = null
    mark(scopeKey, { kind: 'cancelled', attempt: request })
    void api?.cancel(request.request.id).catch(() => {})
  }
  const retry = () => {
    if (!status || status.kind === 'waiting' || status.attempt.scopeKey !== scopeKey) return
    void run({ ...status.attempt, request: { ...status.attempt.request, id: crypto.randomUUID() } })
  }
  const reset = () => {
    const request = active.current
    active.current = null
    setConversations({})
    setStatuses({})
    if (request && api) {
      cancellingForReset.current = true
      setResetting(true)
      void api.cancel(request.request.id).catch(() => {}).finally(() => {
        cancellingForReset.current = false
        setResetting(false)
      })
    }
  }
  return {
    conversation, status, waiting: Object.values(statuses).some(state => state?.kind === 'waiting'),
    hasHistory, resetting, update, submit, cancel, retry, reset,
  }
}
