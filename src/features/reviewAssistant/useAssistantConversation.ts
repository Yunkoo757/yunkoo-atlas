import { interpretCohortQuestion, recentReviewRows, selectCohort, timingPreview, investigateTiming, type CohortSelection } from './cohortReview'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getJournalBridge } from '@/storage/runtime'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { useStore } from '@/store/useStore'
import {
  REVIEW_HISTORY_LIMIT, type ReviewActionDraft, type ReviewAnswer, type ReviewQuestion,
} from './contracts'
import { assistantScopeKey, type AssistantContext, type AssistantScope } from './conversationEvidence'
import type { ReadinessFilter } from './weeklyReviewQuestion'
import type { AssistantQuestionPlan } from './assistantQuestion'
import type { AutofillReceipt } from './verifiedAutofill'
import type { RecordRepairPreview } from './recordRepair'
import {
  loadPersistedConversations, savePersistedConversations, type PersistedConversation,
} from './conversationStorage'
import { runReviewAgentLoop } from './agentLoop'
import { buildManualReviewAnswer, requestedManualReview, requestsAtlasOperation } from './manualReviewEvidence'
import { filterModelFinancialClaims } from './verifiedAgentFacts'
import type { ToolExecutionEnv } from './assistantTools'
import type { AgentExecutionMode, AgentThinkingMode, RichReviewAnswer } from './agentContracts'
import type { AgentExecutionReceipt } from './agentActionPlan'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'
import { clearTimingCheckpoint, resumeTimingLabel, timingCheckpoint } from './timingCheckpoint'
import { historicalRuleResolver, indexSystemRules } from './systemRules'
import { loadTradeVisionAssets } from './tradeImageEvidence'
import { compareNoteReasoning, type NoteComparison, reviewPatternAnswer } from './reviewPatterns'
import { assessReviewNote } from './reviewNoteAssessment'
import { compareCase, compareCaseImages } from './confirmedCase'
import { planRecordOperations } from './assistantBatchIntent'
import { caseImageConsentKey, CASE_IMAGE_CONSENT, runSystemReview, systemReviewAssetIds, systemReviewAnswer, type SystemReviewRequest } from './systemReview'
import type { FeedbackCitation } from './feedbackMemory'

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
  pendingAutofill?: RecordRepairPreview[]
}

export interface ChosenAction {
  turnId: string
  index: number
  draft: ReviewActionDraft
  scope: AssistantScope
}

export interface RecentConversationSummary {
  scopeKey: string
  scopeLabel: string
  scope: AssistantScope
  turnCount: number
  updatedAt: number
  unread: boolean
  waiting: boolean
}

interface Conversation {
  turns: AssistantTurn[]
  input: string
  chosen: ChosenAction | null
  excerpt: string
  excerptManual: boolean
  includeExcerpt: boolean
  includeImages: boolean
  followUpRef?: string
  scope?: AssistantScope
  scopeLabel?: string
  updatedAt: number
}

interface QuestionAttempt {
  scopeKey: string
  scopeLabel: string
  request: ReviewQuestion
  question: string
  context: AssistantContext
  plan: AssistantQuestionPlan
  scopeHint?: string
  readinessFilter?: ReadinessFilter
  replaceTurnId?: string
  visionImages?: string[]
  customPrompt?: string
  playbook?: string
  thinkingMode?: AgentThinkingMode
  executionMode?: AgentExecutionMode
  noteComparison?: NoteComparison
  interpret?: {model:CohortSelection['model'];vision:boolean}
  cohort?: CohortSelection
  systemReview?: SystemReviewRequest
  feedback?: readonly FeedbackCitation[]
}

export type RequestStatus =
  | { kind: 'waiting'; attempt: QuestionAttempt; streamPhase: 'connecting' | 'streaming'; streamText: string; toolStepLabel?: string }
  | { kind: 'error'; attempt: QuestionAttempt; message: string }
  | { kind: 'cancelled'; attempt: QuestionAttempt }

const empty: Conversation = {
  turns: [], input: '', chosen: null, excerpt: '', excerptManual: false, includeExcerpt: false, includeImages: false, updatedAt: 0,
}

const joinAnswer = (answer: ReviewAnswer) => answer.blocks.map(block => [
  block.title, block.text, ...(block.facts?.map(fact => `${fact.label} ${fact.value}`) ?? []),
].filter(Boolean).join(' · ')).join('\n').slice(0, 1800)

const includeInModelHistory = (turn: AssistantTurn) => !turn.answer.feedbackDraft && !turn.answer.savedFeedback &&
  !turn.answer.appliedFeedback?.length && !turn.answer.feedbackContext

export function useAssistantConversation(options: {
  scopeKey: string
  scope: AssistantScope
  scopeLabel: string
  libraryKey: string
  agentEnv: ToolExecutionEnv
  thinkingMode?: AgentThinkingMode
  executionMode?: AgentExecutionMode
  onPlaybookUpdated?: () => void
  rebuildContext: (scope: AssistantScope, plan: AssistantQuestionPlan) => AssistantContext | null
}) {
  const {
    scopeKey, scope, scopeLabel, libraryKey, agentEnv,
    thinkingMode = 'fast', executionMode = 'confirm', onPlaybookUpdated, rebuildContext,
  } = options
  const api = getJournalBridge()?.reviewAssistant
  const [conversations, setConversations] = useState<Record<string, Conversation>>({})
  const [statuses, setStatuses] = useState<Record<string, RequestStatus | undefined>>({})
  const [unreadScopes, setUnreadScopes] = useState<ReadonlySet<string>>(() => new Set())
  const [resetting, setResetting] = useState(false)
  const active = useRef<QuestionAttempt | null>(null)
  const activeScopeKeyRef = useRef(scopeKey)
  activeScopeKeyRef.current = scopeKey
  const cancellingForReset = useRef(false)
  const loadedLibraryRef = useRef<string>('')
  const rebuildRef = useRef(rebuildContext)
  rebuildRef.current = rebuildContext
  const agentEnvRef = useRef(agentEnv)
  agentEnvRef.current = agentEnv
  const onPlaybookUpdatedRef = useRef(onPlaybookUpdated)
  onPlaybookUpdatedRef.current = onPlaybookUpdated

  // 从本机按资料库隔离恢复最近对话
  useEffect(() => {
    if (!libraryKey || loadedLibraryRef.current === libraryKey) return
    loadedLibraryRef.current = libraryKey
    const stored = loadPersistedConversations(libraryKey)
    const restored: Record<string, Conversation> = {}
    const activeTrades = new Map(agentEnvRef.current.trades.filter(trade => !trade.deletedAt).map(trade => [trade.id, trade]))
    const activeByRef = new Map([...activeTrades.values()].map(trade => [trade.ref.toUpperCase(), trade]))
    for (const [key, item] of Object.entries(stored)) {
      const turns: AssistantTurn[] = []
      for (const turn of item.turns) {
        const ctx = rebuildRef.current(turn.plan.scope, turn.plan)
        if (!ctx) continue
        const tradesByAlias = turn.evidenceTradeIds ? Object.fromEntries(Object.entries(turn.evidenceTradeIds).flatMap(([alias, id]) => {
          const trade = activeTrades.get(id)
          return trade ? [[alias, trade]] : []
        })) : turn.source === 'deepseek' ? Object.fromEntries(turn.answer.blocks.flatMap(block => block.evidence).flatMap(ref => {
          const trade = activeByRef.get(ref.toUpperCase())
          return trade ? [[ref, trade]] : []
        })) : ctx.tradesByAlias
        const selection = turn.answer.cohortSelection
        if (selection && turn === item.turns.at(-1)) {
          const {count} = timingCheckpoint(libraryKey,key,selection)
          if (count) turn.answer = {...turn.answer,followUps:[resumeTimingLabel(count,selection.rows.length)]}
        }
        turns.push({ ...turn, context: { ...ctx, tradesByAlias } })
      }
      if (turns.length || item.chosen) {
        restored[key] = {
          ...empty,
          turns,
          chosen: item.chosen,
          followUpRef: item.followUpRef,
          scope: item.scope,
          scopeLabel: item.scopeLabel,
          updatedAt: item.updatedAt,
        }
      }
    }
    if (Object.keys(restored).length) {
      setConversations(previous => ({ ...restored, ...previous }))
    }
  }, [libraryKey])

  const lastArchive = useRef<{ library: string; threads: Record<string, Conversation> } | null>(null)
  // 输入草稿变化无需重新构建或同步写入整个历史。

  useEffect(() => {
    if (!libraryKey || loadedLibraryRef.current !== libraryKey) return
    const last = lastArchive.current
    lastArchive.current = { library: libraryKey, threads: conversations }
    if (last?.library === libraryKey && Object.keys(last.threads).length === Object.keys(conversations).length &&
      Object.entries(conversations).every(([key, thread]) => {
        const old = last.threads[key]
        return old && old.turns === thread.turns && old.chosen === thread.chosen && old.scope === thread.scope &&
          old.scopeLabel === thread.scopeLabel && old.updatedAt === thread.updatedAt && old.followUpRef === thread.followUpRef
      })) return
    const items: PersistedConversation[] = []
    for (const [key, thread] of Object.entries(conversations)) {
      if (!thread.scope || (!thread.turns.length && !thread.chosen)) continue
      items.push({
        scopeKey: key,
        scopeLabel: thread.scopeLabel || '复盘对话',
        scope: thread.scope,
        updatedAt: thread.updatedAt || Date.now(),
        turns: thread.turns.map(turn => ({
          id: turn.id,
          question: turn.question,
          answer: turn.answer,
          source: turn.source,
          plan: turn.plan,
          evidenceTradeIds: Object.fromEntries([...new Set([
            ...turn.answer.blocks.flatMap(block => block.evidence),
            ...turn.answer.actions.flatMap(action => action.evidence),
            ...(turn.answer.relatedEvidence ?? []),
          ])].flatMap(alias => {
            const trade = turn.context.tradesByAlias[alias]
            return trade ? [[alias, trade.id]] : []
          })),
          ...(turn.scopeHint ? { scopeHint: turn.scopeHint } : {}),
          ...(turn.readinessFilter ? { readinessFilter: turn.readinessFilter } : {}),
        })),
        chosen: thread.chosen,
        ...(thread.followUpRef ? { followUpRef: thread.followUpRef } : {}),
      })
    }
    savePersistedConversations(libraryKey, items)
  }, [conversations, libraryKey])

  useEffect(() => () => {
    const request = active.current
    active.current = null
    if (request) void api?.cancel(request.request.id).catch(() => {})
  }, [api])

  useEffect(() => {
    setUnreadScopes(previous => {
      if (!previous.has(scopeKey)) return previous
      const next = new Set(previous)
      next.delete(scopeKey)
      return next
    })
  }, [scopeKey])

  // 监听主进程推送的流式生成事件
  useEffect(() => {
    if (!api?.onStream) return
    return api.onStream(event => {
      const current = active.current
      if (!current || current.request.id !== event.id) return
      setStatuses(previous => {
        const existing = previous[current.scopeKey]
        if (!existing || existing.kind !== 'waiting' || existing.attempt.request.id !== event.id) return previous
        return {
          ...previous,
          [current.scopeKey]: {
            ...existing,
            streamPhase: event.phase,
            streamText: event.previewText !== undefined ? event.previewText : existing.streamText,
            ...(event.previewText ? { toolStepLabel: undefined } : {}),
          },
        }
      })
    })
  }, [api])

  const conversation = conversations[scopeKey] ?? empty
  const status = statuses[scopeKey]
  const waitingEntry = Object.values(statuses).find((state): state is Extract<RequestStatus, { kind: 'waiting' }> => state?.kind === 'waiting')
  const waiting = Boolean(waitingEntry)
  const waitingElsewhere = waitingEntry && waitingEntry.attempt.scopeKey !== scopeKey
    ? { scopeKey: waitingEntry.attempt.scopeKey, scopeLabel: waitingEntry.attempt.scopeLabel, scope: waitingEntry.attempt.plan.scope }
    : null

  const hasCurrentHistory = Boolean(
    conversation.turns.length || conversation.input || conversation.chosen ||
    conversation.excerpt || conversation.includeExcerpt || conversation.followUpRef || status,
  )

  const recentConversations = useMemo<RecentConversationSummary[]>(() => {
    const list: RecentConversationSummary[] = []
    for (const [key, thread] of Object.entries(conversations)) {
      const st = statuses[key]
      const isWaitingHere = st?.kind === 'waiting'
      if (!thread.scope || (!thread.turns.length && !isWaitingHere)) continue
      list.push({
        scopeKey: key,
        scopeLabel: thread.scopeLabel || '复盘对话',
        scope: thread.scope,
        turnCount: thread.turns.length,
        updatedAt: thread.updatedAt,
        unread: unreadScopes.has(key),
        waiting: isWaitingHere,
      })
    }
    return list.sort((a, b) => Number(b.waiting) - Number(a.waiting) || Number(b.unread) - Number(a.unread) || b.updatedAt - a.updatedAt)
  }, [conversations, statuses, unreadScopes])

  const update = useCallback((patch: Partial<Conversation>, targetKey = scopeKey) => {
    setConversations(previous => ({
      ...previous,
      [targetKey]: {
        ...(previous[targetKey] ?? empty),
        ...patch,
        scope: patch.scope ?? previous[targetKey]?.scope ?? (targetKey === scopeKey ? scope : undefined),
        scopeLabel: patch.scopeLabel ?? previous[targetKey]?.scopeLabel ?? (targetKey === scopeKey ? scopeLabel : undefined),
      },
    }))
  }, [scopeKey, scope, scopeLabel])

  const mark = (key: string, next: RequestStatus | undefined) =>
    setStatuses(previous => ({ ...previous, [key]: next }))

  const appendOrReplace = (key: string, turn: AssistantTurn, replaceTurnId?: string, targetScope?: AssistantScope, targetLabel?: string) => {
    setConversations(previous => {
      const current = previous[key] ?? empty
      const turns = replaceTurnId
        ? current.turns.map(item => item.id === replaceTurnId ? turn : item)
        : [...current.turns, turn]
      return {
        ...previous,
        [key]: {
          ...current,
          turns,
          scope: targetScope ?? current.scope ?? scope,
          scopeLabel: targetLabel ?? current.scopeLabel ?? scopeLabel,
          updatedAt: Date.now(),
        },
      }
    })
  }

  const run = async (attempt: QuestionAttempt) => {
    if (!api || active.current || cancellingForReset.current) return
    active.current = attempt
    mark(attempt.scopeKey, { kind: 'waiting', attempt, streamPhase: 'connecting', streamText: '' })
    const session = useStore.getState().librarySession
    const isCurrent = () => active.current === attempt && useStore.getState().librarySession === session
    const onProgress = (label: string) => {
      if (!isCurrent()) return
      setStatuses(previous => {
        const current = previous[attempt.scopeKey]
        if (current?.kind !== 'waiting') return previous
        return { ...previous, [attempt.scopeKey]: { ...current, toolStepLabel: label } }
      })
    }
    try {
      let answer: RichReviewAnswer
      let finalContext = attempt.context
      const askWithoutTools = async () => {
        if (requestsAtlasOperation(attempt.question)) {
          throw new Error('当前模型无法调用 Atlas 工具，本次没有执行修改。请在模型设置中核对工具调用支持。')
        }
        const reply = await api.ask(attempt.request)
        if (!reply.ok) throw new Error(reply.error)
        return {
          ...reply.value,
          blocks: reply.value.blocks.map(block => filterModelFinancialClaims(block, attempt.request.records)),
        }
      }

      const callModel = async (step: import('./agentContracts').AgentStepRequest) => {
        if (!isCurrent()) throw new Error('已取消本次核对。')
        if (!api.agentStep) throw new Error('当前客户端无法连接核对模型。')
        const reply = await api.agentStep(step)
        if (!reply.ok) throw new Error(reply.error)
        return reply.value
      }
      const manualReview = requestedManualReview(attempt.plan)
      const interpretation = attempt.interpret && await interpretCohortQuestion(attempt.question,attempt.request.id,attempt.interpret.model,callModel)
      if (attempt.noteComparison) {
        answer = await compareNoteReasoning(attempt.noteComparison,agentEnvRef.current.trades,attempt.request.id,callModel)
        answer.noteComparison = attempt.noteComparison
        const ids = new Set(attempt.noteComparison.excerpts.map(row=>row.id))
        finalContext = {...attempt.context,tradesByAlias:{...attempt.context.tradesByAlias,
          ...Object.fromEntries(agentEnvRef.current.trades.filter(t=>ids.has(t.id)).map(t=>[t.ref,t]))}}
      } else if (interpretation === 'timing' && attempt.interpret) {
        const {rows} = recentReviewRows(attempt.context,attempt.question,10)
        const selection = attempt.interpret.vision ? selectCohort(rows,attempt.question,attempt.interpret.model) : undefined
        answer = timingPreview(selection,rows.length,attempt.scopeHint ?? '所选范围')
      } else if (attempt.cohort) {
        const env = agentEnvRef.current
        const versions = await api.listSystemRules?.()
        if (!versions?.ok) throw new Error(versions?.error ?? '无法读取历史规则。')
        const names = new Map(env.strategies.map(s=>[s.id,s.name]))
        const result = await investigateTiming(attempt.cohort,versions.value,useStore.getState().trades,id=>names.get(id),attempt.request.id,callModel,isCurrent,onProgress,
          timingCheckpoint(libraryKey,attempt.scopeKey,attempt.cohort))
        answer = result.answer
        finalContext = {...attempt.context,tradesByAlias:{...attempt.context.tradesByAlias,...result.tradesByAlias}}
      } else if (attempt.plan.reviewTask?.kind === 'patterns' || interpretation === 'notes') {
        const result = reviewPatternAnswer(attempt.context,attempt.scopeHint ?? '所选范围',attempt.plan.question)
        answer = result.answer
        finalContext = result.context
      } else if (attempt.systemReview) {
        const review = attempt.systemReview
        const history = review.trade ? await api.listSystemRules?.() : undefined
        if (history && !history.ok) throw new Error(history.error)
        const ruleAt = history?.ok && history.value.length ? historicalRuleResolver(history.value) : undefined
        const chosen = review.trade && ruleAt?.(review.ruleInstant ?? review.trade.openedAt)
        const loaded = chosen ? {ok:true as const,value:chosen.version ?? null} : await api.readSystemRules?.(review.versionId)
        if (loaded && !loaded.ok) throw new Error(loaded.error)
        if (chosen && (!chosen.version || (review.versionId && review.versionId !== chosen.version.id))) {
          answer = systemReviewAnswer('历史规则待核实',chosen.version ? '适用的手册版本已变化，请重新发起本笔复盘并核对发送范围。' : chosen.reason,
            {recordId:review.trade?.id,openSettings:true})
        } else if (review.assessNote && review.trade) {
          const candidate = review.candidate
          if (candidate) {
            const memory = await api.listFeedbackMemories?.()
            if (!memory?.ok || !memory.value.items.some(item => item.active && item.id === candidate.id && item.revision === candidate.revision)) review.candidate = undefined
          }
          if (review.caseOnly && review.candidate && review.model && review.supportsVision && !review.compareImages && systemReviewAssetIds(review.trade).length) {
            answer = systemReviewAnswer('核对复盘正文与案例',
              '发现同导航的已确认案例 '+review.candidate.sourceRef+'。允许后会向 '+review.model.name+' 发送本笔复盘、双方各最多两张原图及对应规则。',
              {kind:'noteAssessment',recordId:review.trade.id,reviewQuestion:review.question,versionId:loaded?.value?.id,
                confirmImages:true,caseConsent:caseImageConsentKey(review.candidate,review.trade,review.model)},CASE_IMAGE_CONSENT)
          } else {
            answer = await assessReviewNote(review,loaded?.value ?? undefined,attempt.request.id,callModel,isCurrent, history?.ok ? history.value : undefined, agentEnvRef.current.trades)
          }
        } else if (!loaded?.value) {
          answer = systemReviewAnswer('选择交易系统手册', review.versionId ? '本次核对的手册版本无法读取。' : '首次使用请导入您的 Markdown 手册。',
            { recordId: review.trade?.id, openSettings: true })
        } else {
          review.versionId = loaded.value.id
          answer = await runSystemReview(attempt.request.id, review, loaded.value, callModel, isCurrent)
        }
        if (chosen?.version && loaded?.value && !(review.assessNote && review.seeImages) && (!review.versionId || review.versionId === chosen.version.id)) {
          answer.blocks.push({text:chosen.reason,evidence:[],verified:true})
        }
        if (loaded?.value && (!review.versionId || review.versionId === loaded.value.id)) {
          const candidate = review.candidate
          if (candidate && review.trade && review.model && (!review.assessNote || review.caseOnly) && !answer.systemReview?.confirmImages && isCurrent()) {
            const liveMemory = await api.listFeedbackMemories?.()
            const stillActive = liveMemory?.ok && liveMemory.value.items.some(item =>
              item.id === candidate.id && item.revision === candidate.revision && item.active)
            const historical = stillActive && candidate.example.versionId !== loaded.value.id
              ? await api.readSystemRules?.(candidate.example.versionId) : undefined
            const version = candidate.example.versionId === loaded.value.id ? loaded.value : historical?.ok ? historical.value : undefined
            const rule = stillActive && version && indexSystemRules(version.markdown).excerpts.find(row =>
              row.navigation === 4 && row.id === candidate.example.ruleId)
            const current = [stripNoteToPlainText(review.trade.note).slice(0, 1400),
              ...answer.systemReview?.evidence?.flatMap(row => row.observation ? [row.observation] : []) ?? []].filter(Boolean).join('\n')
            if (rule && version && (current || review.compareImages) && isCurrent()) {
              try {
                const pair = review.compareImages && review.supportsVision ? await Promise.all([
                  loadTradeVisionAssets(candidate.example.assetIds.slice(0, 2), isCurrent),
                  loadTradeVisionAssets(systemReviewAssetIds(review.trade).slice(0, 2), isCurrent),
                ]) : undefined
                if (!isCurrent()) return
                const comparison = pair ? await compareCaseImages(candidate, rule, version.label, pair[0], pair[1], callModel, attempt.request.id, review.model)
                  : await compareCase(candidate, rule, version.label, current, callModel, attempt.request.id, review.model)
                if (comparison.rows.length) {
                  answer.systemReview = { ...answer.systemReview, comparison }
                  if (pair && review.caseOnly && !review.assessNote) answer.blocks = [{ title: '导航 4 · 原图对照', text: '展开每项依据，可以核对两笔观察并打开对应原图。', evidence: [] }]
                  if (!review.supportsVision && !review.assessNote) answer.blocks = [{ title: '导航 4 · 记录对照', text: '本次依据登记文字与已确认纠正比较条件。原图可在下方查看，图上结构仍待核对。', evidence: [] }]
                }
                else if (pair) {
                  answer.systemReview = { ...answer.systemReview, comparison, needsEvidence: true }
                  if (review.caseOnly && !review.assessNote) answer.blocks = []
                  answer.blocks.push({ title: '案例对照 · 证据不足', text: '两张原图不足以核实所引条件。请补一张能看清关键结构和决策时点的截图。', evidence: [] })
                } else answer.blocks.push({ text: '已查到同导航的案例，但现有记录不足以核实可引用的相同或不同条件。', evidence: [] })
                if (version.id !== loaded.value.id && comparison.rows.length) answer.blocks.push({
                  text: '原案例引用的是旧版规则。此次对照仅说明两笔记录的异同。', evidence: [], verified: true })
              } catch (error) {
                if (!isCurrent()) return
                answer.blocks.push({ text: userFacingErrorMessage(error, '案例对照未完成，请重新核对这笔。'), evidence: [] })
              }
            }
          }
        }
        const suffix = review.question.match(/(?:这笔|当前记录|当前案例|这条)[，,]\s*(?:再|并|然后)?(.+)$/u)?.[1]
        if (review.trade && suffix && requestsAtlasOperation(suffix)) {
          const proposal = planRecordOperations(suffix, review.trade, agentEnvRef.current)
          if (proposal?.rich?.actionPlan) {
            answer = { ...answer, rich: proposal.rich, blocks: [...answer.blocks, ...proposal.blocks] }
          } else {
            answer.blocks.push({ title: '待处理的操作', text: suffix, evidence: [], verified: true })
          }
        }
      } else if (manualReview && !attempt.feedback?.length) {
        const review = buildManualReviewAnswer(attempt.context, agentEnvRef.current.trades, manualReview)
        answer = review.answer
        finalContext = review.context
      } else if (api.agentStep) {
        try {
          const result = await runReviewAgentLoop({
            requestId: attempt.request.id,
            question: attempt.question,
            scopeLabel: attempt.scopeLabel,
            context: attempt.context,
            scope: attempt.plan.scope,
            focus: attempt.plan,
            history: attempt.request.history,
            customPrompt: attempt.customPrompt,
            playbook: attempt.playbook,
            feedback: attempt.feedback,
            visionImages: attempt.visionImages,
            thinkingMode: attempt.thinkingMode ?? thinkingMode,
            executionMode: attempt.executionMode ?? executionMode,
            env: agentEnvRef.current,
            isAborted: () => !isCurrent(),
            onProgress,
            callStep: async step => {
              const reply = await api.agentStep!(step)
              if (!reply.ok) throw new Error(reply.error)
              return reply.value
            },
          })
          answer = result.answer
          finalContext = result.mergedContext
          if (result.answer.rich?.executionReceipt?.autoExecuted &&
            result.answer.rich.actionPlan?.items.some(i => i.payload.kind === 'update_playbook')) {
            onPlaybookUpdatedRef.current?.()
          }
        } catch (agentError) {
          // 如果目标端点不支持 tool-calling（例如特定兼容代理报 400）且未附带图片，优雅降级到传统 ask
          const msg = agentError instanceof Error ? agentError.message : ''
          if (!attempt.visionImages?.length && /拒绝了请求|模型名称/.test(msg) && active.current === attempt) {
            answer = await askWithoutTools()
          } else {
            throw agentError
          }
        }
      } else {
        answer = await askWithoutTools()
      }

      if (!isCurrent()) return
      appendOrReplace(attempt.scopeKey, {
        id: attempt.request.id,
        question: attempt.question,
        answer,
        context: finalContext,
        source: answer.blocks.every(block => block.verified) ? 'atlas' : 'deepseek',
        plan: interpretation === 'notes' ? {...attempt.plan,reviewTask:{kind:'patterns'}} : attempt.plan,
        scopeHint: attempt.scopeHint,
        readinessFilter: attempt.readinessFilter,
      }, attempt.replaceTurnId, attempt.plan.scope, attempt.scopeLabel)
      if (attempt.cohort && !answer.timingRecheck) clearTimingCheckpoint(libraryKey,attempt.scopeKey)
      mark(attempt.scopeKey, undefined)
      if (activeScopeKeyRef.current !== attempt.scopeKey) {
        setUnreadScopes(previous => new Set(previous).add(attempt.scopeKey))
      }
    } catch (error) {
      if (!isCurrent()) return
      mark(attempt.scopeKey, { kind: 'error', attempt, message: userFacingErrorMessage(error, '本次提问失败，请重试。') })
    } finally {
      if (active.current === attempt) active.current = null
    }
  }

  const submit = (
    plan: AssistantQuestionPlan,
    context: AssistantContext,
    response: ReviewAnswer | undefined,
    submitOptions: {
      questionText?: string
      scopeHint?: string
      readinessFilter?: ReadinessFilter
      autofill?: AutofillReceipt
      pendingAutofill?: RecordRepairPreview[]
      visionImages?: string[]
      customPrompt?: string
      playbook?: string
      thinkingMode?: AgentThinkingMode
      executionMode?: AgentExecutionMode
      noteComparison?: NoteComparison
      interpret?: {model:CohortSelection['model'];vision:boolean}
      cohort?: CohortSelection
      systemReview?: SystemReviewRequest
      feedback?: readonly FeedbackCitation[]
    },
  ) => {
    const question = (submitOptions.questionText ?? conversation.input).trim()
    if (!question || active.current || cancellingForReset.current) return
    const prompt = plan.scope.kind === 'week' ? plan.scope.mode : context.summary.type
    const request: ReviewQuestion = {
      id: crypto.randomUUID(),
      prompt,
      question: plan.question,
      summary: context.summary,
      records: context.records,
      followUpRef: plan.followUpRef,
      history: conversation.turns.filter(includeInModelHistory).slice(-REVIEW_HISTORY_LIMIT)
        .map(turn => ({ question: turn.question, answer: joinAnswer(turn.answer) })),
    }
    const targetScope = submitOptions.systemReview ? plan.scope : scope
    const targetKey = submitOptions.systemReview ? assistantScopeKey(targetScope) : scopeKey
    const targetLabel = submitOptions.systemReview?.trade?.ref ?? scopeLabel
    update({ input: '', followUpRef: plan.followUpRef, scope: targetScope, scopeLabel: targetLabel, updatedAt: Date.now() }, targetKey)
    if (response) {
      appendOrReplace(targetKey, {
        id: request.id,
        question,
        answer: response,
        context,
        source: 'atlas',
        plan,
        scopeHint: submitOptions.scopeHint,
        readinessFilter: submitOptions.readinessFilter,
        autofill: submitOptions.autofill,
        pendingAutofill: submitOptions.pendingAutofill,
      }, undefined, targetScope, targetLabel)
      mark(targetKey, undefined)
    } else {
      void run({
        scopeKey: targetKey,
        scopeLabel: targetLabel,
        context,
        request,
        plan,
        question,
        scopeHint: submitOptions.scopeHint,
        readinessFilter: submitOptions.readinessFilter,
        visionImages: submitOptions.visionImages,
        customPrompt: submitOptions.customPrompt,
        playbook: submitOptions.playbook,
        thinkingMode: submitOptions.thinkingMode ?? thinkingMode,
        executionMode: submitOptions.executionMode ?? executionMode,
        noteComparison: submitOptions.noteComparison,
        interpret: submitOptions.interpret,
        cohort: submitOptions.cohort,
        systemReview: submitOptions.systemReview,
        feedback: submitOptions.feedback,
      })
    }
  }

  const resolvePendingAutofill = (
    turnId: string,
    receipt: AutofillReceipt | undefined,
    refreshedContext: AssistantContext,
    refreshedAnswer?: ReviewAnswer,
  ) => {
    setConversations(previous => {
      const current = previous[scopeKey]
      if (!current) return previous
      return {
        ...previous,
        [scopeKey]: {
          ...current,
          updatedAt: Date.now(),
          turns: current.turns.map(turn => turn.id === turnId ? {
            ...turn,
            context: refreshedContext,
            answer: refreshedAnswer ?? turn.answer,
            autofill: receipt,
            pendingAutofill: undefined,
          } : turn),
        },
      }
    })
  }

  const updateTurnExecutionReceipt = useCallback((turnId: string, receipt: AgentExecutionReceipt) => {
    setConversations(previous => {
      const current = previous[scopeKey]
      if (!current) return previous
      return {
        ...previous,
        [scopeKey]: {
          ...current,
          updatedAt: Date.now(),
          turns: current.turns.map(turn => {
            if (turn.id !== turnId) return turn
            const richAnswer = turn.answer as RichReviewAnswer
            return {
              ...turn,
              answer: {
                ...richAnswer,
                rich: {
                  ...richAnswer.rich,
                  executionReceipt: receipt,
                },
              } as ReviewAnswer,
            }
          }),
        },
      }
    })
  }, [scopeKey])

  const regenerate = (turnId: string, latestContext: AssistantContext, extra?: {
    noteComparison?: NoteComparison
    systemReview?: SystemReviewRequest
    customPrompt?: string
    playbook?: string
    visionImages?: string[]
    thinkingMode?: AgentThinkingMode
    executionMode?: AgentExecutionMode
    feedback?: readonly FeedbackCitation[]
  }) => {
    if (active.current || cancellingForReset.current) return
    const index = conversation.turns.findIndex(turn => turn.id === turnId)
    if (index < 0) return
    const turn = conversation.turns[index]
    const prompt = turn.plan.scope.kind === 'week' ? turn.plan.scope.mode : latestContext.summary.type
    const request: ReviewQuestion = {
      id: crypto.randomUUID(),
      prompt,
      question: turn.plan.question,
      summary: latestContext.summary,
      records: latestContext.records,
      followUpRef: turn.plan.followUpRef,
      history: conversation.turns.slice(0, index).filter(includeInModelHistory).slice(-REVIEW_HISTORY_LIMIT)
        .map(item => ({ question: item.question, answer: joinAnswer(item.answer) })),
    }
    void run({
      scopeKey,
      scopeLabel,
      context: latestContext,
      request,
      plan: turn.plan,
      question: turn.question,
      scopeHint: turn.scopeHint,
      readinessFilter: turn.readinessFilter,
      replaceTurnId: turnId,
      noteComparison: extra?.noteComparison,
      systemReview: extra?.systemReview,
      customPrompt: extra?.customPrompt,
      playbook: extra?.playbook,
      visionImages: extra?.visionImages,
      thinkingMode: extra?.thinkingMode ?? thinkingMode,
      executionMode: 'confirm',
      feedback: extra?.feedback,
    })
  }

  const resolveSavedFeedback = (turnId: string, savedFeedback: FeedbackCitation) => {
    setConversations(previous => {
      const current = previous[scopeKey]
      if (!current) return previous
      return { ...previous, [scopeKey]: { ...current, turns: current.turns.map(turn => turn.id !== turnId ? turn : {
        ...turn, answer: { ...turn.answer, feedbackDraft: undefined, savedFeedback,
          blocks: [{ text: savedFeedback.example ? '已保存为本库的导航 4 确认案例。' : '已记住这条反馈。', evidence: [], verified: true }] },
      }) } }
    })
  }

  const cancel = (targetKey = scopeKey) => {
    const request = active.current
    if (!request || request.scopeKey !== targetKey) return
    active.current = null
    if (request.cohort) clearTimingCheckpoint(libraryKey,targetKey)
    mark(request.scopeKey, { kind: 'cancelled', attempt: request })
    void api?.cancel(request.request.id).catch(() => {})
  }

  const retry = (feedback: readonly FeedbackCitation[] = []) => {
    if (!status || status.kind === 'waiting' || status.attempt.scopeKey !== scopeKey) return
    const review = status.attempt.systemReview
    void run({ ...status.attempt, executionMode: 'confirm', feedback,
      ...(review ? { systemReview: { ...review, feedback } } : {}),
    })
  }

  const resetCurrent = () => {
    clearTimingCheckpoint(libraryKey,scopeKey)
    const request = active.current
    const cancellingHere = request && request.scopeKey === scopeKey
    if (cancellingHere) active.current = null
    setConversations(previous => {
      const next = { ...previous }
      delete next[scopeKey]
      return next
    })
    setStatuses(previous => {
      const next = { ...previous }
      delete next[scopeKey]
      return next
    })
    if (cancellingHere && api) {
      cancellingForReset.current = true
      setResetting(true)
      void api.cancel(request.request.id).catch(() => {}).finally(() => {
        cancellingForReset.current = false
        setResetting(false)
      })
    }
  }

  return {
    conversation,
    status,
    waiting,
    waitingElsewhere,
    hasCurrentHistory,
    recentConversations,
    resetting,
    update,
    submit,
    regenerate,
    resolveSavedFeedback,
    resolvePendingAutofill,
    updateTurnExecutionReceipt,
    cancel,
    retry,
    resetCurrent,
  }
}
