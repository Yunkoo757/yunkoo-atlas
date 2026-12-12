import { shiftCalendarDay } from '@/lib/calendarDay'
import { weeklyReviewMarkedTradeIds } from '@/data/weeklyReviewTradeReferences'
import { useNavigationIntent } from '@/hooks/useNavigationIntent'
import { useValueMotion } from '@/hooks/useValueMotion'
import { buildWeeklyReviewHistory } from '@/lib/weeklyReviewHistory'
import { WindowToolbarHost } from '@/components/ui/Toolbar'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { PerformanceDataNotice } from '@/components/PerformanceDataNotice'
import { SaveStatusIndicator } from '@/components/SaveStatusIndicator'
import { PopoverSurface } from '@/components/ui/PopoverSurface'
import { ICON_MD, ICON_SM } from '@/icons/iconSize'
import { DisclosureIcon } from '@/icons/StateIcons'
import { lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  Link,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import { Editor } from '@/editor/Editor'
import { EmptyState } from '@/components/EmptyState'
import { NoteLoadRecovery } from '@/components/NoteLoadRecovery'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  RotateCcw,
  X,
} from '@/icons/appIcons'
import {
  buildWeeklyCommitmentEvidence,
  buildWeeklyReviewMetrics,
  buildWeeklyReviewTradeSelection,
  buildWeeklyReviewTrend,
  aggregateWeeklyReviewScoresForWeek,
  createWeeklyReview,
  missingWeeklyReviewSnapshotCategories,
  missedTradesInWeek,
  resolveWeeklyReviewDataSource,
  summarizeWeeklyMistakeDimensions,
  WEEKLY_MISTAKE_DIMENSIONS,
  weeklyReviewScoreAverage,
  formatWeeklyReviewRange,
  weekStartFor,
  weekEndFor,
  type WeeklyReview,
  type WeeklyReviewEvidenceTrade,
  type WeeklyCommitmentResult,
  type WeeklyPreviousCommitment,
  type WeeklyReconciliationSummary,
} from '@/data/weeklyReviews'
import { MISS_REASON_META, type MissReason, type Trade } from '@/data/trades'
import { fmtMoney, fmtR } from '@/lib/format'
import { formatTradeCashPnl } from '@/lib/cashCurrency'
import { tradeMetricTone } from '@/lib/tradeRowPresentation'
import type { LegacyCashCurrencyAssumption } from '@/storage/types'
import { stageContainsWeeklyReviewPeriod, weeklyReviewYear } from '@/lib/weeklyReviewPeriod'
import { toast } from '@/lib/toast'
import { evaluateWeeklyReviewCompletion, WEEKLY_REQUIRED_COUNT } from '@/lib/weeklyReviewCompletion'
import { submitWeeklyReview } from '@/lib/submitWeeklyReview'
import {
  buildWeeklyReviewReturnSearch,
  buildWeeklyReviewSearch,
  resolveWeeklyReviewRouteState,
  type WeeklyReviewTab,
} from '@/lib/weeklyReviewRouteState'
import { Tooltip } from '@/components/ui/Tooltip'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { IconButton } from '@/components/ui/IconButton'
import { Select } from '@/components/ui/Select'
import {
  tradeDetailNavState,
  tradeDetailPath,
  type TradeDetailFrom,
} from '@/lib/tradeRoute'
import { getWeeklyRiskStatus } from '@/lib/weeklyRiskPresentation'
import { WeeklyRiskEvidence } from '@/views/WeeklyRiskEvidence'
import { noteDraftKey } from '@/storage/noteDrafts'
import { useStore } from '@/store/useStore'
import { useSaveStatus } from '@/store/saveStatus'
import { parseTradeWorkspaceQuery } from '@/lib/tradeWorkspaceQuery'
import { useBusinessDateAnchor } from '@/hooks/useLocalDateKey'
import {
  peekTradeReturnRequest,
  rememberTradeReturnAnchor,
  useTradeReturnAnchor,
} from '@/hooks/useTradeReturnAnchor'
import {
  focusWeeklyIssue,
  unsavedContentIssue,
  getWeeklyVisualIssues,
  type WeeklyVisualIssue,
} from '@/lib/weeklyReviewVisualState'
import { WEEKLY_EVIDENCE_QUESTION, type ReviewAssistantTarget } from '@/features/reviewAssistant/reviewTarget'
import type { ReconciliationSummaryPreview } from '@/features/reviewAssistant/commitReviewAction'
import { evaluateWeekendReviewCommitment, reconciliationCounts, weekendReviewAction } from '@/features/reviewAssistant/weekendReview'
import { useDraftNoteEditor } from './useDraftNoteEditor'
import { withLibrarySession } from './withLibrarySession'
import './WeeklyReviewView.css'

function reportWeeklyDraftFailure() {
  useSaveStatus.getState().setError('周复盘正文仍保留在本次会话，可重试保存')
}

const WeeklyReviewScoreChart = lazy(() =>
  import('./WeeklyReviewScoreChart').then((module) => ({ default: module.WeeklyReviewScoreChart })),
)

const STRENGTH_TAGS = ['耐心等待', '计划内交易', '执行果断', '仓位克制', '及时止损', '复盘充分']
const SCORE_FIELDS = [
  { key: 'executionScore', fieldId: 'score-execution', label: '执行纪律' },
  { key: 'riskScore', fieldId: 'score-risk', label: '风险管理' },
  { key: 'emotionScore', fieldId: 'score-emotion', label: '情绪稳定' },
] as const
const SCORE_LEVELS = [
  { value: 1, label: '明显偏离' },
  { value: 2, label: '需要纠正' },
  { value: 3, label: '基本做到' },
  { value: 4, label: '执行良好' },
  { value: 5, label: '稳定执行' },
] as const
const COMMITMENT_RESULTS: { value: WeeklyCommitmentResult; label: string }[] = [
  { value: 'done', label: '做到' },
  { value: 'partial', label: '部分做到' },
  { value: 'missed', label: '未做到' },
  { value: 'not-applicable', label: '本周不适用' },
]
const SNAPSHOT_CATEGORY_LABELS = {
  metrics: '指标快照',
  evidence: '交易证据快照',
  risk: '风控快照',
}

type ReviewPatch = Partial<Pick<
  WeeklyReview,
  | 'executionScore'
  | 'riskScore'
  | 'emotionScore'
  | 'strengthTags'
  | 'mistakeTags'
  | 'highlightTradeIds'
  | 'mistakeTradeIds'
  | 'followUpTradeIds'
  | 'contentHtml'
  | 'commitmentText'
  | 'commitmentCriteria'
  | 'previousCommitmentResult'
  | 'previousCommitment'
>>

function weekLabel(start: string, currentWeek: string, isCurrentStage = false): string {
  if (isCurrentStage && start === currentWeek) return '本周'
  if (isCurrentStage && start === shiftCalendarDay(currentWeek, -7)) return '上周'
  return `${Number(start.slice(5, 7))}月${Number(start.slice(8, 10))}日`
}

function toggleValue(values: string[], value: string): string[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
}

function WeeklyResultIssue({
  tradeId,
  trades,
  kind,
  label,
  detailFrom,
}: {
  tradeId: string | undefined
  trades: readonly Trade[]
  kind: 'conflict' | 'pending'
  label: string
  detailFrom: (anchorTradeId: string) => TradeDetailFrom
}) {
  const trade = tradeId ? trades.find((item) => item.id === tradeId) : undefined
  if (!trade) return <p>{label}</p>
  const from = detailFrom(`weekly-result:${trade.id}`)
  return (
    <div className="wr-result-issue" data-trade-id={from.anchorTradeId}>
      <span>{label}</span>
      <Link
        className="ui-btn ui-btn-ghost ui-btn-sm"
        data-weekly-result-link={kind}
        data-trade-primary-action
        to={tradeDetailPath(trade)}
        state={tradeDetailNavState(from, { focusField: 'result' })}
        onClick={() => rememberTradeReturnAnchor(from)}
      >
        {kind === 'conflict' ? '核对结果' : '补结果'}
      </Link>
    </div>
  )
}

function TradeEvidence({
  trade,
  review,
  onPatch,
  detailFrom,
  legacyCashCurrencyAssumption,
}: {
  trade: WeeklyReviewEvidenceTrade
  review: WeeklyReview
  onPatch: (patch: ReviewPatch) => void
  detailFrom: TradeDetailFrom
  legacyCashCurrencyAssumption: LegacyCashCurrencyAssumption | null
}) {
  const privacyMode = useStore((state) => state.display.privacyMode)
  const available = useStore(state => state.trades.some(item => item.id === trade.id && !item.deletedAt &&
    item.tradeKind === 'live' && item.liveStageId === review.liveStageId))
  const isMissedTrade = trade.status === 'missed'
  const displayedMetric = trade.pnl == null ? trade.rMultiple : privacyMode ? null : trade.pnl
  const resultTone = isMissedTrade ? 'opportunity' : tradeMetricTone(trade.status, displayedMetric)
  const result = isMissedTrade
    ? `错过 · ${MISS_REASON_META[trade.missReason ?? 'other'].label}`
    : typeof trade.pnl === 'number'
      ? formatTradeCashPnl(trade, legacyCashCurrencyAssumption, privacyMode)
      : fmtR(trade.rMultiple)
  const evidence = <>
        <span className="wr-symbol">{trade.symbol}</span>
        <span>{trade.ref}</span>
        <span className={`wr-result is-${resultTone}`}>
          {result}
        </span>
  </>
  const roleButtons = [
    { key: 'highlightTradeIds' as const, label: '做得好' },
    { key: 'mistakeTradeIds' as const, label: '犯错' },
    { key: 'followUpTradeIds' as const, label: '待研究' },
  ]
  return (
    <article className="wr-trade-row" data-trade-id={detailFrom.anchorTradeId}>
      {available ? <Link
        to={tradeDetailPath(trade)}
        state={tradeDetailNavState(detailFrom)}
        onClick={() => rememberTradeReturnAnchor(detailFrom)}
        className="wr-trade-main"
        data-trade-primary-action
      >
        {evidence}
      </Link> : <span className="wr-trade-main" aria-disabled="true" title="原记录不可用，仅展示复盘快照">{evidence}</span>}
      {!isMissedTrade ? (
        <div className="wr-trade-roles" aria-label={`${trade.symbol} 复盘角色`}>
          {roleButtons.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              aria-pressed={review[key].includes(trade.id)}
              onClick={() => onPatch({ [key]: toggleValue(review[key], trade.id) })}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </article>
  )
}

type WeeklyReviewProps = { header?: ReactNode }

const WeeklyReconciliationDialog = lazy(() => import('@/components/WeeklyReconciliationDialog')
  .then(module => ({ default: module.WeeklyReconciliationDialog })))
const WeekendReconciliationSummaryDialog = lazy(() => import('@/features/reviewAssistant/WeekendReconciliationSummaryDialog')
  .then(module => ({ default: module.WeekendReconciliationSummaryDialog })))

export const WeeklyReviewView = withLibrarySession<WeeklyReviewProps>(WeeklyReviewWorkspace)

function WeeklyReviewWorkspace({ header, librarySession }: WeeklyReviewProps & { librarySession: number }) {
  const windowToolbar = useContext(WindowToolbarHost)
  const trades = useStore((state) => state.trades)
  const privacyMode = useStore((state) => state.display.privacyMode)
  const tradingDayStartHour = useStore((state) => state.display.tradingDayStartHour)
  const legacyCashCurrencyAssumption = useStore((state) => state.profile.legacyCashCurrencyAssumption)
  const liveStages = useStore((state) => state.liveStages)
  const currentLiveStageId = useStore((state) => state.currentLiveStageId)
  const reviews = useStore((state) => state.weeklyReviews)
  const assignedReviews = useMemo(
    () => reviews.filter((review) => typeof review.liveStageId === 'string'),
    [reviews],
  )
  const upsertReview = useStore((state) => state.upsertWeeklyReview)
  const updateReview = useStore((state) => state.updateWeeklyReview)
  const reopenWeeklyReview = useStore((state) => state.reopenWeeklyReview)
  const businessDateAnchor = useBusinessDateAnchor()
  const currentWeek = weekStartFor(businessDateAnchor.currentTradingDayKey)
  const location = useLocation()
  const navigate = useNavigate()
  const workspaceQuery = useMemo(
    () => parseTradeWorkspaceQuery(location.search, liveStages, currentLiveStageId),
    [currentLiveStageId, liveStages, location.search],
  )
  const selectedReviewStage = workspaceQuery.stage === 'current'
    ? liveStages.find((stage) => stage.id === currentLiveStageId)
    : workspaceQuery.stage === 'all-history'
      ? [...liveStages].filter((stage) => stage.status === 'archived').sort((left, right) => right.sequence - left.sequence)[0]
      : liveStages.find((stage) => stage.id === workspaceQuery.stage)
  const selectedReviewStageId = selectedReviewStage?.id ?? currentLiveStageId
  const returnRequest = peekTradeReturnRequest(
    { pathname: location.pathname, search: location.search },
    location.state,
  )
  const verifiedReturnWeekRef = useRef<string | undefined>(undefined)
  const verifiedReturnReviewIdRef = useRef<string | undefined>(undefined)
  const requestedReturnWeek = returnRequest?.restoreSearch === undefined
    ? null
    : new URLSearchParams(returnRequest.restoreSearch).get('week')
  const requestedReturnReviewId = returnRequest?.restoreSearch === undefined
    ? null
    : new URLSearchParams(returnRequest.restoreSearch).get('review')
  if (requestedReturnWeek) verifiedReturnWeekRef.current = requestedReturnWeek
  if (requestedReturnReviewId) verifiedReturnReviewIdRef.current = requestedReturnReviewId
  const [returnRestoreActive, setReturnRestoreActive] = useState(Boolean(returnRequest))
  const allStages = workspaceQuery.stage === 'all'
  const historyItems = useMemo(() => buildWeeklyReviewHistory({
    trades, reviews: assignedReviews, stageIds: liveStages.map((stage) => stage.id),
    selectedStageId: selectedReviewStageId, currentWeek, tradingDayStartHour,
    currentTradingDayKey: businessDateAnchor.currentTradingDayKey, allStages,
  }).filter(item => {
    if (selectedReviewStage?.status === 'archived' && item.liveStageId !== selectedReviewStageId) return false
    const owner = liveStages.find(stage => stage.id === item.liveStageId)
    return !!item.review || owner?.status !== 'archived' ||
      stageContainsWeeklyReviewPeriod(owner, item.week, weekEndFor(item.week))
  }), [selectedReviewStage, allStages, trades, assignedReviews, liveStages, selectedReviewStageId, currentWeek, tradingDayStartHour, businessDateAnchor.currentTradingDayKey])
  const availableWeeks = useMemo(() => [...new Set(historyItems.map((item) => item.week))], [historyItems])
  const routeReviews = useMemo(() => allStages
    ? historyItems.map((item) => ({ id: item.routeId, weekStart: item.week, liveStageId: item.liveStageId }))
    : historyItems.flatMap(item => item.review ? [item.review] : []), [allStages, historyItems])
  const routeResolution = useMemo(
    () => resolveWeeklyReviewRouteState(
      returnRequest?.restoreSearch ?? location.search,
      {
        currentWeek: selectedReviewStage?.status === 'archived' ? historyItems[0]?.week ?? currentWeek : currentWeek,
        availableWeeks,
        availableReviews: routeReviews.map((review) => ({
          id: review.id,
          weekStart: review.weekStart,
          liveStageId: review.liveStageId,
        })),
        currentLiveStageId: selectedReviewStageId,
        verifiedReturnWeek: verifiedReturnWeekRef.current,
        verifiedReturnReviewId: verifiedReturnReviewIdRef.current,
      },
    ),
    [selectedReviewStage, historyItems, routeReviews, availableWeeks, currentWeek, location.search, returnRequest?.restoreSearch, selectedReviewStageId],
  )
  const { selectedWeek, selectedReviewId, tab } = routeResolution.state
  const [showAllEvidence, setShowAllEvidence] = useState(Boolean(returnRequest))
  const mainContentRef = useRef<HTMLElement>(null)
  const historyPickerRef = useRef<HTMLDetailsElement>(null)
  const [historyCursor, setHistoryCursor] = useState<string | null>(null)
  const evidenceRef = useRef<HTMLDetailsElement>(null)
  const riskRef = useRef<HTMLDetailsElement>(null)
  const commitmentRef = useRef<HTMLDetailsElement>(null)
  const resultNoticeRef = useRef<HTMLDetailsElement>(null)
  const evidenceButtonRef = useRef<HTMLButtonElement>(null)
  const riskButtonRef = useRef<HTMLButtonElement>(null)
  const reconcileButtonRef = useRef<HTMLButtonElement>(null)
  const weeklyCloseoutButton = useRef<HTMLButtonElement>(null)
  const openEvidence = useCallback((kind: 'evidence' | 'risk') => {
    const target = kind === 'evidence' ? evidenceRef.current : riskRef.current
    if (!target) return
    target.open = true
    target.querySelector('summary')?.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [])
  const closeEvidence = (kind: 'evidence' | 'risk') => {
    const disclosure = kind === 'evidence' ? evidenceRef.current : riskRef.current
    if (disclosure) disclosure.open = false
    const trigger = kind === 'evidence' ? evidenceButtonRef.current : riskButtonRef.current
    trigger?.focus()
  }
  useEffect(() => {
    const closePicker = (event: PointerEvent | KeyboardEvent) => {
      const picker = historyPickerRef.current
      if (!picker?.open || event.defaultPrevented) return
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape' || document.querySelector('.ui-select-menu')) return
        picker.open = false
        picker.querySelector('summary')?.focus()
        event.preventDefault()
      } else if (event.target instanceof Element && !picker.contains(event.target) && !event.target.closest('[role="listbox"], [role="option"], [role="dialog"]')) {
        picker.open = false
      }
    }
    document.addEventListener('pointerdown', closePicker)
    document.addEventListener('keydown', closePicker)
    return () => {
      document.removeEventListener('pointerdown', closePicker)
      document.removeEventListener('keydown', closePicker)
    }
  }, [])
  const [overrideEventsOpen, setOverrideEventsOpen] = useState(false)
  const [closeoutTarget, setCloseoutTarget] = useState<ReviewAssistantTarget | null>(null)
  const [reconcileReviewId, setReconcileReviewId] = useState<string | null>(null)
  const [reconciliationPreview, setReconciliationPreview] = useState<ReconciliationSummaryPreview | null>(null)
  const [trendLiveStageId, setTrendLiveStageId] = useState<string | undefined>(allStages ? undefined : selectedReviewStageId)
  useEffect(() => setTrendLiveStageId(allStages ? undefined : selectedReviewStageId), [allStages, selectedReviewStageId])
  const [visualIssues, setVisualIssues] = useState<WeeklyVisualIssue[]>([])
  const pendingIssueFocusRef = useRef<WeeklyVisualIssue | null>(null)
  const navigationIntent = useNavigationIntent()

  const handleReturnRestoreStart = useCallback((anchorId: string) => {
    setReturnRestoreActive(true)
    if (anchorId.startsWith('weekly-risk:')) {
      if (riskRef.current) riskRef.current.open = true
      setOverrideEventsOpen(true)
    } else if (anchorId.startsWith('weekly-commitment:')) {
      if (commitmentRef.current) commitmentRef.current.open = true
    } else if (anchorId.startsWith('weekly-result:')) {
      if (resultNoticeRef.current) resultNoticeRef.current.open = true
    } else if (evidenceRef.current) evidenceRef.current.open = true
  }, [])
  const handleReturnRestoreFinish = useCallback(() => {
    setReturnRestoreActive(false)
  }, [])
  const handleMissingReturnAnchor = useCallback((anchorId: string) => {
    if (anchorId.startsWith('weekly-result:')) {
      const source = resultNoticeRef.current?.querySelector('summary') ?? document.querySelector<HTMLButtonElement>('.wr-document-links button')
      if (source) {
        source.focus()
        return
      }
    }
    const target = mainContentRef.current
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start' })
    if (!anchorId.startsWith('weekly-result:')) toast('原交易已不在当前复盘证据中')
  }, [])

  useTradeReturnAnchor({
    onRestoreStart: handleReturnRestoreStart,
    onRestoreFinish: handleReturnRestoreFinish,
    onMissing: handleMissingReturnAnchor,
  })

  useEffect(() => {
    if (!routeResolution.needsReplace || returnRestoreActive) return
    navigate(
      { pathname: location.pathname, search: routeResolution.canonicalSearch },
      { replace: true, state: location.state },
    )
  }, [
    location.pathname,
    location.state,
    navigate,
    returnRestoreActive,
    routeResolution.canonicalSearch,
    routeResolution.needsReplace,
  ])

  const selectedHistoryItem = selectedReviewId
    ? historyItems.find((item) => item.routeId === selectedReviewId)
    : historyItems.find((item) => item.week === selectedWeek && item.liveStageId === selectedReviewStageId)
  const storedReview = selectedReviewId
    ? assignedReviews.find((item) => item.id === selectedReviewId)
    : selectedHistoryItem?.review
  const reviewLiveStageId = storedReview?.liveStageId ?? selectedHistoryItem?.liveStageId ?? selectedReviewStageId
  const reviewStageName = liveStages.find((stage) => stage.id === reviewLiveStageId)?.name ?? '未知阶段'
  const review = useMemo(
    () => storedReview ?? createWeeklyReview(selectedWeek, reviewLiveStageId),
    [storedReview, selectedWeek, reviewLiveStageId],
  )
  useLayoutEffect(() => {
    if (mainContentRef.current) mainContentRef.current.scrollTop = 0
  }, [reviewLiveStageId, selectedWeek, tab])

  const reviewTrades = useMemo(
    () => trades.filter((trade) =>
      trade.tradeKind === 'live' && trade.liveStageId === reviewLiveStageId,
    ),
    [trades, reviewLiveStageId],
  )
  const weekTradeSelection = useMemo(
    () => buildWeeklyReviewTradeSelection(
      reviewTrades,
      selectedWeek,
      tradingDayStartHour,
      businessDateAnchor.currentTradingDayKey,
      legacyCashCurrencyAssumption,
    ),
    [reviewTrades, selectedWeek, tradingDayStartHour, businessDateAnchor.currentTradingDayKey, legacyCashCurrencyAssumption],
  )
  const weekTrades = weekTradeSelection.trades
  const weekMissedTrades = useMemo(
    () => missedTradesInWeek(
      reviewTrades,
      selectedWeek,
      tradingDayStartHour,
      null,
      businessDateAnchor.currentTradingDayKey,
    ),
    [reviewTrades, selectedWeek, tradingDayStartHour, businessDateAnchor.currentTradingDayKey],
  )
  const liveMetrics = useMemo(
    () => buildWeeklyReviewMetrics(
      weekTrades,
      weekMissedTrades,
      weekTradeSelection.pnlIds,
      weekTradeSelection,
    ),
    [weekTrades, weekMissedTrades, weekTradeSelection],
  )
  const reviewDataSource = review.status === 'completed'
    ? resolveWeeklyReviewDataSource(review)
    : 'live-recomputed'
  const missingSnapshotLabels = review.status === 'completed'
    ? missingWeeklyReviewSnapshotCategories(review).map((category) => SNAPSHOT_CATEGORY_LABELS[category])
    : []
  const usesCompleteSnapshot = reviewDataSource === 'complete-snapshot'
  const riskEvidenceAvailability = review.status === 'completed'
    ? review.riskSnapshot ? (usesCompleteSnapshot ? 'legacy' : 'incomplete-snapshot') : 'legacy'
    : 'draft'
  const metrics = usesCompleteSnapshot
    ? review.metricsSnapshot!
    : liveMetrics
  const evidenceTrades = usesCompleteSnapshot
    ? review.evidenceSnapshot!.trades
    : weekTrades
  const evidenceMissedTrades = usesCompleteSnapshot
    ? review.evidenceSnapshot!.missedTrades
    : weekMissedTrades
  const evidenceCount = evidenceTrades.length + evidenceMissedTrades.length
  const markedEvidenceIds = weeklyReviewMarkedTradeIds(review)
  const compactEvidence = evidenceCount > 6 && !showAllEvidence
  const displayedEvidenceTrades = compactEvidence ? evidenceTrades.filter((trade) => markedEvidenceIds.has(trade.id)) : evidenceTrades
  const displayedMissedTrades = compactEvidence ? evidenceMissedTrades.filter((trade) => markedEvidenceIds.has(trade.id)) : evidenceMissedTrades
  const resultIssueCount = metrics.conflictCount + metrics.pendingResultCount
  const evidenceCashCurrencyAssumption = usesCompleteSnapshot
    ? review.evidenceSnapshot?.legacyCashCurrencyAssumption ?? null
    : legacyCashCurrencyAssumption
  const customMistakeEvidence = Object.entries(metrics.mistakeTagCounts)
    .filter(([tag]) => !WEEKLY_MISTAKE_DIMENSIONS.includes(tag as typeof WEEKLY_MISTAKE_DIMENSIONS[number]))
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], 'zh-CN'))
  const requestedCloseout = location.state?.assistantCloseout as ReviewAssistantTarget | undefined
  useEffect(() => {
    if (!requestedCloseout || routeResolution.needsReplace) return
    if (requestedCloseout.librarySession === librarySession && requestedCloseout.weekStart === selectedWeek &&
      requestedCloseout.stageId === reviewLiveStageId && tab !== 'year') setCloseoutTarget(requestedCloseout)
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null })
  }, [requestedCloseout, routeResolution.needsReplace, librarySession, selectedWeek, reviewLiveStageId, tab, navigate, location.pathname, location.search])
  const closeoutHere = closeoutTarget?.librarySession === librarySession && closeoutTarget.weekStart === selectedWeek &&
    closeoutTarget.stageId === reviewLiveStageId && tab !== 'year'

  const locked = review.status === 'completed'
  const previousReview = assignedReviews
    .filter((item) =>
      item.liveStageId === reviewLiveStageId &&
      item.weekStart < selectedWeek &&
      item.commitmentText.trim(),
    )
    .sort((left, right) => right.weekStart.localeCompare(left.weekStart))[0]
  const previousCommitment: WeeklyPreviousCommitment | undefined = review.previousCommitment ?? (previousReview && {
    weekStart: previousReview.weekStart,
    text: previousReview.commitmentText,
    criteria: previousReview.commitmentCriteria,
    evidence: [],
  })
  const previousMatches = previousCommitment?.weekStart === previousReview?.weekStart &&
    previousCommitment?.text === previousReview?.commitmentText && previousCommitment?.criteria === previousReview?.commitmentCriteria
  const weekendCheck = useMemo(() => previousMatches ? evaluateWeekendReviewCommitment(
    previousReview, selectedWeek, trades, tradingDayStartHour, businessDateAnchor.currentTradingDayKey,
  ) : undefined, [previousMatches, previousReview, selectedWeek, trades, tradingDayStartHour, businessDateAnchor.currentTradingDayKey])
  const weekendCheckLabel = COMMITMENT_RESULTS.find(option => option.value === weekendCheck?.result)?.label
  const commitmentResultLabel = COMMITMENT_RESULTS.find((option) => option.value === review.previousCommitmentResult)?.label
  const commitmentEvidenceIds = new Set(previousCommitment?.evidence.map((item) => item.id))
  const hasPreviousCommitment = Boolean(previousCommitment)
  const commitmentCandidates = useMemo(() => hasPreviousCommitment ? buildWeeklyCommitmentEvidence(
    trades,
    new Set([...evidenceTrades, ...evidenceMissedTrades].map((trade) => trade.id)),
    reviewLiveStageId,
  ) : [], [evidenceMissedTrades, evidenceTrades, hasPreviousCommitment, reviewLiveStageId, trades])
  const commitmentOptions = commitmentCandidates.filter((item) => !commitmentEvidenceIds.has(item.id))
  const weekendMissingIds = new Set(weekendCheck?.missing.map(trade => trade.id))
  const weekendEvidence = commitmentOptions.filter(item => weekendMissingIds.has(item.id))

  const selectedHistoryIndex = historyItems.findIndex((item) => selectedReviewId
    ? item.routeId === selectedReviewId
    : item.week === selectedWeek && item.liveStageId === reviewLiveStageId)
  const olderHistoryItem = selectedHistoryIndex >= 0 ? historyItems[selectedHistoryIndex + 1] : undefined
  const newerHistoryItem = selectedHistoryIndex > 0 ? historyItems[selectedHistoryIndex - 1] : undefined
  const completion = useMemo(() => evaluateWeeklyReviewCompletion(review), [review])
  const weeklyFieldIssues = useMemo(() => getWeeklyVisualIssues(completion), [completion])
  const sectionHasIssue = (sectionId: string) => visualIssues.some((issue) => issue.sectionId === sectionId)

  useEffect(() => {
    setVisualIssues([])
  }, [selectedReviewId, selectedWeek])

  useEffect(() => {
    const pendingIssue = pendingIssueFocusRef.current
    if (!pendingIssue) return
    pendingIssueFocusRef.current = null
    focusWeeklyIssue(pendingIssue)
  }, [visualIssues])

  useEffect(() => {
    setVisualIssues((previous) => {
      if (previous.length === 0) return previous
      const next = [
        ...previous.filter((issue) => issue.key === unsavedContentIssue.key),
        ...weeklyFieldIssues,
      ]
      return next.length === previous.length && next.every((issue, index) => issue.key === previous[index]?.key)
        ? previous
        : next
    })
  }, [weeklyFieldIssues])

  const commitPatch = useCallback((patch: ReviewPatch) => {
    const existing = useStore.getState().weeklyReviews.find((item) =>
      item.weekStart === selectedWeek && item.liveStageId === reviewLiveStageId,
    )
    if (existing) updateReview(existing.id, patch)
    else upsertReview({ ...createWeeklyReview(selectedWeek, reviewLiveStageId), ...patch, updatedAt: new Date().toISOString() })
  }, [reviewLiveStageId, selectedWeek, updateReview, upsertReview])

  const draftId = noteDraftKey('weeklyReview', review.id)
  const { load, html: editorHtml, write, flush: flushDraft, retry } = useDraftNoteEditor(draftId, review.contentHtml, librarySession, reportWeeklyDraftFailure)
  const prepareReconciliationSummary = async (summary: WeeklyReconciliationSummary) => {
    const state = useStore.getState()
    if (state.librarySession !== librarySession || state.trades !== trades) {
      throw new Error('交易或复盘范围已变化，请重新核对账单。')
    }
    const current = state.weeklyReviews.find(item => !item.legacyPeriodQuarantine &&
      item.liveStageId === reviewLiveStageId && item.weekStart === selectedWeek)
    if (locked || current?.status === 'completed') throw new Error('请先重新打开已完成的周复盘。')
    setReconciliationPreview({
      target: { librarySession, stageId: reviewLiveStageId, weekStart: selectedWeek },
      reportTrades: state.trades, summary, previousSummary: current?.reconciliationSummary, action: weekendReviewAction(current),
    })
    setReconcileReviewId(null)
  }
  const onEditorChange = useCallback((html: string) => {
    if (!write(html)) return
    const existing = useStore.getState().weeklyReviews.find((item) =>
      item.weekStart === selectedWeek && item.liveStageId === reviewLiveStageId,
    )
    if (!existing) upsertReview(createWeeklyReview(selectedWeek, reviewLiveStageId))
  }, [reviewLiveStageId, selectedWeek, upsertReview, write])

  const replaceRouteState = useCallback((
    nextWeek: string,
    nextTab: WeeklyReviewTab,
    nextReviewId?: string,
  ) => {
    const search = buildWeeklyReviewSearch(
      location.search,
      { selectedWeek: nextWeek, ...(nextReviewId ? { selectedReviewId: nextReviewId } : {}), tab: nextTab },
      currentWeek,
    )
    navigate(
      { pathname: location.pathname, search },
      { replace: true, state: location.state },
    )
  }, [currentWeek, location.pathname, location.search, location.state, navigate])

  const detailFrom = useCallback((anchorTradeId: string): TradeDetailFrom => ({
    pathname: location.pathname,
    search: routeResolution.canonicalSearch,
    restoreSearch: buildWeeklyReviewReturnSearch(
      location.search,
      { selectedWeek, ...(selectedReviewId ? { selectedReviewId } : {}), tab },
    ),
    anchorTradeId,
  }), [location.pathname, location.search, routeResolution.canonicalSearch, selectedReviewId, selectedWeek, tab])

  const closeHistoryPicker = () => {
    const picker = historyPickerRef.current
    if (!picker?.open) return
    picker.open = false
    picker.querySelector('summary')?.focus({ preventScroll: true })
  }

  const navigateHistoryRows = (event: ReactKeyboardEvent<HTMLDetailsElement>) => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const picker = event.currentTarget
    const trigger = picker.querySelector('summary')
    const rows = Array.from(picker.querySelectorAll<HTMLButtonElement>('[data-review-week]'))
    const current = rows.indexOf(event.target as HTMLButtonElement)
    if (!rows.length || (event.target !== trigger && current < 0)) return
    event.preventDefault()
    picker.open = true
    let next = current < 0 ? Math.max(0, selectedHistoryIndex) : current
    if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = rows.length - 1
    else if (current >= 0) next = (current + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
    rows[next].focus()
    setHistoryCursor(historyItems[next].key)
  }

  const changeReview = async (item: typeof historyItems[number]) => {
    const isCurrent = navigationIntent.begin()
    if (
      item.week === selectedWeek &&
      item.liveStageId === reviewLiveStageId
    ) { closeHistoryPicker(); return }
    const draftSaved = await flushDraft()
    if (useStore.getState().librarySession !== librarySession || !isCurrent()) return
    if (!draftSaved) {
      toast('正文尚未保存，请重试', { tone: 'error' })
      return
    }
    const nextReviewId = item.week === currentWeek && item.liveStageId === currentLiveStageId
      ? undefined
      : allStages ? item.routeId : item.review?.id
    closeHistoryPicker()
    if (evidenceRef.current) evidenceRef.current.open = false
    if (riskRef.current) riskRef.current.open = false
    if (commitmentRef.current) commitmentRef.current.open = false
    setShowAllEvidence(false)
    replaceRouteState(item.week, tab, nextReviewId)
  }

  const changeTab = (nextTab: WeeklyReviewTab) => {
    navigationIntent.invalidate()
    if (nextTab === tab) return
    closeHistoryPicker()
    replaceRouteState(selectedWeek, nextTab, selectedReviewId)
  }

  const completeReview = async () => {
    const isCurrent = navigationIntent.capture()
    const result = await submitWeeklyReview(review, librarySession)
    if (useStore.getState().librarySession !== librarySession || result.status === 'superseded') return
    if (result.status === 'blocked' && !result.completion.draftSaved) reportWeeklyDraftFailure()
    if (!isCurrent()) return
    if (result.status === 'blocked') {
      const issues = getWeeklyVisualIssues(result.completion)
      pendingIssueFocusRef.current = issues[0] ?? null
      setVisualIssues(issues)
      return
    }
    setVisualIssues([])
    toast('本周复盘已完成，指标已冻结', { tone: 'success' })
  }

  const reopenReview = () => {
    reopenWeeklyReview(review.id)
    toast('已重新打开，本周指标恢复实时更新', { tone: 'success' })
  }

  const period = useMemo(() => weeklyReviewYear(selectedWeek), [selectedWeek])
  const yearReviews = assignedReviews
    .filter((item) => period.weeks.has(item.weekStart))
    .sort((left, right) => left.weekStart.localeCompare(right.weekStart))
  const scopedYearReviews = trendLiveStageId === undefined
    ? yearReviews
    : yearReviews.filter((item) => item.liveStageId === trendLiveStageId)
  const trendData = buildWeeklyReviewTrend(yearReviews, trendLiveStageId)
  if (!storedReview && selectedReviewStage?.status === 'archived' && !selectedHistoryItem) {
    return <><header className="wr-toolbar">{header}</header><section className="wr-main"><p>该阶段暂无可复盘的完整周。</p><Link to="/weekly-review">返回当前阶段</Link></section></>
  }

  return (
    <>
      <header className="wr-toolbar">
        {!windowToolbar && <span className="wr-toolbar-label">周期复盘</span>}
        {tab === 'year' ? (
          <Button id="weekly-review-tab-review" variant="ghost" size="sm" className="wr-toolbar-back" onClick={() => changeTab('review')}>
            <ChevronLeft size={ICON_MD} aria-hidden />
            本周复盘
          </Button>
        ) : null}
        <details className="wr-record-picker" hidden={tab === 'year'} ref={historyPickerRef} onKeyDown={navigateHistoryRows}>
          <summary aria-label={`选择复盘记录：${selectedWeek.slice(0, 4)}年 · ${formatWeeklyReviewRange(selectedWeek)}，${reviewStageName}`}>
            <span>{selectedWeek.slice(0, 4)}年 · {formatWeeklyReviewRange(selectedWeek)}</span>
            <small>{reviewStageName}</small>
            <DisclosureIcon kind="menu" size={ICON_MD} />
          </summary>
          <PopoverSurface kind="menu" className="wr-record-popup">
            {header}
            <nav
              className="wr-history"
              aria-label="周复盘历史"
              onBlur={() => setHistoryCursor(null)}
              onPointerMove={() => setHistoryCursor(null)}
            >
                <div className="wr-history-title">
                  <span>复盘记录</span>
                  {!allStages && <small className="wr-history-stage">{reviewStageName}</small>}
                </div>
                {historyItems.map((item) => {
                  const stageName = liveStages.find((stage) => stage.id === item.liveStageId)?.name ?? '未知阶段'
                  const isCurrentThisWeek = item.week === currentWeek && item.liveStageId === currentLiveStageId
                  const stateLabel = item.review?.status === 'completed'
                    ? '已完成'
                    : item.review
                      ? '草稿'
                      : isCurrentThisWeek
                        ? '待填写'
                        : '待补做'
                  const isActive = selectedReviewId
                    ? item.routeId === selectedReviewId
                    : item.week === selectedWeek && item.liveStageId === reviewLiveStageId
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={(isActive ? 'is-active' : '') + (allStages ? '' : ' is-single-stage')}
                      data-arrow-current={item.key === historyCursor || undefined}
                      data-review-week={item.week}
                      data-review-id={item.review?.id ?? ''}
                      aria-current={isActive ? 'page' : undefined}
                      data-review-stage-id={item.liveStageId}
                      data-review-week-state={item.review?.status ?? 'pending'}
                      aria-label={`${weekLabel(item.week, currentWeek, item.liveStageId === currentLiveStageId)} ${stageName} ${stateLabel}`}
                      onClick={() => void changeReview(item)}
                    >
                      <span className="wr-history-week">{weekLabel(item.week, currentWeek, item.liveStageId === currentLiveStageId)}</span>
                      {allStages && <small className="wr-history-stage">{stageName}</small>}
                      <span className="wr-history-state">{stateLabel}</span>
                    </button>
                  )
                })}
            </nav>
          </PopoverSurface>
        </details>
        {tab === 'review' && (olderHistoryItem || newerHistoryItem) && (
          <div className="wr-week-navigation" role="group" aria-label="切换复盘记录">
            <IconButton label="上一条复盘" disabled={!olderHistoryItem} onClick={() => olderHistoryItem && void changeReview(olderHistoryItem)}><ChevronLeft size={ICON_SM} aria-hidden /></IconButton>
            <IconButton label="下一条复盘" disabled={!newerHistoryItem} onClick={() => newerHistoryItem && void changeReview(newerHistoryItem)}><ChevronRight size={ICON_SM} aria-hidden /></IconButton>
          </div>
        )}

        <div className="wr-document-actions">
          <SaveStatusIndicator />
          {tab === 'review' ? (
            <nav className="wr-view-switch" aria-label="周期复盘视图">
              <Button id="weekly-review-tab-year" variant="ghost" size="sm" onClick={() => changeTab('year')}>年度趋势</Button>
            </nav>
          ) : null}
          {tab === 'review' ? <>
            <span className="wr-document-status" aria-label={locked ? '周复盘已完成' : `周复盘必填项已完成 ${completion.completedCount} / ${WEEKLY_REQUIRED_COUNT}`}>
              {locked ? <><Check size={ICON_MD} aria-hidden />已完成</> : completion.completedCount ? `已填 ${completion.completedCount}/${WEEKLY_REQUIRED_COUNT}` : '待填写'}
            </span>
            {locked
              ? <Button variant="ghost" onClick={reopenReview}><RotateCcw size={ICON_MD} aria-hidden />重新打开</Button>
              : <Button variant={completion.message === null ? 'primary' : 'bordered'} onClick={() => void completeReview()}>完成本周复盘</Button>}
          </> : null}
        </div>
      </header>
      <div className="wr-shell">
        <section ref={mainContentRef} className="wr-main" aria-label="周复盘内容" data-review-stage-id={reviewLiveStageId} tabIndex={-1}>
          {tab === 'year' ? (
            <div id="weekly-review-panel-year" role="region" aria-label="年度趋势">
              <div className="wr-year">
                <header className="wr-page-head wr-year-head">
                  <h1>年度趋势</h1>
                  <div className="wr-trend-scope">
                    <span>阶段范围</span>
                    <Select
                      className="wr-trend-select"
                      ariaLabel="年度趋势阶段范围"
                      value={trendLiveStageId ?? ''}
                      onValueChange={(value) => setTrendLiveStageId(value || undefined)}
                      options={[
                        { value: '', label: '全部阶段' },
                        ...liveStages.map((stage) => ({ value: stage.id, label: stage.name })),
                      ]}
                    />
                  </div>
                </header>
                <YearTrend period={period} reviews={scopedYearReviews} data={trendData} onReturnToReview={() => changeTab('review')} />
              </div>
            </div>
          ) : (
            <div id="weekly-review-panel-review" role="region" aria-label="本周复盘" className="wr-content">
              {visualIssues.length > 0 ? (
                <InlineStatus
                  tone="error"
                  title="还需完成以下内容"
                  className="wr-issue-summary"
                  detail={(
                    <ul>
                      {visualIssues.map((issue) => (
                        <li key={issue.key}>
                          <button type="button" onClick={() => focusWeeklyIssue(issue)}>{issue.message}</button>
                        </li>
                      ))}
                    </ul>
                  )}
                />
              ) : null}

              {review.status === 'completed' && !usesCompleteSnapshot ? (
                <InlineStatus
                  tone="warning"
                  title="部分历史指标不可用"
                  className="wr-snapshot-cta"
                  detail={`缺少完成时快照：${missingSnapshotLabels.join('、')}。重新打开后可按当前数据完成并冻结。`}
                  action={(
                    <Button
                      type="button"
                      variant="bordered" size="sm"
                      data-weekly-snapshot-cta
                      onClick={reopenReview}
                    >
                      重新打开
                    </Button>
                  )}
                />
              ) : null}

              <section className="wr-metrics" data-weekly-section="facts" aria-labelledby="weekly-facts-title">
                <header className="wr-page-head wr-overview-head">
                  <h1 id="weekly-facts-title">本周交易</h1>
                  <div className="wr-document-actions">
                    <Button ref={reconcileButtonRef} variant="bordered" size="sm" onClick={() => setReconcileReviewId(review.id)}>
                      <FileSpreadsheet size={ICON_SM} aria-hidden />核对券商账单
                    </Button>
                    {!locked && <Button ref={weeklyCloseoutButton} variant="bordered" size="sm" onClick={() =>
                      setCloseoutTarget({librarySession, stageId: reviewLiveStageId, weekStart: selectedWeek})}>
                      对账并收尾
                    </Button>}
                  </div>
                </header>
                {metrics.tradeCount > 0 ? (
                  <div className="wr-metric-grid">
                    <Metric primary label="净盈亏" value={metrics.pnlCount ? fmtMoney(metrics.totalPnl, 'USD', privacyMode) : '—'} tone={privacyMode ? undefined : metrics.totalPnl > 0 ? 'positive' : metrics.totalPnl < 0 ? 'negative' : undefined} partial={metrics.pnlCount < metrics.tradeCount ? `${metrics.pnlCount}/${metrics.tradeCount} 笔含盈亏` : undefined} />
                    <Metric label="平均 R" value={fmtR(metrics.averageR)} tone={(metrics.averageR ?? 0) > 0 ? 'positive' : (metrics.averageR ?? 0) < 0 ? 'negative' : undefined} partial={metrics.rCount < metrics.tradeCount ? `${metrics.rCount}/${metrics.tradeCount} 笔含 R` : undefined} />
                    <Metric label="平仓交易" value={`${metrics.tradeCount}`} hint={`已复盘 ${metrics.reviewedCount} 笔`} />
                    <Metric label="胜率" value={metrics.winRate === null ? '—' : `${metrics.winRate.toFixed(0)}%`} hint={`${metrics.winCount} 赢 · ${metrics.lossCount} 亏 · ${metrics.breakevenCount} 平`} />
                  </div>
                ) : <p className="wr-facts-empty">{evidenceTrades.length ? '本周暂无计入统计的平仓交易' : '本周暂无平仓交易'}</p>}
                {review.reconciliationSummary && (
                  <section className="wr-reconciliation-summary" aria-labelledby="weekly-reconciliation-title">
                    <h2 id="weekly-reconciliation-title" className="wr-subheading">对账摘要</h2>
                    <dl className="wr-reconciliation-counts">
                      {reconciliationCounts(review.reconciliationSummary).map(([label, count]) => (
                        <div key={label}><dt>{label}</dt><dd>{count}</dd></div>
                      ))}
                    </dl>
                  </section>
                )}
                {resultIssueCount > 0 && (
                  <PerformanceDataNotice
                    key={review.id}
                    ref={resultNoticeRef}
                    label={`${usesCompleteSnapshot ? '完成时 ' : ''}${resultIssueCount} 笔结果未计入`}
                    attention
                  >
                    {metrics.conflictCount > 0 && (
                      <WeeklyResultIssue
                        kind="conflict"
                        label={`${metrics.conflictCount} 笔结果冲突`}
                        tradeId={weekTradeSelection.conflictResultIds[0]}
                        trades={weekTrades}
                        detailFrom={detailFrom}
                      />
                    )}
                    {metrics.pendingResultCount > 0 && (
                      <WeeklyResultIssue
                        kind="pending"
                        label={`${metrics.pendingResultCount} 笔待补结果`}
                        tradeId={weekTradeSelection.missingResultIds[0]}
                        trades={weekTrades}
                        detailFrom={detailFrom}
                      />
                    )}
                  </PerformanceDataNotice>
                )}
                <div className="wr-facts-footer">
                  {((locked && usesCompleteSnapshot) || metrics.missedCount > 0) && (
                    <div className="wr-facts-meta">
                      {locked && usesCompleteSnapshot && (
                        <p className="wr-facts-date">完成周复盘时的数据{review.completedAt && ` · ${new Date(review.completedAt).toLocaleDateString('zh-CN')}`}</p>
                      )}
                      {metrics.missedCount > 0 && (
                        <details className="wr-missed-summary">
                          <DisclosureSummary>错过机会 {metrics.missedCount}</DisclosureSummary>
                          <small>单独复盘，不计入平仓、胜率、盈亏与平均 R</small>
                          <p>{Object.entries(metrics.missedReasonCounts)
                            .sort((left, right) => right[1] - left[1])
                            .map(([reason, count]) => (
                              <span key={reason}>{MISS_REASON_META[reason as MissReason]?.label ?? '其他'} ×{count}</span>
                            ))}</p>
                        </details>
                      )}
                    </div>
                  )}
                  <div className="wr-document-links">
                    {evidenceCount > 0 && (
                      <Button ref={evidenceButtonRef} size="sm" aria-controls="weekly-trade-evidence" onClick={() => openEvidence('evidence')}>
                        查看 {evidenceCount} 笔交易<ChevronRight size={ICON_SM} aria-hidden />
                      </Button>
                    )}
                    <Button ref={riskButtonRef} size="sm" aria-controls="weekly-risk-evidence" onClick={() => openEvidence('risk')}>
                      风控明细{usesCompleteSnapshot && review.riskSnapshot ? ` · ${getWeeklyRiskStatus(review.riskSnapshot.weeklyOutcome).label}` : ''}<ChevronRight size={ICON_SM} aria-hidden />
                    </Button>
                  </div>
                </div>
              </section>

              <div className="wr-workspace">
                <div className="wr-writing">
                  <section data-weekly-section="judgment" aria-labelledby="weekly-judgment-title">
                    <header className="wr-judgment-head">
                      <h2 id="weekly-judgment-title">本周判断</h2>
                      {window.journalBridge?.isElectron && (
                        <Button variant="ghost" size="sm" onClick={() => {
                          dispatchEvent(new CustomEvent('atlas:ai-open', {
                            detail: { prompt: WEEKLY_EVIDENCE_QUESTION, target: { librarySession, stageId: reviewLiveStageId, weekStart: selectedWeek } },
                          }))
                        }}>
                          核对复盘证据
                        </Button>
                      )}
                    </header>
                    <div className="wr-editor-wrap" data-completed={locked || undefined}
                      data-weekly-field="review-content" data-invalid={sectionHasIssue('judgment')}>
                      {!load ? <InlineStatus tone="progress" title="正在载入周复盘" compact /> : <>
                        {load.status === 'error' && <NoteLoadRecovery
                          missingImages={load.reason === 'incomplete'}
                          onRetry={retry}
                        />}
                        <Editor
                          key={review.id}
                          content={editorHtml}
                          onChange={onEditorChange}
                          noteDraftId={storedReview ? draftId : undefined}
                          readOnly={load.status !== 'ready'}
                          ariaLabel="周复盘正文"
                          placeholder="写下本周判断，或粘贴截图…"
                        />
                      </>}
                    </div>
                  </section>

                  <section className="wr-commitment" data-weekly-section="commitment" data-invalid={sectionHasIssue('commitment')} aria-labelledby="weekly-action-title">
                    <h2 id="weekly-action-title" className="wr-subheading">下周行动</h2>
                    <div className="wr-action-fields">
                      <label>
                        要做的一件事
                        <textarea
                          rows={1}
                          data-weekly-field="commitment-text"
                          aria-invalid={visualIssues.some((issue) => issue.fieldId === 'commitment-text')}
                          value={review.commitmentText}
                          onChange={(event) => commitPatch({ commitmentText: event.target.value })}
                          placeholder="写下具体行动"
                        />
                      </label>
                      <label>
                        验收标准
                        <textarea
                          rows={1}
                          data-weekly-field="commitment-criteria"
                          aria-invalid={visualIssues.some((issue) => issue.fieldId === 'commitment-criteria')}
                          value={review.commitmentCriteria}
                          onChange={(event) => commitPatch({ commitmentCriteria: event.target.value })}
                          placeholder="怎样判断做到了？"
                        />
                      </label>
                    </div>
                  </section>
                </div>

                <aside className="wr-context" aria-label="自评与上次行动">
                  <section className="wr-scores" data-weekly-section="scores" data-invalid={sectionHasIssue('scores')} aria-labelledby="weekly-score-title">
                    <h2 id="weekly-score-title" className="wr-subheading">本周自评</h2>
                    <div className="wr-score-grid">
                      {SCORE_FIELDS.map(({ key, fieldId, label }) => (
                        <div className="wr-score-row" key={key} data-weekly-field={fieldId} data-invalid={visualIssues.some((issue) => issue.fieldId === fieldId)}>
                          <span>{label}</span>
                          <Select
                            ariaLabel={label}
                            value={review[key] === null ? '' : String(review[key])}
                            placeholder="选择评分"
                            onValueChange={(value) => commitPatch({ [key]: Number(value) })}
                            options={SCORE_LEVELS.map((level) => ({ value: String(level.value), label: `${level.value} · ${level.label}` }))}
                          />
                        </div>
                      ))}
                    </div>
                  </section>

                  {previousCommitment && (
                    <details key={review.id} className="wr-disclosure wr-previous" ref={commitmentRef}>
                      <summary>
                        <span>上次行动</span>
                        <small>{commitmentResultLabel ?? '待验收'}</small>
                        <DisclosureIcon size={ICON_SM} />
                      </summary>
                      <section className="wr-previous-content" data-weekly-section="previous-commitment">
                        <div>
                          <small className="wr-previous-criteria">{formatWeeklyReviewRange(previousCommitment.weekStart)}</small>
                          <p className="wr-previous-action">{previousCommitment.text}</p>
                          {previousCommitment.criteria && <p className="wr-previous-criteria"><span className="wr-previous-criteria-label">验收标准</span>{previousCommitment.criteria}</p>}
                        </div>
                        {weekendCheck && !locked && !review.previousCommitmentResult && (
                          <div className="wr-weekend-check">
                            <InlineStatus tone="info" title={weekendCheckLabel ? '建议 · ' + weekendCheckLabel : '本周进行中'}
                              detail={`已检查 ${weekendCheck.checked} 笔平仓交易，${weekendCheck.missing.length} 笔缺少复盘正文。`} />
                            {weekendEvidence.length > 0 && (
                              <details className="wr-disclosure">
                                <summary>
                                  <span>查看缺少正文的交易</span>
                                  <DisclosureIcon size={ICON_SM} />
                                </summary>
                                <ul className="wr-commitment-evidence">
                                  {weekendCheck.missing.map(trade => {
                                    const from = detailFrom(`weekly-commitment:${trade.id}`)
                                    return <li key={trade.id} data-trade-id={from.anchorTradeId}>
                                      <Link to={tradeDetailPath(trade)} state={tradeDetailNavState(from)}
                                        onClick={() => rememberTradeReturnAnchor(from)} data-trade-primary-action>
                                        {trade.symbol} · {trade.ref}
                                      </Link>
                                    </li>
                                  })}
                                </ul>
                              </details>
                            )}
                            {weekendCheck.result && (
                              <Button size="sm" variant="bordered" onClick={() => {
                                commitPatch({
                                  previousCommitmentResult: weekendCheck.result,
                                  previousCommitment: { ...previousCommitment, evidence: [...previousCommitment.evidence, ...weekendEvidence] },
                                })
                              }}>采用验收建议</Button>
                            )}
                          </div>
                        )}
                        <Select
                          ariaLabel="上次行动验收"
                          value={review.previousCommitmentResult ?? ''}
                          placeholder="选择验收结果"
                          options={COMMITMENT_RESULTS}
                          onValueChange={(value) => commitPatch({ previousCommitmentResult: value as WeeklyCommitmentResult, previousCommitment })}
                        />
                        {previousCommitment.evidence.length > 0 && (
                          <ul className="wr-commitment-evidence" aria-label="已关联证据">
                            {previousCommitment.evidence.map((item) => {
                              const record = trades.find((trade) => trade.id === item.id && !trade.deletedAt &&
                                trade.tradeKind === item.tradeKind && trade.liveStageId === reviewLiveStageId)
                              const from = detailFrom(`weekly-commitment:${item.id}`)
                              const label = `${item.tradeKind === 'case' ? '案例' : '交易'} · ${item.symbol} · ${item.ref}`
                              return (
                                <li key={item.id} data-trade-id={from.anchorTradeId}>
                                  {record ? (
                                    <Link
                                      to={tradeDetailPath(record)}
                                      state={tradeDetailNavState(from)}
                                      onClick={() => rememberTradeReturnAnchor(from)}
                                      data-trade-primary-action
                                    >{label}</Link>
                                  ) : <span>{label} · 记录不可用</span>}
                                  <IconButton label={`取消关联 ${item.ref}`} tooltip="取消关联" onClick={() => commitPatch({
                                    previousCommitment: { ...previousCommitment, evidence: previousCommitment.evidence.filter((entry) => entry.id !== item.id) },
                                  })}><X size={ICON_SM} /></IconButton>
                                </li>
                              )
                            })}
                          </ul>
                        )}
                        {commitmentOptions.length > 0 && (
                          <Select
                            value=""
                            ariaLabel="关联验收证据"
                            placeholder="关联本周交易或案例"
                            options={commitmentOptions.map((item) => ({
                              value: item.id,
                              label: `${item.tradeKind === 'case' ? '案例' : '交易'} · ${item.symbol} · ${item.ref}`,
                            }))}
                            onValueChange={(id) => {
                              const item = commitmentOptions.find((option) => option.id === id)
                              if (item) commitPatch({ previousCommitment: { ...previousCommitment, evidence: [...previousCommitment.evidence, item] } })
                            }}
                          />
                        )}
                      </section>
                    </details>
                  )}
                </aside>
              </div>

              <div className="wr-supplements">
                <details key={review.id} className="wr-disclosure wr-patterns">
                  <summary>
                    <span>模式归因</span>
                    {review.strengthTags.length + review.mistakeTags.length > 0 && <small>{review.strengthTags.length + review.mistakeTags.length} 项</small>}
                    <DisclosureIcon size={ICON_SM} />
                  </summary>
                  <section className="wr-section" data-weekly-section="patterns" data-invalid="false">
                    <TagGroup tone="strength" title="做得好的" options={STRENGTH_TAGS} selected={review.strengthTags} onChange={(strengthTags) => commitPatch({ strengthTags })} />
                    <TagGroup
                      tone="correction"
                      title="需要纠正的"
                      options={[...WEEKLY_MISTAKE_DIMENSIONS]}
                      selected={review.mistakeTags}
                      onChange={(mistakeTags) => commitPatch({
                        mistakeTags: mistakeTags.filter((tag) => WEEKLY_MISTAKE_DIMENSIONS.includes(tag as typeof WEEKLY_MISTAKE_DIMENSIONS[number])),
                      })}
                      counts={metrics.mistakeTagCounts}
                    />
                    {customMistakeEvidence.length ? (
                      <div className="wr-evidence-tags">
                        <div><label>本周交易标签</label><small>仅作证据提示，不计入年度统计</small></div>
                        <p>{customMistakeEvidence.map(([tag, count]) => <span key={tag}>{tag}<b>×{count}</b></span>)}</p>
                      </div>
                    ) : null}
                  </section>
                </details>
                {evidenceCount > 0 && <details id="weekly-trade-evidence" className="wr-disclosure wr-detail-evidence" ref={evidenceRef}>
                  <summary onClick={(event) => { event.preventDefault(); closeEvidence('evidence') }}>
                    <span>交易证据</span><small>{evidenceCount} 笔</small><DisclosureIcon size={ICON_SM} />
                  </summary>
                  <section className="wr-section" data-weekly-section="evidence" data-invalid="false">
                    {evidenceCount > 6 ? <Button type="button" className="wr-evidence-toggle" variant="ghost" size="sm" aria-expanded={showAllEvidence} onClick={() => setShowAllEvidence((value) => !value)}>{showAllEvidence ? '只看已标记证据' : `查看和标记全部 ${evidenceCount} 笔交易`}</Button> : null}
                    {compactEvidence && displayedEvidenceTrades.length + displayedMissedTrades.length === 0 ? <p className="wr-empty">尚未标记关键证据。</p> : null}
                    <div className="wr-evidence-groups">
                        {displayedEvidenceTrades.length ? (
                          <div className="wr-evidence-group">
                            {displayedMissedTrades.length ? <div className="wr-evidence-group-title">已执行并平仓</div> : null}
                            <div className="wr-trade-list">
                              {displayedEvidenceTrades.map((trade) => (
                                <TradeEvidence
                                  key={trade.id}
                                  trade={trade}
                                  review={review}
                                  onPatch={(patch) => { if (compactEvidence) setShowAllEvidence(true); commitPatch(patch) }}
                                  detailFrom={detailFrom(`weekly-trade:${trade.id}`)}
                                  legacyCashCurrencyAssumption={evidenceCashCurrencyAssumption}
                                />
                              ))}
                            </div>
                          </div>
                        ) : null}
                        {displayedMissedTrades.length ? (
                          <div className="wr-evidence-group">
                            <div className="wr-evidence-group-title">错过机会 <small>仅作执行证据，不计入绩效</small></div>
                            <div className="wr-trade-list">
                              {displayedMissedTrades.map((trade) => (
                                <TradeEvidence
                                  key={trade.id}
                                  trade={trade}
                                  review={review}
                                  onPatch={(patch) => { if (compactEvidence) setShowAllEvidence(true); commitPatch(patch) }}
                                  detailFrom={detailFrom(`weekly-trade:${trade.id}`)}
                                  legacyCashCurrencyAssumption={evidenceCashCurrencyAssumption}
                                />
                              ))}
                            </div>
                          </div>
                        ) : null}
                    </div>
                  </section>
                </details>}
                <details id="weekly-risk-evidence" className="wr-disclosure wr-detail-risk" ref={riskRef}>
                  <summary onClick={(event) => { event.preventDefault(); closeEvidence('risk') }}>
                    <span>风控明细</span><DisclosureIcon size={ICON_SM} />
                  </summary>
                  <WeeklyRiskEvidence
                    snapshot={usesCompleteSnapshot ? review.riskSnapshot : undefined}
                    availability={riskEvidenceAvailability}
                    detailSource={{
                      pathname: location.pathname,
                      search: routeResolution.canonicalSearch,
                      restoreSearch: buildWeeklyReviewReturnSearch(
                        location.search,
                        { selectedWeek, ...(selectedReviewId ? { selectedReviewId } : {}), tab },
                      ),
                    }}
                    overrideEventsOpen={overrideEventsOpen}
                    onOverrideEventsOpenChange={setOverrideEventsOpen}
                  />
                </details>
              </div>
            </div>
          )}
        </section>
      </div>
      {(closeoutHere || reconcileReviewId === review.id) && (
        <Suspense fallback={null}>
          <WeeklyReconciliationDialog scope={{
            stageId: reviewLiveStageId, weekStart: review.weekStart, weekEnd: review.weekEnd, startHour: tradingDayStartHour,
          }} librarySession={librarySession} readOnly={locked} opener={closeoutHere ? weeklyCloseoutButton.current : reconcileButtonRef.current}
            onClose={() => { setCloseoutTarget(null); setReconcileReviewId(null) }}
            closeout={closeoutHere ? {
              review: storedReview, currentTradingDayKey: businessDateAnchor.currentTradingDayKey,
              onSaved: () => { setCloseoutTarget(null); toast('已保存本周收尾结果') },
            } : undefined}
            onPrepareSummary={prepareReconciliationSummary} />
        </Suspense>
      )}
      {reconciliationPreview?.target.librarySession === librarySession && reconciliationPreview.target.weekStart === selectedWeek &&
        reconciliationPreview.target.stageId === reviewLiveStageId && (
          <Suspense fallback={null}>
            <WeekendReconciliationSummaryDialog preview={reconciliationPreview} opener={reconcileButtonRef.current}
              onClose={() => setReconciliationPreview(null)} onSaved={() => {
                setReconciliationPreview(null)
                toast('已保存对账摘要')
              }} />
          </Suspense>
        )}
    </>
  )
}

function Metric({ label, value, hint, partial, tone, primary }: {
  label: string; value: string; hint?: string; partial?: string; tone?: 'positive' | 'negative'; primary?: boolean
}) {
  const numberRef = useValueMotion<HTMLElement>(value)
  const body = <div className="wr-metric" data-primary={primary || undefined}><span>{label}{partial && <> · {partial}</>}</span><strong ref={numberRef} className={tone ? `is-${tone}` : ''}>{value}</strong></div>
  return hint ? <Tooltip content={hint} label={`${label} ${value}，${hint}`} focusable>{body}</Tooltip> : body
}

function TagGroup({ tone, title, options, selected, onChange, counts }: { tone: 'strength' | 'correction'; title: string; options: string[]; selected: string[]; onChange: (values: string[]) => void; counts?: Record<string, number> }) {
  return (
    <div className={`wr-tag-group is-${tone}`}><label>{title}</label><div>{options.map((option) => <button key={option} type="button" aria-pressed={selected.includes(option)} onClick={() => onChange(toggleValue(selected, option))}>{option}{counts?.[option] ? ` · ${counts[option]}` : ''}</button>)}</div></div>
  )
}

function YearTrend({ period, reviews, data, onReturnToReview }: { period: ReturnType<typeof weeklyReviewYear>; reviews: WeeklyReview[]; data: ReturnType<typeof buildWeeklyReviewTrend>; onReturnToReview: () => void }) {
  const completed = reviews.filter((review) => review.status === 'completed')
  const averages = completed.map(weeklyReviewScoreAverage).filter((score): score is number => score !== null)
  const average = averages.length ? averages.reduce((sum, score) => sum + score, 0) / averages.length : null
  const mistakes = Object.entries(summarizeWeeklyMistakeDimensions(reviews))
  const weekCount = period.weeks.size

  if (completed.length === 0) {
    return (
      <div className="wr-year-body">
        <section className="wr-year-empty" aria-label="年度趋势尚未开始">
          <EmptyState
            variant="first-use"
            title="还没有完成的周复盘"
            hint="完成一篇周复盘后，这里会记录你的年度进度。"
            action={<Button variant="primary" onClick={onReturnToReview}>前往本周复盘</Button>}
          />
        </section>
      </div>
    )
  }

  return (
    <div className="wr-year-body">
      <dl className="wr-section wr-year-summary" aria-label="年度复盘概况">
        <div><dt>已完成</dt><dd><strong>{completed.length}</strong><small>周</small></dd></div>
        <div><dt>平均做法评分</dt><dd><strong>{average?.toFixed(1) ?? '—'}</strong>{average !== null && <small>/ 5</small>}</dd></div>
        <div><dt>最常见错误</dt><dd><strong>{mistakes.sort((a, b) => b[1] - a[1])[0]?.[0] ?? '—'}</strong></dd></div>
      </dl>
      <section className="wr-year-chart" aria-labelledby="weekly-trend-title">
        <h2 id="weekly-trend-title" className="wr-subheading">{period.year} 做法评分趋势</h2>
        {data.length >= 2 ? (
          <Suspense fallback={(
            <div className="wr-chart wr-chart-loading" role="status" aria-live="polite">
              <span className="wr-chart-loading-label">正在载入评分趋势…</span>
              <div className="wr-chart-skeleton-grid" aria-hidden="true">
                <svg className="wr-chart-skeleton-line" viewBox="0 0 100 40" preserveAspectRatio="none">
                  <polyline points="0,31 18,25 34,28 51,16 68,20 84,9 100,13" />
                </svg>
              </div>
            </div>
          )}>
            <WeeklyReviewScoreChart data={data} />
          </Suspense>
        ) : (
          <p className="wr-trend-start">{data.length === 1 ? '再完成 1 次周复盘后，这里会显示评分变化。' : '填写并完成两次周复盘的评分后，即可查看变化。'}</p>
        )}
      </section>
      <section aria-labelledby="weekly-rhythm-title">
        <div className="wr-section-head wr-year-rhythm-head"><h2 id="weekly-rhythm-title">全年复盘节奏</h2><small>颜色越亮，做法评分越高</small></div>
        <div className="wr-heatmap" style={{ '--week-count': weekCount, '--week-compact-columns': Math.ceil(weekCount / 2) } as CSSProperties}>
          {Array.from(period.weeks, (week) => {
            const aggregate = aggregateWeeklyReviewScoresForWeek(reviews, week)
            const score = aggregate.averageScore
            const stageLabel = aggregate.completedCount > 1 ? ` · ${aggregate.completedCount} 个阶段聚合` : ''
            const tip = `${formatWeeklyReviewRange(week)}${score ? ` · ${score.toFixed(1)} 分${stageLabel}` : ''}`
            return (
              <Tooltip key={week} content={tip} label={tip}>
                <i
                  style={{ '--level': score ? score / 5 : 0 } as CSSProperties}
                  className={aggregate.completedCount > 0 ? 'is-filled' : ''}
                />
              </Tooltip>
            )
          })}
        </div>
      </section>
    </div>
  )
}
