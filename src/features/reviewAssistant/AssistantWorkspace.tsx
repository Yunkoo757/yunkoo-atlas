import { historicalRuleResolver } from './systemRules'
import { refreshTimingSelection, RECHECK_EVIDENCE, timingEvidenceFollowUp, needsCohortInterpretation, timingPreview, asksCohortTiming, recentReviewRows, selectCohort, COHORT_IMAGE_CONSENT } from './cohortReview'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useMatch, useNavigate, type LinkProps } from 'react-router-dom'
import {
  ArrowLeft, ArrowUp, ArrowUpRight, BookmarkPlus, BookOpen, CalendarCheck2, CheckSquare,
  History, Layers, ListChecks, Mic, MicOff, NotebookPen, PanelRight, PictureInPicture2,
  SearchCheck, Settings, SquarePen, X,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { IconButton } from '@/components/ui/IconButton'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { PopoverSurface } from '@/components/ui/PopoverSurface'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Select } from '@/components/ui/Select'
import { Tooltip } from '@/components/ui/Tooltip'
import { ModalShell, useModalShortcutScope } from '@/components/ui/ModalShell'
import type { Trade } from '@/data/trades'
import { formatWeeklyReviewRange, weekEndFor, weekStartFor } from '@/data/weeklyReviews'
import { useBusinessDateAnchor } from '@/hooks/useLocalDateKey'
import { ICON_SM } from '@/icons/iconSize'
import { shiftCalendarDay } from '@/lib/calendarDay'
import { DurableStorePublishError } from '@/lib/committedPublish'
import { fmtMoney, fmtR } from '@/lib/format'
import { isComposingKey } from '@/lib/keyboardComposition'
import { listPathFromPathname } from '@/lib/routeContext'
import { restoreFocusIfUnclaimed } from '@/lib/restoreFocus'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'
import { quickNotePath } from '@/lib/quickNoteRoute'
import { findTradeByRouteParam, relatedTradeDetailState, tradeDetailNavState, tradeDetailPath } from '@/lib/tradeRoute'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { resolveBinding } from '@/shortcuts/bindingRules'
import { eventMatchesChord, isSequence, isTypingTarget } from '@/shortcuts/chords'
import { isStorageCutoverInteractionLocked } from '@/storage/cutover'
import { getJournalBridge } from '@/storage/runtime'
import { waitForPendingStorageOperations } from '@/storage/pendingOperations'
import { flushNoteDraftToStore, getNoteDraft, noteDraftKey } from '@/storage/noteDrafts'
import { useStore } from '@/store/useStore'
import { useShortcutStore } from '@/store/shortcutStore'
import { AssistantAttachments } from './AssistantAttachments'
import { AssistantEvidence } from './AssistantEvidence'
import { AssistantMark, type AssistantPhase } from './AssistantMark'
import { AssistantRecordList } from './AssistantRecordList'
import { AssistantReadinessPanel } from './AssistantReadinessPanel'
import { AssistantThread } from './AssistantThread'
import { AssistantWritePreview } from './AssistantWritePreview'
import { RecordRepairDialog } from './RecordRepairDialog'
import { AutomaticRepairDialog } from './AutomaticRepairDialog'
import type { OandaOpeningOrder } from '@/lib/brokerReconciliation'
import { automaticRepairRows } from './automaticRepair'
import { repairRows, saveRecordRepairs, type RecordRepairRequest } from './recordRepair'
import { describeVerifiedStopFill, verifiedAutofill } from './verifiedAutofill'
import { localWeeklyEvidence } from './weeklyEvidence'
import { previewReviewAction, type ReviewActionPreview } from './commitReviewAction'
import { assistantNavigationRequestName, directAssistantNavigation } from './assistantNavigation'
import { isReadOnlyAssistantRequest, usesSelectedRecords, planTimingMarks, planMissingReviewTag, planNamedAssistantOperation, planRecordOperations } from './assistantBatchIntent'
import { buildManualReviewAnswer, requestedManualReview, requestsAtlasOperation, requestsSeparateOperation } from './manualReviewEvidence'
import {
  DIAGNOSIS_EXCERPT_LIMIT, REVIEW_ACTION_LIMIT, REVIEW_ASSISTANT_SETTINGS_PATH, REVIEW_QUESTION_LIMIT,
  type ReviewAssistantSettings,
} from './contracts'
import {
  DEFAULT_AI_BASE_URL, inferVisionSupport, type AgentExecutionMode, type AgentThinkingMode,
  type RichReviewAnswer,
} from './agentContracts'
import {
  executeAgentActionPlan, undoAgentActionPlan, type AgentExecutionReceipt,
} from './agentActionPlan'
import { assistantScopeKey, buildAssistantContext, type AssistantContext, type AssistantScope } from './conversationEvidence'
import { resolveAssistantTarget, WEEKLY_EVIDENCE_QUESTION } from './reviewTarget'
import { assistantPageScope } from './pageScope'
import { useAssistantConversation, type AssistantTurn } from './useAssistantConversation'
import { answerAssistantQuestion, answerTradingViewStopDistance, STOP_LINE_REVIEW_QUESTION } from './groundedAnswers'
import { planAssistantQuestion, type AssistantQuestionPlan } from './assistantQuestion'
import { WEEKLY_DIAGNOSIS_QUESTION, WEEKLY_READINESS_QUESTION } from './weeklyReviewQuestion'
import {
  hashLibraryIdentity, readAssistantAgentPref, readAssistantLayoutPref,
  saveAssistantAgentPref, saveAssistantLayoutPref,
  type AssistantAgentPref, type AssistantLayoutPref,
} from './conversationStorage'
import { extractTradeAssetIds, loadTradeVisionImages } from './tradeImageEvidence'
import { COMPARE_NOTE_REASONING, noteComparisonSample, needsPatternClarification, reviewPatternQuestion, reviewPatternAnswer } from './reviewPatterns'
import { asksAboutReviewContent } from './reviewNoteAssessment'
import { caseImageConsentKey, isSystemReviewQuestion, requestedSystemNavigation, CASE_IMAGE_CONSENT, SYSTEM_IMAGE_CONSENT } from './systemReview'
import { caseCorrection, draftCase, findSimilarCase } from './confirmedCase'
import { feedbackDraftFromQuestion, feedbackScopeLabel, selectFeedbackMemory, type FeedbackMemory } from './feedbackMemory'
import { useFeedbackMemory } from './useFeedbackMemory'
import { useVoiceDictation } from './useVoiceDictation'

const SETTINGS_RELATED_ERROR = /密钥|余额|模型|设置|地址/
const ASSISTANT_DOCK_MEDIA = '(min-width: 1320px)'

function feedbackForQuestion(items: readonly FeedbackMemory[] | undefined, plan: AssistantQuestionPlan, context: AssistantContext) {
  const question = plan.question
  if (!items?.length || plan.scope.kind !== 'record' || context.records.length !== 1 ||
    (plan.topic.kind !== 'general' && plan.topic.kind !== 'stop-registration') || requestsAtlasOperation(question) ||
    /复盘正文|复盘证据|准备补录|资料完整|缺图|自动补录/.test(question)) return []
  return selectFeedbackMemory(items, context.records[0].symbol, question)
}

interface WorkspaceProps {
  visible: boolean
  onClose(): void
  onPhase(phase: AssistantPhase): void
  pendingTarget?: import("./reviewTarget").ReviewAssistantTarget
  pendingPrompt?: string | null
  onConsumePendingPrompt?(): void
}

export function AssistantWorkspace(props: WorkspaceProps) {
  const librarySession = useStore(state => state.librarySession)
  return <LibraryAssistantWorkspace key={librarySession} {...props} />
}

function LibraryAssistantWorkspace({ visible, onClose, onPhase, pendingTarget, pendingPrompt, onConsumePendingPrompt }: WorkspaceProps) {
  const { currentTradingDayKey, tradingDayStartHour } = useBusinessDateAnchor()
  const location = useLocation()
  const navigate = useNavigate()
  const routeRef = useMatch('/trade/:id')?.params.id
  const trades = useStore(state => state.trades)
  const strategies = useStore(state => state.strategies)
  const weeklyReviews = useStore(state => state.weeklyReviews)
  const quickNotes = useStore(state => state.quickNotes)
  const backtestProjects = useStore(state => state.backtestProjects)
  const tagPresets = useStore(state => state.tagPresets)
  const mistakeTagPresets = useStore(state => state.mistakeTagPresets)
  const strategyNames = useMemo(() => new Map(strategies.map(strategy => [strategy.id, strategy.name])), [strategies])
  const stageId = useStore(state => state.currentLiveStageId)
  const stages = useStore(state => state.liveStages)
  const symbolCatalog = useStore(state => state.symbolCatalog)
  const sessionId = useStore(state => state.librarySession)
  const feedbackMemory = useFeedbackMemory(visible)
  const [savingFeedback, setSavingFeedback] = useState(false)
  const [feedbackSaveError, setFeedbackSaveError] = useState<{ turnId: string; text: string }>()
  const feedbackSavePending = useRef(false)
  const currency = useStore(state => state.profile.legacyCashCurrencyAssumption)
  const masked = useStore(state => state.display.privacyMode)
  const hideClosed = useStore(state => state.display.hideClosed)
  const list = useShortcutStore(state => state.listContext)
  const current = findTradeByRouteParam(trades, routeRef)
  const selectedWeek = useMemo(() => resolveAssistantTarget(location, {
    librarySession: sessionId, currentLiveStageId: stageId, liveStages: stages, weeklyReviews,
  }, currentTradingDayKey), [location, sessionId, stageId, stages, weeklyReviews, currentTradingDayKey])
  const weekStart = weekStartFor(currentTradingDayKey)
  const week = useMemo(() => ({ librarySession: sessionId, stageId, weekStart }), [sessionId, stageId, weekStart])
  const currentTrade = current && !current.deletedAt ? current : undefined
  const pageScope = useMemo(() => assistantPageScope({
    location, list, record: currentTrade ?? (routeRef ? { id: routeRef } : undefined),
    week: { librarySession: sessionId, stageId: selectedWeek.stageId, weekStart: selectedWeek.weekStart },
    today: currentTradingDayKey, hideClosed,
  }), [location, list, currentTrade, routeRef, sessionId, selectedWeek.stageId, selectedWeek.weekStart, currentTradingDayKey, hideClosed])
  const pageKey = pageScope.kind === 'week' ? `${location.pathname}:${assistantScopeKey(pageScope)}` : assistantScopeKey(pageScope)
  const [override, setOverride] = useState<{ pageKey: string; scope: AssistantScope } | null>(null)
  const scope = override?.pageKey === pageKey ? override.scope : pageScope
  const [layout, setLayout] = useState<AssistantLayoutPref>(() => readAssistantLayoutPref())
  const [canDock, setCanDock] = useState(() => window.matchMedia(ASSISTANT_DOCK_MEDIA).matches)
  const docked = canDock && layout.mode === 'docked'
  const [agentPref, setAgentPref] = useState<AssistantAgentPref>(() => readAssistantAgentPref())
  const [resize, setResize] = useState<{ startX: number; startWidth: number } | null>(null)
  const [libraryKey, setLibraryKey] = useState<string>('')
  const [evidence, setEvidence] = useState<{ trade: Trade; stopLineAt?: string | null } | null>(null)
  const [settings, setSettings] = useState<ReviewAssistantSettings | null>(null)
  const [settingsError, setSettingsError] = useState('')
  const [preview, setPreview] = useState<ReviewActionPreview | null>(null)
  const [repair, setRepair] = useState<{ request: RecordRepairRequest; trigger: HTMLElement | null; manual?: boolean } | null>(null)
  const [orderHistory, setOrderHistory] = useState<{ session: number; history: readonly OandaOpeningOrder[] } | null>(null)
  const [confirmNewChat, setConfirmNewChat] = useState(false)
  const [recentOpen, setRecentOpen] = useState(false)
  const [recentPos, setRecentPos] = useState<{ top: number; right: number } | null>(null)
  const [draftOpen, setDraftOpen] = useState(false)
  const [expandedEvidence, setExpandedEvidence] = useState<ReadonlySet<string>>(() => new Set())
  const [previewError, setPreviewError] = useState('')
  const [sendError, setSendError] = useState('')
  const [autofillError, setAutofillError] = useState('')
  const [applying, setApplying] = useState(false)
  const applyingRef = useRef(false)
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const threadScroll = useRef<HTMLDivElement>(null)
  const positions = useRef<Record<string, number>>({})
  const evidenceHeader = useRef<HTMLDivElement>(null)
  const draftBack = useRef<HTMLButtonElement>(null)
  const closeTrigger = useRef<HTMLButtonElement>(null)
  const previousSubview = useRef<'evidence' | 'draft' | 'thread'>('thread')
  const newChatTrigger = useRef<HTMLButtonElement>(null)
  const recentTriggerRef = useRef<HTMLButtonElement>(null)
  const recentPopoverRef = useRef<HTMLDivElement>(null)
  const previewTrigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const draftFieldId = useId()
  const criteriaFieldId = `${draftFieldId}-criteria`
  const api = getJournalBridge()?.reviewAssistant
  const activeKey = assistantScopeKey(scope)

  useEffect(() => {
    const media = window.matchMedia(ASSISTANT_DOCK_MEDIA)
    const update = () => setCanDock(media.matches)
    media.addEventListener('change', update)
    update()
    return () => media.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    let ignore = false
    const bridge = getJournalBridge()
    if (!bridge?.getLibraryPath) {
      setLibraryKey(`session-${sessionId}`)
      return
    }
    void bridge.getLibraryPath().then(path => {
      if (!ignore) setLibraryKey(path ? hashLibraryIdentity(path) : `session-${sessionId}`)
    }).catch(() => {
      if (!ignore) setLibraryKey(`session-${sessionId}`)
    })
    return () => { ignore = true }
  }, [sessionId])

  const scopeTradeId = scope.kind === 'record' ? scope.tradeId : null
  const scopeTrade = scopeTradeId ? trades.find(trade => trade.id === scopeTradeId && !trade.deletedAt) : undefined
  const scopeLabelFor = useCallback((target: AssistantScope) => {
    if (target.kind === 'week') {
      return `${target.target.weekStart.slice(0, 4)}年 · ${formatWeeklyReviewRange(target.target.weekStart)} · ${stages.find(stage => stage.id === target.target.stageId)?.name ?? '实盘'}`
    }
    if (target.kind === 'workbench') return target.label
    const matched = trades.find(trade => trade.id === target.tradeId && !trade.deletedAt)
    return matched ? `${matched.ref} · ${matched.symbol}` : '当前记录已不可用'
  }, [stages, trades])

  const rebuildContext = useCallback((targetScope: AssistantScope, targetPlan: Parameters<typeof buildAssistantContext>[7]) => {
    return buildAssistantContext(targetScope, trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames, '', targetPlan)
  }, [trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames])

  const selectedVisibleIds = useMemo(() => {
    if (pageScope.kind !== 'workbench' || !pageScope.visibleIds || !list?.selectedIds?.length ||
      list.listSearch !== location.search || list.listPath !== listPathFromPathname(location.pathname)) return undefined
    const visible = new Set(pageScope.visibleIds)
    return list.selectedIds.filter(id => visible.has(id))
  }, [pageScope, list, location.pathname, location.search])

  const agentEnv = useMemo(() => ({
    trades,
    strategies,
    weeklyReviews,
    quickNotes,
    backtestProjects,
    tagPresets,
    mistakeTagPresets,
    selectedIds: selectedVisibleIds,
    librarySession: sessionId,
    stageId,
    currentTradingDayKey,
    startHour: tradingDayStartHour,
    legacyCurrency: currency ?? null,
  }), [
    trades, strategies, weeklyReviews, quickNotes, backtestProjects, tagPresets, mistakeTagPresets,
    selectedVisibleIds, sessionId, stageId, currentTradingDayKey, tradingDayStartHour, currency,
  ])

  const refreshSettings = useCallback(() => {
    void api?.getSettings().then(reply => {
      if (reply.ok) setSettings(reply.value)
    }).catch(() => {})
  }, [api])

  const {
    conversation, status, waiting, waitingElsewhere, hasCurrentHistory, recentConversations, resetting,
    update, submit, regenerate, resolveSavedFeedback, resolvePendingAutofill, updateTurnExecutionReceipt, cancel, retry, resetCurrent,
  } = useAssistantConversation({
    scopeKey: activeKey,
    scope,
    scopeLabel: scopeLabelFor(scope),
    libraryKey,
    agentEnv,
    thinkingMode: agentPref.thinkingMode,
    executionMode: agentPref.executionMode,
    onPlaybookUpdated: refreshSettings,
    rebuildContext,
  })

  const voice = useVoiceDictation(useCallback((spoken: string) => {
    update({ input: conversation.input ? `${conversation.input} ${spoken}`.slice(0, REVIEW_QUESTION_LIMIT) : spoken.slice(0, REVIEW_QUESTION_LIMIT) })
  }, [conversation.input, update]))

  const chosen = conversation.chosen?.scope.kind === 'week' ? conversation.chosen : null
  const draftTurn = draftOpen && chosen ? conversation.turns.find(turn => turn.id === chosen.turnId) : undefined
  const subview = evidence ? 'evidence' : draftTurn ? 'draft' : 'thread'

  const latestNoteRaw = scopeTrade ? (getNoteDraft(noteDraftKey('trade', scopeTrade.id)) ?? scopeTrade.note) : ''
  const latestNotePlainText = useMemo(() => {
    if (!scopeTrade) return ''
    return stripNoteToPlainText(latestNoteRaw).slice(0, DIAGNOSIS_EXCERPT_LIMIT)
  }, [scopeTrade, latestNoteRaw])

  const scopeTradeImageCount = useMemo(() => (scopeTrade ? extractTradeAssetIds(latestNoteRaw).length : 0), [scopeTrade, latestNoteRaw])
  const visionSupported = settings
    ? (settings.visionEnabled ?? inferVisionSupport(settings.model, settings.baseUrl))
    : false

  const effectiveExcerpt = conversation.includeExcerpt
    ? (conversation.excerptManual ? conversation.excerpt : (latestNotePlainText || conversation.excerpt))
    : ''

  const context = useMemo(() => buildAssistantContext(
    scope, trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames, effectiveExcerpt,
  ), [scope, trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames, effectiveExcerpt])

  useLayoutEffect(() => {
    setOverride(null)
  }, [pageKey])

  useLayoutEffect(() => {
    setEvidence(null)
    setDraftOpen(false)
    setPreview(null)
    setRepair(null)
    setConfirmNewChat(false)
    setRecentOpen(false)
    setPreviewError('')
    setSendError('')
    setAutofillError('')
  }, [activeKey, pageKey])

  useModalShortcutScope(visible && focused)

  useEffect(() => {
    onPhase(waiting || applying ? 'thinking' : conversation.turns.length ? 'answered' : 'idle')
  }, [waiting, applying, conversation.turns.length, onPhase])

  useEffect(() => {
    if (!visible) return
    setSettingsError('')
    let ignore = false
    void api?.getSettings().then(reply => {
      if (ignore) return
      if (reply.ok) { setSettings(reply.value); return }
      setSettingsError(reply.error)
    }).catch(() => { if (!ignore) setSettingsError('无法读取模型设置。') })
    return () => { ignore = true }
  }, [api, visible])

  useLayoutEffect(() => {
    const changed = previousSubview.current !== subview
    previousSubview.current = subview
    if (!visible) {
      setFocused(false)
      return
    }
    if (!changed) return
    if (subview === 'evidence') evidenceHeader.current?.focus({ preventScroll: true })
    else if (subview === 'draft') draftBack.current?.focus({ preventScroll: true })
    else restoreFocusIfUnclaimed(closeTrigger.current)
  }, [visible, subview])

  useLayoutEffect(() => {
    if (visible && !evidence && !draftTurn && threadScroll.current) {
      threadScroll.current.scrollTop = positions.current[activeKey] ?? 0
    }
  }, [activeKey, evidence, draftTurn, visible])

  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 148)}px`
  }, [conversation.input, visible, docked, layout.dockedWidth])

  useEffect(() => {
    if (!recentOpen) return
    const syncPosition = () => {
      const rect = recentTriggerRef.current?.getBoundingClientRect()
      if (!rect) return
      setRecentPos({
        top: Math.round(rect.bottom + 6),
        right: Math.max(12, Math.round(window.innerWidth - rect.right)),
      })
    }
    syncPosition()
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (recentTriggerRef.current?.contains(target) || recentPopoverRef.current?.contains(target)) return
      setRecentOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setRecentOpen(false)
      }
    }
    window.addEventListener('resize', syncPosition)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('resize', syncPosition)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [recentOpen, docked, layout.dockedWidth])

  useEffect(() => {
    if (!resize) return
    const onMove = (event: MouseEvent) => {
      const nextWidth = Math.min(680, Math.max(360, Math.round(resize.startWidth + resize.startX - event.clientX)))
      setLayout(previous => ({ ...previous, dockedWidth: nextWidth }))
    }
    const onUp = () => {
      setResize(null)
      setLayout(currentLayout => {
        saveAssistantLayoutPref(currentLayout)
        return currentLayout
      })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [resize])

  const symbolsFor = useCallback((target: typeof week) => {
    const start = shiftCalendarDay(target.weekStart, -1)
    const end = shiftCalendarDay(weekEndFor(target.weekStart), 1)
    return [...new Set(trades.filter(trade =>
      trade.tradeKind === 'live' && trade.liveStageId === target.stageId && !trade.deletedAt && trade.symbol.trim() &&
      (trade.closedTradingDayKey ?? trade.closedAt?.slice(0, 10) ?? trade.openedAt.slice(0, 10)) >= start &&
      trade.openedAt.slice(0, 10) <= end).map(trade => trade.symbol))].sort()
  }, [trades])

  const send = useCallback(async (overrideText?: string, sendOptions?: { forceLocal?: boolean; target?: import("./reviewTarget").ReviewAssistantTarget }) => {
    const rawQuestion = (overrideText ?? conversation.input).trim()
    if (!rawQuestion || waiting || resetting || applyingRef.current || !context) return
    if (voice.listening) voice.stop()
    setPreviewError('')
    setSendError('')
    setAutofillError('')
    const sentFrom = window.location.hash
    const lastReview = conversation.turns.at(-1)?.answer.systemReview
    const recordScope = pageScope.kind === 'record' && scope.kind === 'record' && pageScope.tradeId === scope.tradeId
    const previous = conversation.turns.at(-1)
    const investigation = previous?.answer.timingDrill?.sourceTurnId
      ? conversation.turns.find(turn => turn.id === previous.answer.timingDrill?.sourceTurnId) : previous
    const priorEvidence = investigation && timingEvidenceFollowUp(rawQuestion, investigation.answer, investigation.context)
    if (investigation && priorEvidence?.timingDrill) {
      priorEvidence.timingDrill.sourceTurnId = investigation.id
      submit(investigation.plan, investigation.context, priorEvidence, { questionText: rawQuestion, scopeHint: investigation.scopeHint })
      return
    }
    const conflictIds = previous?.answer.timingDrill?.conflicts ?? previous?.answer.timingConflicts
    if (previous && conflictIds) {
      const markPlan = planTimingMarks(rawQuestion, conflictIds, agentEnv, {drill: previous.answer.timingDrill,
        byAlias: previous.context.tradesByAlias, timingSources: investigation?.answer.systemReview?.timingSources, starredIds: useStore.getState().starredIds})
      if (markPlan) {
        const plan = markPlan.rich?.actionPlan
        if (plan) {
          plan.timingRuleVersion = investigation?.answer.systemReview?.versionId
          plan.timingOwnership = investigation?.answer.systemReview?.timingOwnership
          plan.timingInstants = investigation?.answer.systemReview?.timingInstants
          plan.timingVersions = investigation?.answer.systemReview?.timingVersions
        }
        const timingDrill = plan && investigation ? {conflicts:conflictIds, focus:'conflict' as const, sourceTurnId:investigation.id}
          : previous.answer.timingDrill
        submit({...previous.plan, question:rawQuestion}, previous.context, {...markPlan, timingConflicts:conflictIds, timingDrill},
          {questionText:rawQuestion, scopeHint:previous.scopeHint})
        return
      }
    }
    const model = settings?.configured ? {name:settings.model,baseUrl:settings.baseUrl ?? DEFAULT_AI_BASE_URL} : undefined
    if (investigation?.answer.timingRecheck && (rawQuestion === RECHECK_EVIDENCE || /^(?:我)?(?:已|刚)?补(?:好|完|了)?(?:证据|证|图).{0,10}(?:继续|再查|重查|核对)/.test(rawQuestion))) {
      const prior = investigation.answer.timingRecheck
      try {
        await waitForPendingStorageOperations()
      } catch {
        setSendError('补证原图保存失败，请核对正文里的原图后再继续。')
        return
      }
      if (window.location.hash !== sentFrom || useStore.getState().librarySession !== sessionId) return
      const saved = await Promise.all(prior.rows.map(row=>flushNoteDraftToStore(noteDraftKey('trade',row.id))))
      if (window.location.hash !== sentFrom || useStore.getState().librarySession !== sessionId) return
      if (saved.includes(false)) { setSendError('补证原图仍在保存，请在保存完成后继续。'); return }
      const selection = refreshTimingSelection(prior,useStore.getState().trades)
      if (!visionSupported || model?.name !== selection.model.name || model.baseUrl !== selection.model.baseUrl) {
        setSendError('模型已变化，请重新发起调查并确认发送范围。')
        return
      }
      if (rawQuestion === RECHECK_EVIDENCE) {
        submit(investigation.plan,investigation.context,undefined,{questionText:rawQuestion,cohort:selection,scopeHint:investigation.scopeHint})
      } else {
        submit(investigation.plan,investigation.context,timingPreview(selection,selection.rows.length,'原调查范围'),{questionText:rawQuestion,scopeHint:investigation.scopeHint})
      }
      return
    }
    if (rawQuestion === COMPARE_NOTE_REASONING && previous?.answer.noteComparison) {
      const sample = previous.answer.noteComparison
      if (model?.name !== sample.model.name || model.baseUrl !== sample.model.baseUrl) {
        setSendError('模型已变化，请重新选择要比较的样本。')
        return
      }
      submit(previous.plan,previous.context,undefined,{noteComparison:sample,questionText:rawQuestion,scopeHint:previous.scopeHint})
      return
    }
    if ((rawQuestion === COHORT_IMAGE_CONSENT || (rawQuestion.startsWith('继续上次调查（') && previous?.answer.followUps?.includes(rawQuestion))) && previous?.answer.cohortSelection) {
      const selection = previous.answer.cohortSelection
      if (!visionSupported || model?.name !== selection.model.name || model.baseUrl !== selection.model.baseUrl) {
        setSendError('模型已变化，请重新发起调查并确认发送范围。')
        return
      }
      submit(previous.plan,previous.context,undefined,{questionText:rawQuestion,cohort:selection,scopeHint:previous.scopeHint})
      return
    }
    const correctionQuestion = /^(?:我是说|我问的是)(?:实际)?执行(?:规律|习惯)?[。！？?]?$/.test(rawQuestion) && previous?.plan.reviewTask?.kind === 'patterns'
    if (correctionQuestion) {
      submit(previous.plan,previous.context,{blocks:[{text:'沿用刚才的样本。你想核对挂单时机、止损执行，还是分批退出？',evidence:[]}],actions:[],
        followUps:['按刚才的样本核对挂单时机']},{questionText:rawQuestion,scopeHint:previous.scopeHint})
      return
    }
    if (previous?.plan.reviewTask?.kind === 'patterns' && /^(?:按刚才的样本核对)?挂单时机[。！？?]?$/.test(rawQuestion)) {
      const {rows} = recentReviewRows(previous.context,previous.plan.question)
      const selection = model && visionSupported ? selectCohort(rows,rawQuestion,model) : undefined
      submit(previous.plan,previous.context,timingPreview(selection,rows.length,previous.scopeHint ?? '上轮范围'),
        {questionText:rawQuestion,scopeHint:previous.scopeHint})
      return
    }
    const question = rawQuestion
    const timing = asksCohortTiming(question) && !requestsAtlasOperation(rawQuestion)
    const notesQuestion = reviewPatternQuestion(rawQuestion, previous?.plan.question)
    const interpret = !timing && !notesQuestion && model && needsCohortInterpretation(question)
    const patternQuestion = timing || interpret ? question : notesQuestion
    if (patternQuestion && !requestsAtlasOperation(rawQuestion) && !requestsAtlasOperation(patternQuestion)) {
      const broaden = scope.kind === 'record' && !/这(?:一)?笔|这单|当前记录|(?:TRD|CAS)-\d+/i.test(patternQuestion)
      const label = scopeTrade?.tradeKind === 'case' ? '本库案例' : scopeTrade?.tradeKind === 'paper' ? '本库模拟盘' : scopeTrade?.tradeKind === 'backtest' ? '本库回测' : '本库实盘'
      const target: AssistantScope = broaden ? {kind:'workbench',key:'review-patterns',mode:scopeTrade?.tradeKind === 'case'?'cases':'journal',
        label,librarySession:sessionId,visibleIds:trades.filter(t=>!t.deletedAt && t.tradeKind === scopeTrade?.tradeKind).map(t=>t.id)} : scope
      const selected = /勾选|选中的/.test(patternQuestion)
      const reviewScope = selected ? {kind:'workbench' as const,key:'review-selection',mode:'journal' as const,label:'当前勾选',
        librarySession:sessionId,visibleIds:selectedVisibleIds ?? []} : target
      const plan = planAssistantQuestion({question:patternQuestion,scope:reviewScope,currentWeek:week,symbolCatalog,symbolsFor,strategies,
        findRecord:ref=>trades.find(t=>!t.deletedAt && t.ref===ref)})
      const evidence = buildAssistantContext(plan.scope,trades,currentTradingDayKey,tradingDayStartHour,currency,strategyNames,'',plan)
      if (!evidence) return
      const range = plan.scope.kind === 'workbench' ? plan.scope.label : plan.scope.kind === 'week' ? '本次所选周' : '指定记录'
      const rangeHint = [range, plan.workbenchWeek, ...plan.symbols, ...plan.facets.strategyIds.map(id=>strategyNames.get(id) ?? id), ...plan.facets.sessions].filter(Boolean).join(' · ')
      if (interpret && model) {
        submit(plan,evidence,undefined,{interpret:{model,vision:visionSupported},questionText:rawQuestion,scopeHint:rangeHint})
        return
      }
      if (timing) {
        const {rows} = recentReviewRows(evidence,patternQuestion,10)
        const selection = model && visionSupported ? selectCohort(rows,patternQuestion,model) : undefined
        submit(plan,evidence,timingPreview(selection,rows.length,rangeHint),{questionText:rawQuestion,scopeHint:rangeHint})
        return
      }
      const result = reviewPatternAnswer(evidence,rangeHint,patternQuestion)
      if (model) {
        const sample = noteComparisonSample(evidence,patternQuestion,model)
        if (sample.excerpts.length >= 2) {
          result.answer.noteComparison = sample
          result.answer.followUps = [COMPARE_NOTE_REASONING]
          result.answer.blocks.push({text:'可继续用 '+model.name+' 对照最近 '+sample.excerpts.length+' 篇有正文的样本，每篇取前 900 字，找出共同的判断依据和例外。',evidence:[]})
        }
      }
      submit({ ...plan, reviewTask: { kind: 'patterns' } },result.context,result.answer,{questionText:rawQuestion,scopeHint:rangeHint})
      return
    }
    if (needsPatternClarification(rawQuestion) && !patternQuestion) {
      const plan = planAssistantQuestion({ question: rawQuestion, scope, currentWeek: week,
        symbolCatalog, symbolsFor, findRecord: () => undefined })
      submit(plan, context, { blocks: [{ text: '你想比较多笔复盘的写法，还是想看交易执行或盈亏的规律？', evidence: [] }], actions: [] },
        { questionText: rawQuestion })
      return
    }
    const judgingNote = recordScope && !requestsSeparateOperation(rawQuestion) && asksAboutReviewContent(rawQuestion)
    const correction = !judgingNote && currentTrade && recordScope && caseCorrection(rawQuestion, /导航\s*4/.test(strategyNames.get(currentTrade.strategyId) ?? '') ||
      Boolean(lastReview?.recordId === currentTrade.id && lastReview.rules?.some(rule => rule.navigation === 4)))
    let proposal: ReturnType<typeof draftCase>
    if (correction && currentTrade) {
      if (correction.length > 240) { setSendError('请把这笔案例的决定性纠正缩短到 240 字以内。'); return }
      try {
        const history = await api?.listSystemRules?.()
        const chosen = history?.ok ? historicalRuleResolver(history.value)(lastReview?.recordId===currentTrade.id ? lastReview.timingInstants?.[currentTrade.id] ?? currentTrade.openedAt : currentTrade.openedAt) : undefined
        if (window.location.hash !== sentFrom || useStore.getState().librarySession !== sessionId) return
        if (!chosen?.version) { setSendError(chosen?.reason ?? '请先导入本地交易系统原文，再确认案例。'); return }
        if (lastReview?.recordId === currentTrade.id && lastReview.versionId && chosen.version.id !== lastReview.versionId) { setSendError('适用规则已经变化，请重新核对后确认案例。'); return }
        proposal = draftCase(currentTrade, correction, chosen.version, lastReview?.rules?.map(rule => rule.id))
        if (!proposal) { setSendError('保存案例需要这笔的原图和可定位的导航 4 条文。请补图或说明需要纠正的结构。'); return }
      } catch { setSendError('无法读取案例规则，请重试。'); return }
    }
    const draft = proposal?.draft ?? (!judgingNote && !requestsAtlasOperation(rawQuestion) && feedbackDraftFromQuestion(rawQuestion, currentTrade ?? scopeTrade, symbolCatalog))
    if (draft && api?.changeFeedbackMemory) {
      const plan = planAssistantQuestion({ question: rawQuestion, scope, currentWeek: week, symbolCatalog, symbolsFor, strategies,
        currentRecordSymbol: scopeTrade?.symbol, findRecord: () => undefined })
      submit({ ...plan, scope }, context, {
        blocks: [proposal ? { title: '把这笔确认为导航 4 案例？',
          text: `${draft.sourceRef} · ${draft.example!.assetIds.length} 张原图 · 原规则第 ${proposal.rule.line} 行
${proposal.rule.text}`, evidence: [], verified: true }
          : { title: '记住这条反馈？', text: `适用范围 · ${feedbackScopeLabel(draft.scope)}`, evidence: [], verified: true }],
        actions: [], feedbackDraft: draft,
      }, { questionText: rawQuestion })
      return
    }
    const sameRecord = currentTrade && lastReview?.recordId === currentTrade.id
    const consent = Boolean(sameRecord && lastReview?.confirmImages && (lastReview.caseConsent ? rawQuestion === CASE_IMAGE_CONSENT : rawQuestion === SYSTEM_IMAGE_CONSENT))
    const supplement = sameRecord && lastReview?.needsEvidence && !requestsAtlasOperation(rawQuestion)
      ? /^补充[：:]\s*(\S[\s\S]*)$/u.exec(rawQuestion)?.[1] ?? (/^(?:图上|截图|报价源|[1-9]\d?[MH]图|当时|挂单时|入场时|是[\s，,：:]|没有|还没有)/i.test(rawQuestion) ? rawQuestion : undefined)
      : undefined
    const recheck = sameRecord && lastReview?.needsEvidence && rawQuestion === '重新核对这笔'
    const lookup = requestedSystemNavigation(rawQuestion)
    const caseQuestion = consent || supplement || recheck ? lastReview?.reviewQuestion ?? rawQuestion : rawQuestion
    const singleReview = /^(?:请|帮我)?(?:复盘|核对|检查|分析)(?:一下)?(?:这笔|这单|当前记录)(?:交易|的执行)?[。！？?!]?$/u.test(caseQuestion)
    let memories = feedbackMemory.list?.items
    if (!memories && currentTrade && recordScope && (judgingNote || singleReview || consent || isSystemReviewQuestion(rawQuestion))) {
      const loaded = await api?.listFeedbackMemories?.().catch(() => undefined)
      if (window.location.hash !== sentFrom || useStore.getState().librarySession !== sessionId) return
      if (loaded?.ok) memories = loaded.value.items
    }
    const candidate = !lookup && currentTrade && recordScope ? findSimilarCase(memories ?? [], currentTrade, trades,
      strategyNames.get(currentTrade.strategyId) ?? '', caseQuestion) : undefined
    if (judgingNote || isSystemReviewQuestion(rawQuestion) || (singleReview && recordScope) || lookup || consent || recheck || supplement) {
      const targetScope = lookup ? scope : pageScope
      const plan = planAssistantQuestion({
        question: lookup ? rawQuestion : '按我的交易系统核对这笔', scope: targetScope, currentWeek: week,
        symbolCatalog, symbolsFor, strategies, currentRecordSymbol: currentTrade?.symbol,
        findRecord: () => undefined,
      })
      const requestContext = buildAssistantContext(targetScope, trades, currentTradingDayKey, tradingDayStartHour,
        currency, strategyNames, '', plan)
      if (!requestContext) return
      if (!lookup && override) setOverride(null)
      if (consent && !lastReview?.caseConsent) update({ includeImages: true })
      const reviewModel = settings?.configured ? { name: settings.model, baseUrl: settings.baseUrl ?? DEFAULT_AI_BASE_URL } : undefined
      const assessNote = judgingNote || Boolean(recordScope && (
        singleReview || ((consent || supplement || recheck) && lastReview?.kind === 'noteAssessment')))
      const reviewTask = { kind: assessNote ? 'assessment' as const : 'rules' as const,
        question: caseQuestion, lookup, followUp: supplement, caseOnly: Boolean(singleReview && candidate) }
      submit({ ...plan, question: caseQuestion, reviewTask }, requestContext, undefined, {
        questionText: rawQuestion,
        systemReview: {
          candidate,
          assessNote,
          strategyName: currentTrade && strategyNames.get(currentTrade.strategyId),
          caseOnly: reviewTask.caseOnly,
          compareImages: !!(consent && candidate && currentTrade && lastReview?.caseConsent === caseImageConsentKey(candidate, currentTrade, reviewModel)),
          trade: lookup ? undefined : currentTrade && recordScope ? { ...currentTrade, note: latestNoteRaw } : currentTrade,
          question: caseQuestion,
          lookup,
          followUp: supplement,
          ruleInstant: sameRecord && (consent || supplement || recheck) && currentTrade ? lastReview?.timingInstants?.[currentTrade.id] : undefined,
          versionId: consent || supplement || recheck ? lastReview?.versionId : undefined,
          seeImages: consent || (targetScope.kind === 'record' && scope.kind === 'record' && targetScope.tradeId === scope.tradeId && conversation.includeImages),
          customPrompt: settings?.prompts?.[currentTrade?.tradeKind === 'case' ? 'single-case' : 'single-trade'],
          supportsVision: visionSupported,
          feedback: !lookup ? feedbackForQuestion(feedbackMemory.list?.items, plan, requestContext) : undefined,
          model: reviewModel,
        },
      })
      return
    }
    const groupStop = /这几(?:笔|条)|勾选/.test(rawQuestion) && /止损/.test(rawQuestion)
    const isSelectedStop = groupStop && !/(?:TRD|CAS|BKT|BT)-\d+/i.test(rawQuestion)
    const selectionRequested = isSelectedStop || usesSelectedRecords(rawQuestion)
    const visible = scope.kind === 'workbench' && selectionRequested ? new Set(scope.visibleIds) : undefined
    const questionScope = selectionRequested && scope.kind === 'workbench'
      ? { ...scope, selectedSubset: true as const, visibleIds: selectedVisibleIds?.filter(id => visible?.has(id)) ?? [] }
      : scope
    const isPreset = rawQuestion === WEEKLY_EVIDENCE_QUESTION
    let ambiguousRef = ''
    const presetTarget = sendOptions?.target ?? selectedWeek
    if (isPreset && presetTarget.librarySession !== sessionId) return
    const plan = planAssistantQuestion({
      question: rawQuestion, scope: isPreset ? { kind: 'week', mode: 'weekly-trades', target: presetTarget, symbol: '' } : questionScope,
      currentWeek: isPreset ? presetTarget : week, symbolCatalog, symbolsFor, strategies,
      currentRecordSymbol: scopeTrade?.symbol,
      workbenchSymbols: context.auditedTrades?.map(trade => trade.symbol),
      findRecord: ref => {
        const matches = trades.filter(trade => !trade.deletedAt && trade.ref.toUpperCase() === ref.toUpperCase())
        if (matches.length <= 1) return matches[0]
        if (scopeTrade && matches.includes(scopeTrade)) return scopeTrade
        ambiguousRef = ref
        return undefined
      },
      previous: conversation.turns.at(-1)?.plan, openedRef: conversation.followUpRef,
    })
    if (ambiguousRef) {
      setSendError('编号 ' + ambiguousRef + ' 对应多条记录，请先打开目标详情再提问。')
      return
    }
    const { scope: effectiveScope, topic } = plan
    const excerpt = effectiveScope.kind === 'record' && scope.kind === 'record' && effectiveScope.tradeId === scope.tradeId
      ? effectiveExcerpt : ''
    const requestContext = buildAssistantContext(effectiveScope, trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames, excerpt, plan)
    if (!requestContext) return
    const matchedFeedback = feedbackForQuestion(feedbackMemory.list?.items, plan, requestContext)
    const closeout = /^(?:请|帮我|请帮我)?\s*(?:把|给)?(本周|这周|当前周|上周)(?:的交易|交易)?(?:收尾|做个收尾)[。！!]?$/u.exec(rawQuestion.normalize('NFKC').trim())
    if (closeout) {
      const target = closeout[1] === '当前周' ? (scope.kind === 'week' ? scope.target : selectedWeek)
        : { ...week, weekStart: closeout[1] === '上周' ? shiftCalendarDay(week.weekStart, -7) : week.weekStart }
      const params = new URLSearchParams({ week: target.weekStart, liveStage: target.stageId })
      update({ input: '' })
      onClose()
      navigate('/weekly-review?' + params, { state: { assistantCloseout: target } })
      return
    }
    if ((isSelectedStop || (selectionRequested && scope.kind === 'workbench')) && (questionScope.kind !== 'workbench' || !questionScope.visibleIds?.length)) {
      submit(plan, requestContext, {
        blocks: [{ text: '请先勾选要核对的交易，或直接告诉我交易编号。', evidence: [], verified: true }], actions: [],
      }, { questionText: rawQuestion })
      return
    }
    const normalized = rawQuestion.normalize('NFKC').trim()
    const priorTurn = conversation.turns.at(-1)
    const recordBatch = effectiveScope.kind === 'record' && requestsSeparateOperation(rawQuestion) && requestContext.tradesByAlias.E1
      ? planRecordOperations(rawQuestion, requestContext.tradesByAlias.E1, agentEnv) : undefined
    const batch = recordBatch ?? planMissingReviewTag(plan, requestContext, agentEnv) ?? planNamedAssistantOperation(rawQuestion, agentEnv, priorTurn?.question, priorTurn?.answer.blocks[0]?.text)
    if (batch) {
      const actionPlan = batch.rich?.actionPlan
      if (agentPref.executionMode === 'auto-light' && actionPlan?.items.every(item => item.risk === 'L1')) {
        applyingRef.current = true
        setApplying(true)
        try {
          const receipt = await executeAgentActionPlan(actionPlan, actionPlan.items.map(item => item.id), {
            autoExecuted: true, currentPlaybook: settings?.playbook,
          })
          if (actionPlan.items.some(item => item.payload.kind === 'update_playbook')) refreshSettings()
          batch.rich = { ...batch.rich, executionReceipt: receipt }
        } catch (error) {
          if (error instanceof DurableStorePublishError) {
            setSendError(error.message)
            return
          }
          batch.blocks.push({ text: userFacingErrorMessage(error, '自动执行失败，请检查计划后重试。'), evidence: [] })
        } finally {
          applyingRef.current = false
          setApplying(false)
        }
      }
      submit(plan, requestContext, batch, { questionText: rawQuestion })
      return
    }
    const navigationName = assistantNavigationRequestName(rawQuestion)
    const destination = navigationName && directAssistantNavigation(navigationName, { quickNotes, backtestProjects, strategies, weeklyReviews })
    if (destination) {
      const answer: RichReviewAnswer = {
        blocks: [{ text: '[[REF1]]', verified: true, evidence: [] }],
        actions: [], rich: { navigation: [destination] },
      }
      submit(plan, requestContext, answer, { questionText: rawQuestion })
      return
    }
    const compound = requestsSeparateOperation(rawQuestion)
    const tradingViewStop = !compound && !requestsAtlasOperation(rawQuestion)
      ? answerTradingViewStopDistance(requestContext, plan, matchedFeedback) : undefined
    const manualReview = requestedManualReview(plan)
    if (manualReview && !tradingViewStop?.appliedFeedback?.length && !(matchedFeedback.length && settings?.configured)) {
      const { answer, context: reviewContext } = buildManualReviewAnswer(requestContext, trades, manualReview)
      submit(plan, reviewContext, answer, {
        questionText: rawQuestion,
        readinessFilter: answer.reviewRecord ? undefined : manualReview,
      })
      return
    }
    const readinessFilter = topic.kind === 'diagnosis' ? 'all' : topic.kind === 'readiness' ? topic.filter : undefined
    const canThinkNow = Boolean(api && settings?.configured)
    const stopRepair = !compound && topic.kind === 'repair' && (topic.intent.field === 'initialStop' || topic.intent.field === 'stopPips')
    const readOnly = isReadOnlyAssistantRequest(normalized)
    const hasExactPerformance = topic.kind === 'performance' || topic.kind === 'average'
    const useLocalEngine = readOnly || stopRepair || !canThinkNow || Boolean(sendOptions?.forceLocal)
    const local = tradingViewStop ?? (isPreset && !canThinkNow
      ? localWeeklyEvidence(requestContext, effectiveScope, agentEnv)
      : (useLocalEngine || hasExactPerformance) && !compound
        ? answerAssistantQuestion(requestContext, plan, canThinkNow && !stopRepair && !readOnly)
        : undefined)
    if (!local && !canThinkNow) {
      setSendError(settingsError || '连接 AI 模型后可以自由对话、看图或让 Agent 执行批量操作。')
      return
    }
    const subScope = [...plan.facets.strategyIds.map(id => strategyNames.get(id) ?? id), ...plan.facets.sessions]
    const scopeHint = effectiveScope.kind === 'workbench'
      ? [effectiveScope.label, ...(effectiveScope.selectedSubset ? ['已勾选 ' + (effectiveScope.visibleIds?.length ?? 0) + ' 笔'] : []), ...(plan.workbenchWeek ? [formatWeeklyReviewRange(plan.workbenchWeek)] : []),
        ...subScope, ...plan.symbols].join(' · ')
      : assistantScopeKey(effectiveScope) !== activeKey || plan.symbols.length > 1 || subScope.length
        ? effectiveScope.kind === 'week'
          ? [formatWeeklyReviewRange(effectiveScope.target.weekStart), ...subScope, ...plan.symbols].join(' · ')
          : requestContext.records[0]?.displayRef
        : undefined
    const repairs = !readOnly && !compound && (useLocalEngine || topic.kind === 'repair')
      ? verifiedAutofill(plan, requestContext, {
          librarySession: sessionId, trades, strategies,
          orders: orderHistory?.session === sessionId ? orderHistory.history : [], startHour: tradingDayStartHour,
        })
      : []

    const trustedStopFill = topic.kind === 'repair' && !topic.intent.value && topic.intent.field === 'stopPips'
    if (trustedStopFill && !readOnly && !compound && !repairs.length) {
      submit(plan, requestContext, {
        blocks: [{ text: '当前范围没有可从可信开仓订单直接补录的空白初始止损距离。已登记的值和缺乏开仓依据的记录需要逐笔核对。',
          evidence: [], verified: true }], actions: [],
      }, { questionText: rawQuestion, scopeHint })
      return
    }

    if (repairs.length && topic.kind === 'repair') {
      if (agentPref.executionMode === 'confirm') {
        submit(plan, requestContext, describeVerifiedStopFill(plan, requestContext, requestContext, repairs), {
          questionText: rawQuestion, scopeHint, readinessFilter, pendingAutofill: repairs,
        })
        return
      }
      applyingRef.current = true
      setApplying(true)
      try {
        const saved = await saveRecordRepairs(repairs)
        const state = useStore.getState()
        if (state.librarySession !== sessionId) return
        const refreshedContext = buildAssistantContext(effectiveScope, state.trades, currentTradingDayKey, tradingDayStartHour,
          currency, strategyNames, excerpt, plan) ?? requestContext
        const response = describeVerifiedStopFill(plan, requestContext, refreshedContext, repairs)
        const receipt = saved.actionId ? {
          actionId: saved.actionId, librarySession: sessionId,
          rows: repairs.map(item => ({ ref: item.before.ref, value: item.changes[0].after, source: item.changes[0].source })),
        } : undefined
        submit(plan, refreshedContext, response, { questionText: rawQuestion, scopeHint, readinessFilter, autofill: receipt })
      } catch (error) {
        setAutofillError(userFacingErrorMessage(error, '自动补录未完成，请重试。'))
      } finally {
        applyingRef.current = false
        setApplying(false)
      }
      return
    }

    let visionImages: string[] | undefined
    if (!local && scopeTrade && conversation.includeImages && scopeTradeImageCount > 0 && visionSupported) {
      visionImages = await loadTradeVisionImages(latestNoteRaw)
    }

    const promptId = effectiveScope.kind === 'week' ? effectiveScope.mode : requestContext.summary.type
    submit(plan, requestContext, local, {
      questionText: rawQuestion,
      scopeHint,
      readinessFilter,
      ...(repairs.length ? { pendingAutofill: repairs } : {}),
      ...(visionImages?.length ? { visionImages } : {}),
      customPrompt: settings?.prompts?.[promptId],
      playbook: settings?.playbook,
      feedback: matchedFeedback,
      thinkingMode: agentPref.thinkingMode,
      executionMode: agentPref.executionMode,
    })
    if (topic.kind === 'repair' && useLocalEngine && !readOnly && !compound) {
      const manual = Boolean(topic.intent.field && topic.intent.value)
      const rows = manual ? repairRows(requestContext, plan.refs, true) : automaticRepairRows(requestContext, plan.refs)
      if (rows.length && (!manual || rows.length === 1)) {
        setRepair({ request: { librarySession: sessionId, rows, intent: topic.intent }, trigger: input.current, manual })
      }
    }
  }, [
    conversation.input, conversation.turns, conversation.followUpRef, conversation.includeImages,
    waiting, resetting, context, scope, pageScope, currentTrade, override, week, symbolCatalog, symbolsFor, strategies, scopeTrade, scopeTradeImageCount,
    visionSupported, latestNoteRaw, trades, effectiveExcerpt, currentTradingDayKey, tradingDayStartHour, currency,
    strategyNames, api, settings, settingsError, activeKey, sessionId, orderHistory, submit, voice, quickNotes, backtestProjects, weeklyReviews,
    agentPref.thinkingMode, agentPref.executionMode, agentEnv, navigate, onClose, update, selectedWeek, refreshSettings, selectedVisibleIds,
    feedbackMemory.list,
  ])

  useEffect(() => {
    if (!visible || !pendingPrompt || !context) return
    onConsumePendingPrompt?.()
    void send(pendingPrompt, { target: pendingTarget })
  }, [visible, pendingPrompt, pendingTarget, context, onConsumePendingPrompt, send])

  if (!visible) return null

  const cutoff30d = shiftCalendarDay(currentTradingDayKey, -29)
  const stageLiveTrades = trades.filter(trade => trade.tradeKind === 'live' && trade.liveStageId === stageId && !trade.deletedAt)
  const last30dIds = stageLiveTrades.filter(trade => {
    const key = trade.closedTradingDayKey ?? trade.closedAt?.slice(0, 10) ?? trade.openedAt.slice(0, 10)
    return key >= cutoff30d
  }).map(trade => trade.id)
  const stageAllIds = stageLiveTrades.map(trade => trade.id)
  const currentStageName = stages.find(stage => stage.id === stageId)?.name ?? '实盘'

  const options = new Map<string, { scope: AssistantScope; label: string }>()
  const add = (option: AssistantScope, label: string) => options.set(assistantScopeKey(option), { scope: option, label })
  if (pageScope.kind === 'workbench') add(pageScope, pageScope.label)
  add({ kind: 'week', mode: 'weekly-trades', target: week, symbol: '' }, '本周实盘')
  add({ kind: 'week', mode: 'weekly-trades', target: { ...week, weekStart: shiftCalendarDay(weekStart, -7) }, symbol: '' }, '上周实盘')
  add({ kind: 'week', mode: 'loss-reentry', target: week, symbol: '' }, '本周连亏重进')
  add({
    kind: 'workbench', mode: 'journal', librarySession: sessionId,
    key: `live-30d:${stageId}:${currentTradingDayKey}`,
    label: `近 30 天实盘 · ${currentStageName}`,
    visibleIds: last30dIds,
  }, '近 30 天实盘')
  add({
    kind: 'workbench', mode: 'journal', librarySession: sessionId,
    key: `live-stage:${stageId}`,
    label: `当前阶段实盘 · ${currentStageName}`,
    visibleIds: stageAllIds,
  }, '当前阶段实盘')
  if (selectedWeek.weekStart !== weekStart || selectedWeek.stageId !== stageId) {
    add({ kind: 'week', mode: 'weekly-trades', target: selectedWeek, symbol: '' }, '当前周复盘')
  }
  if (currentTrade) add({ kind: 'record', tradeId: currentTrade.id, librarySession: sessionId }, `${currentTrade.ref} · ${currentTrade.symbol}`)

  const symbols = scope.kind === 'week' ? symbolsFor(scope.target) : []
  const primaryScope = scope.kind === 'week' ? { ...scope, symbol: '' } : scope
  const primaryKey = assistantScopeKey(primaryScope)
  if (!options.has(primaryKey)) {
    add(primaryScope,
      scope.kind === 'record' ? scopeTrade ? `${scopeTrade.ref} · ${scopeTrade.symbol}` : '已选交易'
        : scope.kind === 'week' ? formatWeeklyReviewRange(scope.target.weekStart) : scope.label)
  }

  const scopeMetaText = scope.kind === 'week'
    ? `${formatWeeklyReviewRange(scope.target.weekStart)} · ${stages.find(stage => stage.id === scope.target.stageId)?.name ?? '实盘'}`
    : scope.kind === 'workbench'
      ? context ? `${context.eligibleCount} ${scope.mode === 'cases' ? '个案例' : '条记录'}` : '读取中…'
      : scopeTrade ? (scopeTrade.tradeKind === 'case' ? '案例详情' : '实盘详情') : '当前记录已不可用'

  const isWaitingHere = status?.kind === 'waiting'
  const canThink = Boolean(api && settings?.configured)
  const canAsk = Boolean(context)
  const openSettings = () => { onClose(); navigate(REVIEW_ASSISTANT_SETTINGS_PATH + '?section=connection') }
  const clearTransient = () => { setEvidence(null); setDraftOpen(false); setRepair(null); setPreviewError(''); setSendError(''); setAutofillError('') }
  const toggleLayoutMode = () => {
    setLayout(previous => {
      const next: AssistantLayoutPref = { ...previous, mode: previous.mode === 'docked' ? 'floating' : 'docked' }
      saveAssistantLayoutPref(next)
      return next
    })
  }
  const updateAgentPref = (patch: Partial<AssistantAgentPref>) => {
    setAgentPref(previous => {
      const next = { ...previous, ...patch }
      saveAssistantAgentPref(next)
      return next
    })
  }
  const handleExecuteActionPlan = async (turn: AssistantTurn, selectedIds: string[]) => {
    const plan = (turn.answer as RichReviewAnswer).rich?.actionPlan
    if (!plan) return
    const receipt = await executeAgentActionPlan(plan, selectedIds, {
      currentPlaybook: settings?.playbook,
      autoExecuted: false,
    })
    updateTurnExecutionReceipt(turn.id, receipt)
    if (plan.items.some(item => selectedIds.includes(item.id) && item.payload.kind === 'update_playbook')) {
      refreshSettings()
    }
  }
  const handleUndoActionPlan = async (turn: AssistantTurn, receipt: AgentExecutionReceipt) => {
    await undoAgentActionPlan(receipt)
    updateTurnExecutionReceipt(turn.id, { ...receipt, undone: true })
    if (receipt.rollback?.playbook) {
      refreshSettings()
    }
  }
  const navigateToTradeId = (tradeId: string) => {
    const found = useStore.getState().trades.find(t => t.id === tradeId && !t.deletedAt)
    if (found) openForReview(found)
  }
  const navigateToQuickNotes = (noteId: string) => {
    if (!useStore.getState().quickNotes.some(note => note.id === noteId)) return
    navigate(quickNotePath(noteId))
    if (!docked) onClose()
  }
  const startNewChat = () => {
    resetCurrent()
    clearTransient()
    setConfirmNewChat(false)
    setExpandedEvidence(new Set())
    delete positions.current[activeKey]
    if (threadScroll.current) threadScroll.current.scrollTop = 0
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
  }
  const selectScope = (next: AssistantScope) => {
    setEvidence(null)
    setRecentOpen(false)
    setOverride(assistantScopeKey(next) === assistantScopeKey(pageScope) ? null : { pageKey, scope: next })
  }
  const toggleEvidence = (key: string, open: boolean) => setExpandedEvidence(previous => {
    if (previous.has(key) === open) return previous
    const next = new Set(previous)
    if (open) next.add(key)
    else next.delete(key)
    return next
  })
  const openEvidence = (trade: Trade, stopLineAt?: string | null) => {
    if (threadScroll.current) positions.current[activeKey] = threadScroll.current.scrollTop
    update({ followUpRef: trade.ref })
    setEvidence({ trade, stopLineAt })
  }
  const confirmPendingAutofill = async (turn: AssistantTurn) => {
    if (applyingRef.current || !turn.pendingAutofill?.length) return
    applyingRef.current = true
    setApplying(true)
    setAutofillError('')
    try {
      const saved = await saveRecordRepairs(turn.pendingAutofill)
      const state = useStore.getState()
      if (state.librarySession !== sessionId) return
      const excerpt = turn.plan.scope.kind === 'record' && scope.kind === 'record' && turn.plan.scope.tradeId === scope.tradeId
        ? effectiveExcerpt : ''
      const refreshedContext = buildAssistantContext(turn.plan.scope, state.trades, currentTradingDayKey, tradingDayStartHour,
        currency, strategyNames, excerpt, turn.plan) ?? turn.context
      const refreshedAnswer = turn.plan.topic.kind === 'repair'
        ? describeVerifiedStopFill(turn.plan, turn.context, refreshedContext, turn.pendingAutofill)
        : answerAssistantQuestion(refreshedContext, turn.plan, false)
      const receipt = saved.actionId ? {
        actionId: saved.actionId,
        librarySession: sessionId,
        rows: turn.pendingAutofill.map(item => ({ ref: item.before.ref, value: item.changes[0].after, source: item.changes[0].source })),
      } : undefined
      resolvePendingAutofill(turn.id, receipt, refreshedContext, refreshedAnswer)
    } catch (error) {
      setAutofillError(userFacingErrorMessage(error, '自动补录未完成，请重试。'))
    } finally {
      applyingRef.current = false
      setApplying(false)
    }
  }
  const handleRegenerate = async (turn: AssistantTurn) => {
    if (waiting || resetting || applyingRef.current) return
    if (!canThink) {
      setSendError(settingsError || '连接模型后可以重新生成诊断。')
      return
    }
    const excerpt = turn.plan.scope.kind === 'record' && scope.kind === 'record' && turn.plan.scope.tradeId === scope.tradeId
      ? effectiveExcerpt : ''
    const latestContext = buildAssistantContext(turn.plan.scope, trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames, excerpt, turn.plan)
      ?? turn.context
    const task = turn.plan.reviewTask
    const prior = turn.answer.systemReview
    const review = task && task.kind !== 'patterns' ? task : prior ? {
      kind: prior.kind === 'noteAssessment' ? 'assessment' : 'rules',
      question: prior.reviewQuestion ?? turn.question, lookup: requestedSystemNavigation(turn.question),
      followUp: undefined, caseOnly: false,
    } : undefined
    const recordId = turn.plan.scope.kind === 'record' ? turn.plan.scope.tradeId : undefined
    const original = trades.find(t => t.id === recordId && !t.deletedAt)
    if (review && !review.lookup && !original) {
      setSendError('请重新选择要核对的原记录。')
      return
    }
    const trade = original && original.id === scopeTrade?.id ? { ...original, note: latestNoteRaw } : original
    const name = trade && strategyNames.get(trade.strategyId)
    const visionImages = !task && !prior && recordId === scopeTrade?.id && scopeTrade && conversation.includeImages && scopeTradeImageCount > 0 && visionSupported
      ? await loadTradeVisionImages(latestNoteRaw) : undefined
    const promptId = turn.plan.scope.kind === 'week' ? turn.plan.scope.mode : latestContext.summary.type
    const comparison = turn.answer.noteComparison
    if (comparison && (settings?.model !== comparison.model.name || (settings.baseUrl ?? DEFAULT_AI_BASE_URL) !== comparison.model.baseUrl)) {
      setSendError('模型已变化，请重新确认要发送的样本。')
      return
    }
    regenerate(turn.id, latestContext, {
      noteComparison: comparison,
      systemReview: review ? {
        trade, strategyName: name, question: review.question, assessNote: review.kind === 'assessment',
        lookup: review.lookup, caseOnly: review.caseOnly, followUp: review.followUp, versionId: prior?.versionId,
        ruleInstant: trade && prior?.timingInstants?.[trade.id],
        candidate: trade && !review.lookup ? findSimilarCase(feedbackMemory.list?.items ?? [], trade, trades, name ?? '', review.question) : undefined,
        supportsVision: visionSupported, seeImages: false,
        model: settings?.configured ? { name: settings.model, baseUrl: settings.baseUrl ?? DEFAULT_AI_BASE_URL } : undefined,
        customPrompt: settings?.prompts?.[promptId],
        feedback: feedbackForQuestion(feedbackMemory.list?.items, turn.plan, latestContext),
      } : undefined,
      customPrompt: settings?.prompts?.[promptId],
      playbook: settings?.playbook,
      feedback: feedbackForQuestion(feedbackMemory.list?.items, turn.plan, latestContext),
      thinkingMode: agentPref.thinkingMode,
      executionMode: agentPref.executionMode,
      ...(visionImages?.length ? { visionImages } : {}),
    })
  }
  const saveFeedback = async (turn: AssistantTurn) => {
    const draft = turn.answer.feedbackDraft
    if (!draft || feedbackSavePending.current) return
    feedbackSavePending.current = true
    setSavingFeedback(true)
    setFeedbackSaveError(undefined)
    try {
      const saved = await feedbackMemory.change({ kind: 'create', draft })
      resolveSavedFeedback(turn.id, saved)
    } catch (error) {
      setFeedbackSaveError({ turnId: turn.id, text: userFacingErrorMessage(error, '无法保存这条反馈。') })
    } finally {
      feedbackSavePending.current = false
      setSavingFeedback(false)
    }
  }
  const retryWithCurrentFeedback = () => {
    if (!status || status.kind === 'waiting') return
    retry(feedbackForQuestion(feedbackMemory.list?.items, status.attempt.plan, status.attempt.context))
  }
  const detailStateFor = (trade: Trade) => currentTrade
    ? relatedTradeDetailState(currentTrade.id, trade.id, location.state)
    : tradeDetailNavState({ pathname: location.pathname, search: location.search, anchorTradeId: trade.id })
  const openOriginal = (trade: Trade) => {
    if (currentTrade?.id === trade.id) return
    navigate(tradeDetailPath(trade), { state: detailStateFor(trade) })
  }
  const openForReview = (trade: Trade) => {
    openOriginal(trade)
    if (!docked) onClose()
  }
  const referenceLink = (trade: Trade): Pick<LinkProps, 'to' | 'state' | 'onClick'> => ({
    to: tradeDetailPath(trade),
    state: currentTrade?.id === trade.id ? location.state : detailStateFor(trade),
    onClick: event => {
      if (event.button !== 0 || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
      if (currentTrade?.id === trade.id) event.preventDefault()
      if (threadScroll.current) positions.current[activeKey] = threadScroll.current.scrollTop
      if (!docked) onClose()
    },
  })
  const internalLink = (href: string): Pick<LinkProps, 'to' | 'onClick'> => ({
    to: href,
    onClick: event => {
      if (event.button !== 0 || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
      if (href === location.pathname + location.search) event.preventDefault()
      if (threadScroll.current) positions.current[activeKey] = threadScroll.current.scrollTop
      if (!docked) onClose()
    },
  })
  const startPreview = () => {
    if (!chosen || chosen.scope.kind !== 'week') return
    setPreviewError('')
    try {
      setPreview(previewReviewAction(useStore.getState(), chosen.scope.target, chosen.draft))
    } catch (error) {
      setPreviewError(userFacingErrorMessage(error, '无法生成写入预览。'))
      const field = chosen.draft.action.trim() ? criteriaFieldId : draftFieldId
      document.getElementById(field)?.focus()
    }
  }
  const chooseDraft = (turn: AssistantTurn, index: number) => {
    const action = turn.answer.actions[index]
    if (!action || turn.plan.scope.kind !== 'week') return
    setPreviewError('')
    update({
      chosen: {
        turnId: turn.id, index, scope: turn.plan.scope,
        draft: { action: action.action, criteria: action.criteria },
      },
    })
  }
  const openDraft = (turn: AssistantTurn) => {
    if (threadScroll.current) positions.current[activeKey] = threadScroll.current.scrollTop
    if (chosen?.turnId !== turn.id) chooseDraft(turn, 0)
    setDraftOpen(true)
  }
  const editDraft = (field: 'action' | 'criteria', value: string) => {
    if (!chosen) return
    setPreviewError('')
    update({ chosen: { ...chosen, draft: { ...chosen.draft, [field]: value } } })
  }
  const toggleExcerpt = (include: boolean) => {
    update({
      includeExcerpt: include,
      excerpt: include ? (conversation.excerptManual ? conversation.excerpt : latestNotePlainText) : conversation.excerpt,
    })
  }

  const draftDestinationLabel = chosen?.scope.kind === 'week'
    ? `${chosen.scope.target.weekStart.slice(0, 4)}年 · ${formatWeeklyReviewRange(chosen.scope.target.weekStart)} · 下周行动`
    : ''

  const evidenceSummary = context?.summary
  const summary = evidenceSummary?.type === 'weekly-trades' ||
    (evidenceSummary?.type === 'workbench' && evidenceSummary.kind === 'journal') ? evidenceSummary : null
  const isCaseScope = scope.kind === 'record' ? scopeTrade?.tradeKind === 'case' : scope.kind === 'workbench' && scope.mode === 'cases'
  const promptExamples = scope.kind === 'record'
    ? isCaseScope ? ['核对这个案例的复盘证据', '这个案例有哪些已登记的判断依据？']
      : [
          context?.records[0]?.prices?.actualStopDistance != null ? '这笔实际止损多少点？' : '这笔的净盈亏和佣金是多少？',
          '核对这笔交易的复盘证据',
          '这笔交易有哪些已登记的错因？',
        ]
    : scope.kind === 'workbench'
      ? scope.mode === 'cases'
        ? ['当前范围有多少个案例？', '看看当前案例哪些复盘资料需要补齐。']
        : ['当前列表的胜率、净盈亏和平均 R 是多少？', '对比各策略与各交易时段的表现，并找出最大拖累。', '看看当前列表哪些复盘资料需要补齐。']
      : scope.mode === 'loss-reentry'
        ? [STOP_LINE_REVIEW_QUESTION, WEEKLY_READINESS_QUESTION]
        : [WEEKLY_DIAGNOSIS_QUESTION, '验收上周周复盘承诺，并对比本周各策略与时段表现。', WEEKLY_READINESS_QUESTION]

  const selectedCount = selectedVisibleIds?.length ?? 0
  const prefillQuickRecord = (promptPrefix: string) => {
    update({ input: promptPrefix })
    requestAnimationFrame(() => input.current?.focus())
  }
  const agentWorkflows = scope.kind === 'workbench' && scope.mode === 'cases'
    ? [
        {
          id: 'cases-audit',
          label: '盘点缺漏案例',
          icon: ListChecks,
          onRun: () => void send('盘点当前案例库中缺少正文、标签或待补充复盘依据的案例，并规划批量整理标签与重点标记。'),
        },
        {
          id: 'cases-cluster',
          label: '按错因聚类分析',
          icon: Layers,
          onRun: () => void send('按错因标签与策略维度汇总当前案例库，找出出现频率最高的 3 类重复问题并给出代表案例编号。'),
        },
        {
          id: 'cases-playbook',
          label: '提炼系统规则',
          icon: BookOpen,
          onRun: () => void send('结合当前案例库中的高频错因与标准案例，总结 1~3 条可直接执行的交易规则，并规划记入交易系统手册。'),
        },
        {
          id: 'cases-quick-note',
          label: '记一条随记',
          icon: NotebookPen,
          onRun: () => prefillQuickRecord('帮我记一条随记：'),
        },
      ]
    : scope.kind === 'record' && scopeTrade
      ? isCaseScope
        ? [
            {
              id: 'case-complete',
              label: '核对复盘证据',
              icon: SearchCheck,
              onRun: () => void send(`核对 ${scopeTrade.ref} 的复盘证据。`),
            },
            {
              id: 'case-similar',
              label: '对照相似案例',
              icon: SearchCheck,
              onRun: () => void send(`在案例库中检索与 ${scopeTrade.ref} 同品种或同错因的相似案例，对比异同并总结要点。`),
            },
            {
              id: 'case-playbook',
              label: '提炼规则入库',
              icon: BookOpen,
              onRun: () => void send(`从案例 ${scopeTrade.ref} 中提炼一条清晰可验收的规则，规划追加到我的交易系统手册。`),
            },
            {
              id: 'case-quick-note',
              label: '记一条随记',
              icon: NotebookPen,
              onRun: () => prefillQuickRecord(`关于 ${scopeTrade.ref} 记一条随记：`),
            },
          ]
        : [
            {
              id: 'trade-draft',
              label: '核对复盘证据',
              icon: SearchCheck,
              onRun: () => void send(`核对 ${scopeTrade.ref} 的复盘证据。`),
            },
            {
              id: 'trade-extract-case',
              label: '对照相似案例',
              icon: BookmarkPlus,
              onRun: () => void send(`检索与 ${scopeTrade.ref} 同品种或同错因的案例，列出来源记录。`),
            },
            {
              id: 'trade-audit',
              label: '核对止损与标签',
              icon: SearchCheck,
              onRun: () => void send(`核对 ${scopeTrade.ref} 的止损登记、复盘资料完整度与标签归类，缺失项直接规划补齐。`),
            },
            {
              id: 'trade-quick-note',
              label: '记一条随记',
              icon: NotebookPen,
              onRun: () => prefillQuickRecord(`关于 ${scopeTrade.ref} 记一条随记：`),
            },
          ]
      : [
          {
            id: 'organize-week',
            label: '本周收尾',
            icon: ListChecks,
            onRun: () => void send('帮我把当前周收尾'),
          },
          {
            id: 'weekly-deep',
            label: '周度深度复盘',
            icon: CalendarCheck2,
            onRun: () => void send('核对本周实盘表现与上周承诺，列出支持结论的交易证据，并建议一项可验收的下周行动。'),
          },
          {
            id: 'dictate-record',
            label: '记一笔 / 随记',
            icon: NotebookPen,
            onRun: () => prefillQuickRecord('帮我记一笔（交易计划 / 错过机会 / 随记）：'),
          },
          {
            id: 'extract-mistake-case',
            label: '查找值得复盘的交易',
            icon: BookmarkPlus,
            onRun: () => void send('列出当前范围内亏损最大的交易和已登记的错因，并提供原记录链接。'),
          },
        ]

  const otherRecent = recentConversations.filter(item => item.scopeKey !== activeKey)
  const unreadCount = otherRecent.filter(item => item.unread).length
  const statusNeedsSettings = status?.kind === 'error' && SETTINGS_RELATED_ERROR.test(status.message)
  const remainingChars = REVIEW_QUESTION_LIMIT - conversation.input.length
  const layoutAction = docked ? '切换为悬浮窗' : '停靠到右侧'

  return <PopoverSurface
    id="atlas-review-assistant-workspace"
    kind="modal"
    className={`assistant-workspace${docked ? ' is-docked' : ''}${resize ? ' is-resizing' : ''}`}
    style={docked ? { inlineSize: `${layout.dockedWidth}px` } : undefined}
    role="region"
    labelledBy={panelId}
    onFocusCapture={() => setFocused(true)}
    onBlur={event => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setFocused(false)
    }}
    onKeyDown={event => {
      if (preview || repair || confirmNewChat || event.defaultPrevented || event.repeat || isStorageCutoverInteractionLocked()) return
      if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return
      if (event.key !== 'Escape') {
        // 助手自己的控件有焦点时，全局快捷键让位给面板。只接管当前绑定的开关。
        const { bindings, cmdkOpen, lightbox } = useShortcutStore.getState()
        if (cmdkOpen || lightbox || recentOpen || isTypingTarget(event.target) ||
            (event.code !== 'Backquote' && isComposingKey(event.nativeEvent)) ||
            (event.target instanceof Element && event.target.closest('[role="menu"], [role="listbox"], [aria-expanded="true"][role="combobox"], select'))) return
        const binding = resolveBinding('global.toggleReviewAssistant', bindings)
        if (!binding || isSequence(binding) || !eventMatchesChord(event.nativeEvent, binding)) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (isComposingKey(event.nativeEvent)) return
      event.preventDefault()
      event.stopPropagation()
      if (recentOpen) setRecentOpen(false)
      else if (evidence) setEvidence(null)
      else if (draftTurn) setDraftOpen(false)
      else onClose()
    }}>
    {docked && (
      <div className="assistant-resize-handle" role="separator" aria-orientation="vertical" aria-label="调整复盘助手宽度"
        onMouseDown={event => {
          const panel = event.currentTarget.parentElement
          if (event.button !== 0 || !panel) return
          event.preventDefault()
          setResize({ startX: event.clientX, startWidth: panel.getBoundingClientRect().width })
        }} />
    )}
    <header className="assistant-workspace-header">
      <div className="assistant-title">
        <AssistantMark phase={waiting || applying ? 'thinking' : 'idle'} />
        <h2 id={panelId}>复盘助手</h2>
      </div>
      <div className="assistant-header-actions">
        {otherRecent.length > 0 && (
          <IconButton
            ref={recentTriggerRef}
            pressed={recentOpen}
            aria-expanded={recentOpen}
            aria-haspopup="menu"
            label={unreadCount ? `最近对话（${unreadCount} 条未读）` : '最近对话'}
            tooltip={unreadCount ? `最近对话 · ${unreadCount} 条已就绪` : '最近对话'}
            className={unreadCount ? 'assistant-has-unread' : undefined}
            onClick={() => setRecentOpen(open => !open)}>
            <History size={ICON_SM} aria-hidden />
          </IconButton>
        )}
        <IconButton
          ref={newChatTrigger}
          label="新对话"
          tooltip="新对话"
          disabled={resetting || applying || !hasCurrentHistory}
          onClick={() => conversation.turns.length || conversation.chosen ? setConfirmNewChat(true) : startNewChat()}>
          <SquarePen size={ICON_SM} aria-hidden />
        </IconButton>
        <IconButton label={canDock ? layoutAction : '加宽窗口后可停靠'}
          tooltip={canDock ? layoutAction : '加宽窗口后可停靠'} disabled={!canDock} onClick={toggleLayoutMode}>
          {docked ? <PictureInPicture2 size={ICON_SM} aria-hidden /> : <PanelRight size={ICON_SM} aria-hidden />}
        </IconButton>
        <IconButton label="模型设置" tooltip="模型与 Playbook 设置" onClick={openSettings}><Settings size={ICON_SM} aria-hidden /></IconButton>
        <IconButton ref={closeTrigger} label="关闭复盘助手" tooltip="关闭（Esc）" onClick={onClose}><X size={ICON_SM} aria-hidden /></IconButton>
      </div>
    </header>
    {recentOpen && otherRecent.length > 0 && recentPos && createPortal(
      <PopoverSurface
        ref={recentPopoverRef}
        kind="menu"
        className="assistant-recent-popover"
        style={{ top: `${recentPos.top}px`, right: `${recentPos.right}px` }}
        role="menu"
        aria-label="最近对话">
        <p className="assistant-recent-header">最近对话 · 本资料库保留</p>
        <ul className="assistant-recent-list">
          {otherRecent.slice(0, 8).map(item => (
            <li key={item.scopeKey} role="none">
              <button
                type="button"
                role="menuitem"
                className="assistant-recent-item"
                onClick={() => selectScope(item.scope)}>
                <span className="assistant-recent-title">
                  {item.unread && <span className="assistant-unread-dot" aria-label="未读" />}
                  <span>{item.scopeLabel}</span>
                </span>
                <span className="assistant-record-meta">
                  {item.waiting ? '生成中…' : `${item.turnCount} 轮`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverSurface>,
      document.body,
    )}
    {evidence ? <div className="assistant-workspace-scroll" ref={evidenceHeader} tabIndex={-1}>
      <AssistantEvidence key={evidence.trade.id} trade={evidence.trade} masked={masked} stopLineAt={evidence.stopLineAt}
        scopeDisabled={isWaitingHere} strategyName={strategyNames.get(evidence.trade.strategyId)}
        onBack={() => setEvidence(null)} onOriginal={() => openOriginal(evidence.trade)}
        onRepair={(trigger, correctStop) => setRepair({ request: {
          librarySession: sessionId, rows: [{ id: evidence.trade.id, gaps: [] }],
          ...(correctStop ? { intent: { field: 'initialStop', targetText: evidence.trade.ref } } : {}),
        }, trigger })}
        onScope={() => selectScope({ kind: 'record', tradeId: evidence.trade.id, librarySession: sessionId })} />
    </div> : draftTurn && chosen ? <>
      <div className="assistant-workspace-scroll">
        <section className="assistant-draft" aria-label="行动草稿">
          <header>
            <Button ref={draftBack} size="sm" onClick={() => setDraftOpen(false)}>
              <ArrowLeft size={ICON_SM} aria-hidden />返回问答
            </Button>
            <h3>行动草稿</h3>
            {draftDestinationLabel && <p className="assistant-meta">将追加至：{draftDestinationLabel}</p>}
            {draftTurn.answer.actions[chosen.index]?.rule === 'stop-line' &&
              <p className="assistant-meta">依据 Atlas 停做线规则</p>}
          </header>
          {draftTurn.answer.actions.length > 1 && <Select ariaLabel="选择行动草稿" value={String(chosen.index)}
            options={draftTurn.answer.actions.map((_, index) => ({ value: String(index), label: `草稿 ${index + 1}` }))}
            onValueChange={value => chooseDraft(draftTurn, Number(value))} />}
          <label>要做的一件事
            <textarea id={draftFieldId} rows={3} value={chosen.draft.action} maxLength={REVIEW_ACTION_LIMIT}
              onChange={event => editDraft('action', event.target.value)} />
          </label>
          <label>验收标准
            <textarea id={criteriaFieldId} rows={3} value={chosen.draft.criteria} maxLength={REVIEW_ACTION_LIMIT}
              onChange={event => editDraft('criteria', event.target.value)} />
          </label>
        </section>
      </div>
      <div className="assistant-draft-footer">
        {previewError && <InlineStatus tone="error" compact title={previewError} />}
        <Button ref={previewTrigger} variant="primary" onClick={startPreview}>预览写入</Button>
      </div>
    </> : <>
      <section className="assistant-scope" aria-label="提问范围">
        <div className="assistant-scope-row">
          <div className="assistant-scope-controls">
            <Select ariaLabel="诊断范围" value={primaryKey} disabled={applying}
              options={[...options].map(([value, item]) => ({ value, label: item.label }))}
              onValueChange={value => { const next = options.get(value); if (next) selectScope(next.scope) }} />
            {scope.kind === 'week' && symbols.length > 0 &&
              <Select ariaLabel="品种范围" value={scope.symbol} disabled={applying}
                options={[{ value: '', label: '全部品种' }, ...symbols.map(symbol => ({ value: symbol, label: symbol }))]}
                onValueChange={value => selectScope({ ...scope, symbol: value })} />}
          </div>
          <span className="assistant-scope-meta">{scopeMetaText}</span>
        </div>
        {settings && !settings.configured && (
          <InlineStatus tone="neutral" compact
            title="本地核算模式 · 连接 AI 模型开启看图与跨记录分析"
            action={<Button size="sm" variant="bordered" onClick={openSettings}>去配置</Button>} />
        )}
        {waitingElsewhere && (
          <InlineStatus tone="progress" compact
            title={`后台仍在生成：${waitingElsewhere.scopeLabel}`}
            action={<div className="assistant-pending-autofill-actions">
              <Button size="sm" variant="bordered" onClick={() => selectScope(waitingElsewhere.scope)}>查看</Button>
              <Button size="sm" variant="ghost" onClick={() => cancel(waitingElsewhere.scopeKey)}>取消</Button>
            </div>} />
        )}
      </section>
      <div className="assistant-workspace-scroll" key={activeKey} ref={threadScroll}
        onScroll={event => { positions.current[activeKey] = event.currentTarget.scrollTop }}>
        {conversation.turns.length === 0 && !isWaitingHere && <div className="assistant-intro">
          {summary && <dl className="assistant-overview" aria-label="范围内交易结果">
            <div><dt>净盈亏 USD</dt><dd>{fmtMoney(summary.usdNet, 'USD', masked)}</dd></div>
            <div><dt>平均 R</dt><dd>{fmtR(summary.averageR)}</dd></div>
            <div><dt>已平仓</dt><dd>{summary.closed} 笔</dd>
              {summary.missed > 0 && <small>{summary.missed} 笔错过</small>}</div>
          </dl>}
          {summary && summary.closed > 0 && summary.usdNet === null && (
            <p className="assistant-meta">当前范围未含可汇总的 USD 净盈亏记录，仍可按单笔原币种或 R 值核对。</p>
          )}
          {summary?.type === 'weekly-trades' && scope.kind === 'week' && scope.mode === 'loss-reentry' &&
            <p className="assistant-meta">{summary.reentry.fast} 次快速重进 · 停做线触发后 {summary.reentry.afterStop} 笔开仓</p>}
          <section className="assistant-workflow-section" aria-label="快捷工作流">
            <p className="assistant-section-label">快捷工作流</p>
            <div className="assistant-workflow-grid">
              {agentWorkflows.map(wf => {
                const Icon = wf.icon
                return (
                  <button key={wf.id} type="button" className="assistant-workflow-tile"
                    disabled={waiting || applying} onClick={wf.onRun}>
                    <Icon size={ICON_SM} aria-hidden />
                    <span>{wf.label}</span>
                  </button>
                )
              })}
            </div>
          </section>
          <section className="assistant-examples-section" aria-label="推荐问题">
            <p className="assistant-section-label">试试这样问</p>
            <ul className="assistant-examples">
              {promptExamples.map(example => (
                <li key={example}>
                  <button type="button" className="assistant-example-row" disabled={waiting || applying}
                    onClick={() => void send(example)}>
                    <span>{example}</span>
                    <ArrowUpRight size={ICON_SM} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </section>
          {context && context.records.length > 0 && <details open={expandedEvidence.has(activeKey)}
            onToggle={event => toggleEvidence(activeKey, event.currentTarget.open)}>
            <DisclosureSummary>
              {scope.kind === 'record' && isCaseScope ? '案例证据' : isCaseScope ? '范围内案例' : '范围内交易证据'}（
              {context.eligibleCount > context.records.length
                ? `已按重点抽样 ${context.records.length}／${context.eligibleCount}`
                : context.records.length}）
            </DisclosureSummary>
            <AssistantRecordList trades={Object.values(context.tradesByAlias)}
              onEvidence={trade => openEvidence(trade, context.records.find(row => row.displayRef === trade.ref)?.stopLineAt)} />
          </details>}
        </div>}
        <AssistantThread
          turns={conversation.turns}
          chosen={chosen}
          masked={masked}
          applying={applying}
          canAskAi={canThink}
          allTrades={trades}
          referenceLink={referenceLink}
          internalLink={internalLink}
          navigationData={{ quickNotes, backtestProjects, strategies, weeklyReviews, liveStages: stages }}
          expandedEvidence={expandedEvidence}
          onToggleEvidence={toggleEvidence}
          waitingStatus={status?.kind === 'waiting' ? status : undefined}
          onSendFollowUp={prompt => void send(prompt)}
          onEvidence={openEvidence}
          onReviewTrade={openForReview}
          onRepair={(request, trigger) => setRepair({ request, trigger, manual: Boolean(request.intent?.value) })}
          onConfirmAutofill={turn => void confirmPendingAutofill(turn)}
          onRegenerate={turn => void handleRegenerate(turn)}
          onPromoteToAi={turn => void handleRegenerate(turn)}
          onSaveFeedback={turn => void saveFeedback(turn)}
          feedbackBusy={!feedbackMemory.list || savingFeedback}
          feedbackReadError={feedbackMemory.error}
          feedbackSaveError={feedbackSaveError}
          onCancel={() => cancel(activeKey)}
          onExecuteActionPlan={handleExecuteActionPlan}
          onUndoActionPlan={handleUndoActionPlan}
          onNavigateTradeId={navigateToTradeId}
          onNavigateQuickNotes={navigateToQuickNotes}
          onDraft={openDraft} />
        {status && status.kind !== 'cancelled' && status.attempt.readinessFilter &&
          <AssistantReadinessPanel context={status.attempt.context} filter={status.attempt.readinessFilter}
            open={expandedEvidence.has(`readiness:${status.attempt.request.id}`)}
            onToggle={open => toggleEvidence(`readiness:${status.attempt.request.id}`, open)}
            onTrade={openForReview} />}
      </div>
      <form className="assistant-composer" onSubmit={event => { event.preventDefault(); void send() }}>
        {sendError && <InlineStatus tone="neutral" compact title={sendError} action={<Button size="sm" onClick={openSettings}>模型设置</Button>} />}
        {voice.error && <InlineStatus tone="warning" compact title={voice.error} action={<Button size="sm" variant="ghost" onClick={voice.clearError}>知道了</Button>} />}
        {applying && <InlineStatus tone="progress" compact title="正在补录有开仓证据的初始止损距离" />}
        {autofillError && <InlineStatus tone="error" compact title={autofillError} />}
        {context?.eligibleCount === 0 && <InlineStatus tone="neutral" compact
          title={scope.kind === 'workbench' ? '当前筛选没有匹配记录。' : '当前范围没有可用的交易证据。'} />}
        {!context && scope.kind !== 'workbench' && <InlineStatus tone="warning" compact title="这笔记录已不可用，请切换范围。" />}
        {status?.kind === 'error' && <InlineStatus tone="error" compact title={status.message}
          action={<div className="assistant-pending-autofill-actions">
            {statusNeedsSettings && <Button size="sm" variant="bordered" onClick={openSettings}>模型设置</Button>}
            <Button size="sm" variant="bordered" onClick={retryWithCurrentFeedback}>重试</Button>
          </div>} />}
        {status?.kind === 'cancelled' && <InlineStatus tone="neutral" compact title="已取消本次提问。"
          action={<Button size="sm" variant="bordered" onClick={retryWithCurrentFeedback}>重试</Button>} />}
        {conversation.followUpRef && <div className="assistant-follow-up">
          <span className="assistant-meta">追问依据 · {conversation.followUpRef}</span>
          <IconButton label="移除追问依据" size="sm" disabled={isWaitingHere}
            onClick={() => update({ followUpRef: undefined })}><X size={ICON_SM} aria-hidden /></IconButton>
        </div>}
        {voice.listening && (
          <p className="assistant-meta assistant-voice-live">
            正在听写中文语音…{voice.interim ? `「${voice.interim}」` : '请开始说话'}
          </p>
        )}
        {selectedCount > 0 && (
          <div className="assistant-selection-pill">
            <CheckSquare size={ICON_SM} aria-hidden />
            <span>已勾选列表 {selectedCount} 条记录 · 可直接让 Agent 批量处理</span>
          </div>
        )}
        <div className="assistant-composer-box">
          <textarea aria-label="输入复盘问题" placeholder={conversation.turns.length ? '继续追问或下达操作指令…' : '提问复盘、查数据，或让 Agent 整理记录…'}
            ref={input} rows={2} value={conversation.input} maxLength={REVIEW_QUESTION_LIMIT} disabled={applying}
            onChange={event => { setSendError(''); setAutofillError(''); update({ input: event.target.value }) }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || isComposingKey(event.nativeEvent)) return
              event.preventDefault()
              void send()
            }} />
          <div className="assistant-composer-toolbar" aria-label="输入与运行模式">
            <div className="assistant-composer-modes">
              <SegmentedControl<AgentThinkingMode>
                label="推理深度"
                size="sm"
                className="assistant-composer-segment"
                value={agentPref.thinkingMode}
                onChange={thinkingMode => updateAgentPref({ thinkingMode })}
                options={[
                  {
                    value: 'fast',
                    label: '快速',
                    wrap: btn => <Tooltip key="fast" label="快速响应模式" content="响应更快，适合日常查库、打标签与快速记录">{btn}</Tooltip>,
                  },
                  {
                    value: 'deep',
                    label: '深度',
                    wrap: btn => <Tooltip key="deep" label="深度思考模式" content="延长推理与输出额度，适合周度深度复盘与复杂诊断">{btn}</Tooltip>,
                  },
                ]}
              />
              <SegmentedControl<AgentExecutionMode>
                label="执行授权模式"
                size="sm"
                className="assistant-composer-segment"
                value={agentPref.executionMode}
                onChange={executionMode => updateAgentPref({ executionMode })}
                options={[
                  {
                    value: 'confirm',
                    label: '确认',
                    wrap: btn => <Tooltip key="confirm" label="所有改动均先确认" content="全部写入操作均先展示执行计划与变更明细，确认后再执行">{btn}</Tooltip>,
                  },
                  {
                    value: 'auto-light',
                    label: '自动',
                    wrap: btn => <Tooltip key="auto-light" label="轻量操作自动执行并支持整批撤销" content="打标签、加星、随记、手册等轻量可逆操作自动执行并附带一键撤销；删除与新建仍需确认">{btn}</Tooltip>,
                  },
                ]}
              />
            </div>
            <div className="assistant-composer-actions">
              {scopeTrade && <AssistantAttachments key={scopeTrade.id}
                includeExcerpt={conversation.includeExcerpt} excerpt={effectiveExcerpt}
                includeImages={conversation.includeImages && visionSupported && scopeTradeImageCount > 0}
                imageCount={Math.min(3, scopeTradeImageCount)} canAttachImages={visionSupported} busy={isWaitingHere}
                onToggleExcerpt={toggleExcerpt} onToggleImages={includeImages => update({ includeImages })}
                onChangeExcerpt={excerpt => update({ excerpt, excerptManual: true })} onOpenSettings={openSettings} />}
              <IconButton
                label="语音速记"
                tooltip={voice.listening ? '停止听写' : '语音速记'}
                className="assistant-voice-btn"
                pressed={voice.listening}
                disabled={applying}
                onClick={voice.toggle}>
                {voice.listening ? <MicOff size={ICON_SM} aria-hidden /> : <Mic size={ICON_SM} aria-hidden />}
              </IconButton>
              <Tooltip asChild label="发送问题" content="发送（Enter）">
                <Button type="submit" variant="primary" size="sm" className="assistant-send-btn" aria-label="发送问题"
                  disabled={!canAsk || waiting || resetting || applying || !conversation.input.trim()}>
                  <ArrowUp size={ICON_SM} aria-hidden />
                </Button>
              </Tooltip>
            </div>
          </div>
        </div>
        {remainingChars <= 200 && (
          <p className="assistant-meta assistant-char-count">还可以输入 {remainingChars} 字</p>
        )}
      </form>
    </>}
    {preview && <AssistantWritePreview preview={preview} returnFocusTo={previewTrigger.current}
      onClose={() => setPreview(null)} onFinish={() => { update({ chosen: null }); setPreview(null); setDraftOpen(false) }} />}
    {repair?.manual && <RecordRepairDialog request={repair.request} returnFocusTo={repair.trigger}
      onClose={() => setRepair(null)} onOriginal={trade => { setRepair(null); openForReview(trade) }} />}
    {repair && !repair.manual && <AutomaticRepairDialog request={repair.request} returnFocusTo={repair.trigger}
      history={orderHistory?.session === sessionId ? orderHistory.history : []}
      onHistory={history => setOrderHistory({ session: sessionId, history })}
      onClose={() => setRepair(null)} onManual={() => setRepair({ ...repair, manual: true })} />}
    {confirmNewChat && <ModalShell size="compact" title="清空当前范围对话？"
      description="将清空当前范围的问答记录和未写入的行动草稿，不影响其他范围的对话历史。"
      initialFocusSelector="[data-assistant-keep-chat]" returnFocusTo={newChatTrigger.current}
      onClose={() => setConfirmNewChat(false)}
      footer={<>
        <Button variant="bordered" data-assistant-keep-chat="" onClick={() => setConfirmNewChat(false)}>返回对话</Button>
        <Button variant="danger" onClick={startNewChat}>清空并开始</Button>
      </>} />}
  </PopoverSurface>
}
