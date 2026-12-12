import { LoadingIndicator } from '@/icons/LoadingIndicator'
import { createPortal } from 'react-dom'
import { isComposingKey } from '@/lib/keyboardComposition'
import { restoreFocusIfUnclaimed } from '@/lib/restoreFocus'
import { ICON_2XL, ICON_MD, ICON_SM, ICON_XL } from '@/icons/iconSize'
import { useParams, Link, useNavigate, useLocation } from 'react-router-dom'
import { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Circle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Link2,
  MoreHorizontal,
  Copy,
  Image,
  Pencil,
  Trash2,
  RotateCcw,
  X,
  Send,
  Plus,
  AlertCircle,
  CheckCircle,
} from '@/icons/appIcons'
import { CaseLibraryNavIcon } from '@/icons/NavigationIcons'
import { DisclosureIcon, MarkIcon } from '@/icons/StateIcons'
import { useStore } from '@/store/useStore'
import { Editor, type EditorChangeMeta } from '@/editor/Editor'
import { Menu, type MenuOption } from '@/components/Menu'
import { IconButton } from '@/components/ui/IconButton'
import { Button } from '@/components/ui/Button'
import { Tooltip } from '@/components/ui/Tooltip'
import { ShortcutTooltip } from '@/components/ShortcutTooltip'
import { ModalShell } from '@/components/ui/ModalShell'
import { TradeSettlementDialog } from '@/components/TradeSettlementDialog'
import { activeRiskPolicy } from '@/lib/riskPolicy'
import { estimateInitialStopRiskUsd, isPositiveUsd, resultRFromOpeningRisk } from '@/lib/openingRisk'
import { CaseDecisionImageModal } from '@/components/CaseDecisionImageModal'
import { matchesReviewCaseScope } from '@/lib/reviewCaseScope'
import { DatePicker } from '@/components/ui/DatePicker'
import { TagEditor } from '@/components/TagEditor'
import { StatusIcon, ConvictionIcon } from '@/components/StatusIcon'
import { SymbolIcon } from '@/components/SymbolIcon'
import { StrategyLabel, strategySelectOption } from '@/components/StrategyIcon'
import { UserAvatar } from '@/components/UserAvatar'
import type { Strategy } from '@/data/strategies'
import {
  STATUS_META,
  CONVICTION_META,
  TRADE_KIND_META,
  CASE_TYPE_META,
  MASTERY_STATE_META,
  MISS_REASON_META,
  TIMEFRAME_PRESETS,
  getTimeframeTone,
  isReviewCompleted,
  resolveTimeframe,
  type TradeStatus,
  type Conviction,
  type TradeSide,
  type TradeKind,
  type MissReason,
  type CaseType,
  type MasteryState,
  type ActivityEvent,
  type ActivityKind,
  type Trade,
} from '@/data/trades'
import { fmtMoney, fmtR, fmtPrice, fmtDate, fmtDateTime } from '@/lib/format'
import { getStrategyName } from '@/lib/strategies'
import { CaseSourceReference } from '@/components/CaseSourceReference'
import { prepareCaseClipboard } from '@/lib/caseClipboard'
import { getTradeActivities, partitionDisplayActivities, type DisplayActivityEvent } from '@/lib/activities'
import {
  findTradeByRouteParam,
  relatedTradeDetailState,
  resolveTradeDetailReturn,
  tradeDetailPath,
  type TradeDetailLocationState,
} from '@/lib/tradeRoute'
import { resolveTradeDetailSourceCopy } from '@/views/detailSourceCopy'
import { rememberTradeReturnAnchor, tradeReturnLocationState } from '@/hooks/useTradeReturnAnchor'
import {
  SESSION_PRESETS,
  PSYCHOLOGY_PRESETS,
  NARRATIVE_PRESETS,
  getSessionSelectValue,
  getTradeSessionMeta,
  normalizeSession,
  normalizePsychology,
  normalizeNarrative,
} from '@/lib/tradeView'
import { moveRecordsToTrash } from '@/lib/tradeTrashAction'
import { toast } from '@/lib/toast'
import { buildRecordActionDescriptors, type RecordActionId } from '@/lib/tradeActionContract'
import { copyTradeRecordWithFeedback } from '@/lib/tradeCopyAction'
import { STATUS_ORDER, isExecutedClosed, isTerminal } from '@/lib/tradeStatus'
import { getStorage } from '@/storage/provider'
import {
  noteDraftKey,
  flushNoteDraftToStore,
  getNoteDraft,
} from '@/storage/noteDrafts'
import { SaveStatusIndicator } from '@/components/SaveStatusIndicator'
import { isPendingReviewTrade, findNextPendingReviewId } from '@/lib/tradeWorkflow'
import { resolveTradeTruth } from '@/lib/tradeTruth'
import { tradeMetricTone } from '@/lib/tradeRowPresentation'
import { transitionTradeStatus } from '@/lib/tradeTransition'
import { prepareTradeResultEdit, type TradeResultEdit } from '@/lib/tradeResult'
import { initialStopDistance, storedStopDistance } from '@/lib/initialStopDistance'
import { completeTradeReview } from '@/lib/completeTradeReview'
import { evaluateReviewCompletion } from '@/lib/reviewCompletion'
import { addDaysToCurrentTradingDay } from '@/lib/periods'
import { TradeDetailLayout } from '@/components/trades/TradeDetailLayout'
import { useShortcutStore } from '@/store/shortcutStore'
import { registerShortcutHandlers } from '@/shortcuts/engine'
import { getDetailNavigation } from '@/shortcuts/listNav'
import { collectImageSrcsFromHtml } from '@/shortcuts/images'
import { buildPerformanceSelection } from '@/lib/performanceSelection'
import { formatTradeCashPnl } from '@/lib/cashCurrency'
import { useBusinessDateAnchor } from '@/hooks/useLocalDateKey'
import { useTradeNote } from './useTradeNote'
import { useNavigationIntent } from '@/hooks/useNavigationIntent'
import { withLibrarySession } from './withLibrarySession'
import './DetailView.css'

const FEED_VISIBLE = 8

const STATUS_OPTS: TradeStatus[] = STATUS_ORDER
const CONV_OPTS: Conviction[] = ['urgent', 'high', 'medium', 'low']
const KIND_OPTS: TradeKind[] = ['live', 'paper', 'case']
const MISS_OPTS: MissReason[] = ['hesitation', 'missed_setup', 'no_alert', 'rule_break', 'other']
const CASE_TYPE_OPTS: CaseType[] = ['exemplar', 'mistake', 'ambiguous', 'missed']
const MASTERY_OPTS: MasteryState[] = ['new', 'recheck', 'mastered']

type DetailViewProps = { toolbarHost?: HTMLElement | null }

export const DetailView = withLibrarySession<DetailViewProps>(TradeDetail)

function TradeDetail({ toolbarHost, librarySession }: DetailViewProps & { librarySession: number }) {
  const { id: routeParam } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const listContext = useShortcutStore((s) => s.listContext)
  const lightbox = useShortcutStore((s) => s.lightbox)
  const syncLightboxForOwner = useShortcutStore((s) => s.syncLightboxForOwner)
  const closeLightbox = useShortcutStore((s) => s.closeLightbox)
  const allTrades = useStore((s) => s.trades)
  const trades = useMemo(() => allTrades.filter((item) => !item.deletedAt), [allTrades])
  const trade = useMemo(
    () => findTradeByRouteParam(trades, routeParam),
    [trades, routeParam],
  )
  const subscribed = useStore(s => !!trade && s.subscribedIds.includes(trade.id))
  const deletedTrade = useMemo(() => {
    const record = findTradeByRouteParam(allTrades, routeParam)
    return record?.deletedAt ? record : undefined
  }, [allTrades, routeParam])
  const updateTradeData = useStore((s) => s.updateTradeData)
  const transitionTradeKind = useStore((s) => s.transitionTradeKind)
  const completeTradeClose = useStore((s) => s.completeTradeClose)
  const setStatus = useStore((s) => s.setStatus)
  const requestTradeClose = useStore((s) => s.requestTradeClose)
  const requestTradeOpen = useStore((s) => s.requestTradeOpen)
  const setConviction = useStore((s) => s.setConviction)
  const setStrategy = useStore((s) => s.setStrategy)
  const strategies = useStore((s) => s.strategies)
  const addTag = useStore((s) => s.addTag)
  const removeTag = useStore((s) => s.removeTag)
  const tagPresets = useStore((s) => s.tagPresets)
  const mistakeTagPresets = useStore((s) => s.mistakeTagPresets)
  const addComment = useStore((s) => s.addComment)
  const removeComment = useStore((s) => s.removeComment)
  const toggleStar = useStore((s) => s.toggleStar)
  const toggleCaseFocus = useStore((s) => s.toggleCaseFocus)
  const openComposer = useStore((s) => s.openComposer)
  const profile = useStore((s) => s.profile)
  const symbolIcons = useStore((s) => s.symbolIcons)
  const starredIds = useStore((s) => s.starredIds)
  const reviewTemplates = useStore((s) => s.reviewTemplates)
  const reviewContextPinned = useStore((s) => s.display.reviewContextPinned ?? true)
  const privacyMode = useStore((s) => s.display.privacyMode)
  const tradingDayStartHour = useStore((s) => s.display.tradingDayStartHour)
  const businessDateAnchor = useBusinessDateAnchor()
  const defaultRiskUsd = useStore((state) => activeRiskPolicy(
    state.riskPolicyVersions, businessDateAnchor.currentTradingDayKey, state.currentLiveStageId,
  )?.riskAmount)
  const [settlementTradeId, setSettlementTradeId] = useState<string | null>(null)
  const performanceSelection = useMemo(
    () => buildPerformanceSelection(trade ? [trade] : [], {
      scope: { kind: 'all', range: 'all' },
      anchor: businessDateAnchor,
      legacyCashCurrencyAssumption: profile.legacyCashCurrencyAssumption,
    }),
    [businessDateAnchor, profile.legacyCashCurrencyAssumption, trade],
  )
  const performanceDateState = trade
    ? performanceSelection.missingCloseDayIds.includes(trade.id)
      ? '待补平仓日期'
      : performanceSelection.invalidCloseDayIds.includes(trade.id)
        ? '平仓日期无效'
        : performanceSelection.futureCloseDayIds.includes(trade.id)
          ? '未来业务日，暂未计入'
          : performanceSelection.eligibleMetricIds.includes(trade.id)
            ? '已按平仓业务日计入'
            : '日期有效，结果暂未计入'
    : null
  const [reviewToolsContainer, setReviewToolsContainer] = useState<HTMLDivElement | null>(null)
  const [commentOpen, setCommentOpen] = useState(false)
  const [commentDrafts, setCommentDrafts] = useState(() => new Map<string, string>())
  const {
    load: activeNoteLoad,
    change: changeNote,
    retry: retryNote,
    retrying: noteRetrying,
    removeMissingImages,
  } = useTradeNote(trade?.id, librarySession)
  const editorHtml = activeNoteLoad.status === 'ready' ? activeNoteLoad.html : ''
  const [feedExpanded, setFeedExpanded] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)
  const [reviewSubmitting, setReviewSubmitting] = useState(false)
  const pendingReviewsRef = useRef(new Set<string>())
  const completionButtonRef = useRef<HTMLButtonElement>(null)
  const nextReviewButtonRef = useRef<HTMLButtonElement>(null)
  const completedReviewRef = useRef<HTMLSpanElement>(null)
  const [caseCreating, setCaseCreating] = useState(false)
  const [decisionImageCaseId, setDecisionImageCaseId] = useState<string | null>(null)
  const [contentCopying, setContentCopying] = useState(false)
  const [contentCopyIssue, setContentCopyIssue] = useState<{ tradeId: string; message: string } | null>(null)
  const contentCopyOwnerRef = useRef(false)
  const contentCopyIssueRef = useRef<HTMLDivElement>(null)
  const [reviewIssue, setReviewIssue] = useState<string | null>(null)
  const navigationIntent = useNavigationIntent()
  const caseCreationOwnerRef = useRef<(() => boolean) | null>(null)
  const activeTradeIdRef = useRef<string | null>(trade?.id ?? null)
  const detailMountedRef = useRef(true)
  const commentRef = useRef<HTMLTextAreaElement>(null)
  const commentToggleRef = useRef<HTMLButtonElement>(null)
  const noteDocumentRef = useRef<HTMLDivElement>(null)

  const sourceTrade = trade?.sourceTradeId
    ? trades.find((item) => item.id === trade.sourceTradeId)
    : undefined
  const adjustCommentHeight = useCallback(() => {
    const el = commentRef.current
    if (!el) return
    const prev = el.style.height
    el.style.height = 'auto'
    const h = Math.min(el.scrollHeight, 160)
    el.style.height = prev === `${h}px` ? prev : `${h}px`
  }, [])

  useLayoutEffect(() => {
    if (commentOpen) {
      commentRef.current?.focus()
      adjustCommentHeight()
    }
  }, [commentOpen, adjustCommentHeight])

  useEffect(() => {
    if (!trade || !routeParam || routeParam === trade.id) return
    navigate(tradeDetailPath(trade), {
      replace: true,
      state: location.state,
    })
  }, [trade, routeParam, navigate, location.state])

  const noteReady = activeNoteLoad.status === 'ready'

  useEffect(() => {
    if (contentCopyIssue?.tradeId === trade?.id) contentCopyIssueRef.current?.scrollIntoView({ block: 'nearest' })
  }, [contentCopyIssue, trade?.id])

  useEffect(() => {
    if (!trade?.id || !noteReady) return
    return registerShortcutHandlers({
      'trade.editNote': () => {
        noteDocumentRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
      },
      'trade.exitNoteEdit': () => {
        const active = document.activeElement
        if (active instanceof HTMLElement && noteDocumentRef.current?.contains(active)) active.blur()
      },
    })
  }, [trade?.id, noteReady])

  const routeState = location.state as TradeDetailLocationState | null
  const { from, commandSearch, focusField, parentRecord } = routeState ?? {}
  const parentTrade = parentRecord && parentRecord.id !== trade?.id ? trades.find(item => item.id === parentRecord.id) : undefined
  const resultActionRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focusField !== 'result') return
    const frame = requestAnimationFrame(() => {
      resultActionRef.current?.focus({ preventScroll: true })
      resultActionRef.current?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [focusField, trade?.id])
  const returnState = useCallback(() => {
    if (parentTrade && parentRecord) return parentRecord.state
    return commandSearch ? { restoreCommandSearch: commandSearch } : tradeReturnLocationState(from)
  }, [parentTrade, parentRecord, commandSearch, from])
  const rememberReturnRow = () => {
    if (from && !parentTrade && !commandSearch) rememberTradeReturnAnchor(from)
  }
  const detailKind = trade?.tradeKind ?? deletedTrade?.tradeKind
  const originKind = detailKind === 'case' && sourceTrade && sourceTrade.id === from?.anchorTradeId
    ? sourceTrade.tradeKind : detailKind
  const detailReturn = useMemo(() => {
    if (parentTrade) return { pathname: tradeDetailPath(parentTrade), search: '' }
    if (commandSearch) return commandSearch.origin
    return resolveTradeDetailReturn({
      from,
      listPath: listContext?.listPath,
      listSearch: listContext?.listSearch,
      tradeKind: originKind,
      backtestProjectId: trade?.backtestProjectId,
    })
  }, [parentTrade, commandSearch, from, listContext?.listPath, listContext?.listSearch, originKind, trade?.backtestProjectId])
  const returnDestinationLabel = parentTrade
    ? (parentTrade.tradeKind === 'case' ? '来源案例' : '来源交易')
    : commandSearch ? '搜索结果' : resolveTradeDetailSourceCopy(detailReturn.pathname).returnDestinationLabel
  const backAriaLabel = `返回${returnDestinationLabel}`

  useEffect(() => registerShortcutHandlers({
    'trade.backToList': () => navigate(detailReturn, { state: returnState() }),
  }), [navigate, detailReturn, returnState])

  useLayoutEffect(() => {
    if (!trade || !lightbox) return
    if (!lightbox.ownerId) {
      syncLightboxForOwner(noteDraftKey('trade', trade.id), lightbox.images)
      return
    }
    if (lightbox.ownerId !== noteDraftKey('trade', trade.id)) syncLightboxForOwner(noteDraftKey('trade', trade.id), null)
  }, [trade?.id, lightbox?.ownerId, syncLightboxForOwner])

  useEffect(() => {
    if (!trade || !lightbox?.loading || lightbox.ownerId !== noteDraftKey('trade', trade.id)) return
    if (activeNoteLoad.status === 'loading') return
    if (activeNoteLoad.status === 'error') {
      closeLightbox()
      toast(`${trade.ref} 的图片未能载入`)
      return
    }
    const images = collectImageSrcsFromHtml(editorHtml)
    if (images.length === 0) {
      closeLightbox()
      toast(`${trade.ref} 暂无图片`)
      return
    }
    syncLightboxForOwner(noteDraftKey('trade', trade.id), images)
  }, [
    trade?.id,
    trade?.ref,
    lightbox?.loading,
    lightbox?.ownerId,
    activeNoteLoad.status,
    editorHtml,
    closeLightbox,
    syncLightboxForOwner,
  ])

  useLayoutEffect(() => {
    detailMountedRef.current = true
    return () => {
      detailMountedRef.current = false
      activeTradeIdRef.current = null
      caseCreationOwnerRef.current = null
    }
  }, [])

  const onEditorChange = useCallback(
    (html: string, meta: EditorChangeMeta) => {
      if (changeNote(html, meta)) setReviewIssue(null)
    },
    [changeNote],
  )

  const starred = trade
    ? trade.tradeKind === 'case' ? trade.isFocusCase === true : starredIds.includes(trade.id)
    : false
  const detailNavigation = useMemo(
    () => getDetailNavigation(trades, listContext, trade),
    [trades, listContext, trade],
  )

  const navigateDetail = useCallback((targetId: string | null) => {
    if (!targetId) return
    const target = trades.find((item) => item.id === targetId)
    if (target) navigate(tradeDetailPath(target), { state: { ...location.state, focusField: undefined } })
  }, [trades, navigate, location.state])

  useLayoutEffect(() => {
    activeTradeIdRef.current = trade?.id ?? null
    caseCreationOwnerRef.current = null
    setCommentOpen(false)
    setActivityOpen(false)
    setFeedExpanded(false)
    setReviewIssue(null)
    setReviewSubmitting(trade ? pendingReviewsRef.current.has(trade.id) : false)
    setCaseCreating(false)
  }, [trade?.id])

  const activities = useMemo(
    () => (trade ? partitionDisplayActivities(getTradeActivities(trade)) : { comments: [], system: [] }),
    [trade],
  )

  const commentItems = useMemo(
    () => activities.comments.map((event) => ({
      event,
      node: trade ? renderActivity(event, strategies, trade.tradeKind) : null,
    })),
    [activities.comments, strategies, trade],
  )

  const systemFeedItems = useMemo(() => {
    const all = activities.system.map((event) => ({
      event,
      node: trade ? renderActivity(event, strategies, trade.tradeKind) : null,
    }))
    if (feedExpanded || all.length <= FEED_VISIBLE) return all
    return all.slice(-FEED_VISIBLE)
  }, [activities.system, strategies, trade, feedExpanded])

  const feedHiddenCount =
    feedExpanded || activities.system.length <= FEED_VISIBLE
      ? 0
      : activities.system.length - FEED_VISIBLE

  const sourceLink = (
    <Link
      to={detailReturn}
      state={returnState()}
      onClick={rememberReturnRow}
      className="ui-btn ui-btn-ghost ui-btn-sm dv-back"
      aria-label={backAriaLabel}
    >
      <ArrowLeft size={ICON_SM} aria-hidden />
      <span>{returnDestinationLabel}</span>
    </Link>
  )

  if (!trade) {
    const choices = trades.filter(item => item.ref.toUpperCase() === routeParam?.toUpperCase())
    if (choices.length > 1) return <div className="dv-empty"><div className="dv-empty-card">
      <h1>编号重复，请选择记录</h1>
      {choices.map(item => <Link className="ui-btn ui-btn-bordered ui-btn-md" key={item.id}
        to={tradeDetailPath(item)} state={location.state} replace>{item.symbol} · {fmtDate(item.openedAt)} · {TRADE_KIND_META[item.tradeKind].label} · {STATUS_META[item.status].label}</Link>)}
      {sourceLink}
    </div></div>
    const recordLabel = detailKind === 'case' ? '案例' : '记录'
    const missingToolbar = <div className="dv-topbar">{sourceLink}</div>
    return (
      <>
        {toolbarHost ? createPortal(missingToolbar, toolbarHost) : missingToolbar}
        <div className="dv-empty">
          <div className="dv-empty-card">
            <AlertCircle size={ICON_XL} aria-hidden />
            <h1>{deletedTrade ? `该${recordLabel}已移至回收站` : `未找到该${recordLabel}`}</h1>
            <p>
              {deletedTrade
                ? '记录仍在安全保留期内，可前往回收站恢复。'
                : '它可能已被彻底删除，或当前链接已失效。'}
            </p>
            <div className="dv-empty-actions">
              <Link
                to={detailReturn}
                state={returnState()}
                onClick={rememberReturnRow}
                className="ui-btn ui-btn-bordered ui-btn-md"
              >
                {backAriaLabel}
              </Link>
              {deletedTrade && (
                <Link to="/trade-trash" className="ui-btn ui-btn-bordered ui-btn-md">
                  前往回收站
                </Link>
              )}
            </div>
          </div>
        </div>
      </>
    )
  }

  const noteEditorContent = activeNoteLoad.status === 'error'
      ? activeNoteLoad.fallbackHtml
      : editorHtml
  const reviewReadiness = evaluateReviewCompletion(editorHtml)

  const commitTradeResultEdit = (edit: TradeResultEdit) => {
    const result = prepareTradeResultEdit(trade, edit)
    if (result.status && isExecutedClosed(trade.status)) {
      completeTradeClose(trade.id, result.status, result.patch)
      return
    }
    requestTradeDataUpdate(result.patch)
  }

  const requestTradeDataUpdate = (patch: Partial<Trade>) => {
    updateTradeData(trade.id, patch)
  }
  const plannedRiskUsd = trade.openingRisk?.amountUsd ?? defaultRiskUsd
  const formatRiskUsd = (amount: number | null) => amount === null
    ? '未设置'
    : fmtMoney(amount, 'USD', privacyMode).replace(/^\+/, '')
  const saveOpeningRisk = (amount: number | null, stopRiskUsd = trade.openingRisk?.stopRiskUsd ?? null,
    usdPerPriceUnit = trade.openingRisk?.usdPerPriceUnit ?? null) => {
    if ((amount !== null && !isPositiveUsd(amount)) || (stopRiskUsd !== null && !isPositiveUsd(stopRiskUsd))) {
      toast('风险金额需为正数，最多保留两位小数', { tone: 'error' })
      return
    }
    updateTradeData(trade.id, { openingRisk: amount === null ? undefined : {
      amountUsd: amount, stopRiskUsd: stopRiskUsd ?? undefined, usdPerPriceUnit: usdPerPriceUnit ?? undefined,
    } })
  }

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText('atlas://record/' + encodeURIComponent(trade.id))
      toast('已复制，可粘贴到全局搜索打开', { tone: 'success' })
    } catch {
      toast('复制失败，请重试', { tone: 'error', persistent: false })
    }
  }

  const copyRef = async () => {
    try {
      await navigator.clipboard.writeText(trade.ref)
      toast(`已复制 ${trade.ref}`, { tone: 'success' })
    } catch {
      toast('复制失败，请重试', { tone: 'error', persistent: false })
    }
  }

  const copyContent = async () => {
    if (contentCopyOwnerRef.current) return
    contentCopyOwnerRef.current = true
    setContentCopying(true)
    setContentCopyIssue(null)
    try {
      if (activeNoteLoad.status !== 'ready') throw new Error('正文尚未完整载入，请重新载入正文后重试')
      const copy = window.journalBridge?.copyCaseContent
      if (!copy) throw new Error('请重启最新桌面客户端后重试')
      const content = await prepareCaseClipboard(trade, getNoteDraft(noteDraftKey('trade', trade.id)) ?? editorHtml, getStorage())
      const result = await copy(content)
      if (!result.ok) throw new Error(result.error)
      toast(content.images.length ? `已复制正文文件和 ${content.images.length} 张原图` : '文字已复制', { tone: 'success' })
    } catch (error) {
      const message = error instanceof Error ? error.message : '图文复制失败，请重试'
      if (detailMountedRef.current && activeTradeIdRef.current === trade.id) setContentCopyIssue({ tradeId: trade.id, message })
    } finally {
      contentCopyOwnerRef.current = false
      if (detailMountedRef.current) setContentCopying(false)
    }
  }

  const comment = commentDrafts.get(trade.id) ?? ''
  const setComment = (value: string) => setCommentDrafts(previous => {
    const drafts = new Map(previous)
    if (value) drafts.set(trade.id, value)
    else drafts.delete(trade.id)
    return drafts
  })
  const closeComment = () => {
    setCommentOpen(false)
    commentToggleRef.current?.focus({ preventScroll: true })
  }
  const sendComment = () => {
    if (!comment.trim()) return
    addComment(trade.id, comment)
    setComment('')
    closeComment()
    toast('复盘追记已保存', { tone: 'success' })
  }

  const onDelete = () => {
    moveRecordsToTrash(trade.id)
    navigate(detailReturn, { state: returnState() })
  }

  const createCaseFromCurrentTrade = async () => {
    if (caseCreationOwnerRef.current || caseCreating || trade.tradeKind === 'case') return
    const isCurrent = navigationIntent.capture()
    const ownsCurrentTrade = () =>
      isCurrent() && caseCreationOwnerRef.current === isCurrent &&
      useStore.getState().librarySession === librarySession && activeTradeIdRef.current === trade.id

    caseCreationOwnerRef.current = isCurrent
    setCaseCreating(true)
    try {
      const noteSaved = await flushNoteDraftToStore(noteDraftKey('trade', trade.id))
      if (!ownsCurrentTrade()) return
      if (!noteSaved) {
        toast('正文尚未保存，未创建案例', { tone: 'error' })
        return
      }
      const result = useStore.getState().createReviewCaseFromTrade(trade.id)
      if (!ownsCurrentTrade()) return
      if (result.status !== 'created') {
        toast(result.status === 'source-is-case' ? '案例不能再次提炼' : '原交易已不存在', { tone: 'warning' })
        return
      }
      toast('已提炼为案例', { tone: 'success' })
      navigate(tradeDetailPath(result.reviewCase), { state: relatedTradeDetailState(trade.id, result.reviewCase.id, routeState) })
    } finally {
      if (caseCreationOwnerRef.current === isCurrent) {
        caseCreationOwnerRef.current = null
        setCaseCreating(false)
      }
    }
  }

  const detailUnit = trade.tradeKind === 'backtest' ? '回测记录' : trade.tradeKind === 'case'
    ? '案例'
    : trade.tradeKind === 'paper'
      ? '模拟盘记录'
      : '交易'
  const truth = resolveTradeTruth(trade)
  const needsResult =
    trade.tradeKind !== 'case' && truth.executionState === 'closed' && !truth.isResultComplete
  const hasResultConflict = needsResult && truth.hasConflict
  const needsReview = isPendingReviewTrade(trade, truth)
  const reviewComplete =
    trade.tradeKind !== 'case' &&
    isReviewCompleted(trade.reviewStatus) &&
    (truth.executionState === 'missed' || truth.executionState === 'closed')
  const showCompletionAction = needsReview && !needsResult && activeNoteLoad.status === 'ready' && (reviewReadiness.ready || reviewSubmitting)
  const nextPendingReviewId = reviewComplete
    ? findNextPendingReviewId(
      trade.id,
      detailNavigation?.orderedIds ?? useShortcutStore.getState().listContext?.orderedIds ?? [],
      trades,
    )
    : null
  const completeReview = async () => {
    if (pendingReviewsRef.current.has(trade.id) || activeNoteLoad.status !== 'ready' || !reviewReadiness.ready) return

    const isCurrent = navigationIntent.capture()
    const ownsView = () => isCurrent() && activeTradeIdRef.current === trade.id
    const continueKeyboardFlow = completionButtonRef.current === document.activeElement
    pendingReviewsRef.current.add(trade.id)
    setReviewSubmitting(true)
    setReviewIssue(null)
    try {
      const result = await completeTradeReview(trade.id, librarySession)
      if (result === 'superseded' || useStore.getState().librarySession !== librarySession) return
      if (result !== 'completed') {
        const message = result === 'draft-failed'
          ? '笔记图片尚未保存，复盘状态未变更'
          : '笔记已变为空白，请补充复盘内容后重试'
        if (ownsView()) setReviewIssue(message)
        toast(`${trade.ref} · ${message}`, { tone: result === 'draft-failed' ? 'error' : 'warning' })
        return
      }
      toast(`已完成 ${trade.ref} 的复盘`, { tone: 'success' })
      if (continueKeyboardFlow) requestAnimationFrame(() => {
        if (ownsView()) restoreFocusIfUnclaimed(nextReviewButtonRef.current ?? completedReviewRef.current)
      })
    } finally {
      pendingReviewsRef.current.delete(trade.id)
      if (detailMountedRef.current && activeTradeIdRef.current === trade.id) setReviewSubmitting(false)
    }
  }

  const updateCaseMastery = (masteryState: MasteryState) => {
    updateTradeData(trade.id, {
      masteryState,
      nextReviewAt: masteryState === 'mastered'
        ? null
        : addDaysToCurrentTradingDay(
            businessDateAnchor.now,
            tradingDayStartHour,
            masteryState === 'new' ? 3 : 7,
          ),
    })
  }

  const supplementaryProperties = [
    { id: 'session', filled: Boolean(getSessionSelectValue(trade)), control: (
            <Menu
              value={getSessionSelectValue(trade)}
              onSelect={(v) =>
                updateTradeData(trade.id, {
                  session: normalizeSession(v),
                })
              }
              options={[
                { value: '', label: '未设置' },
                ...SESSION_PRESETS.map((preset) => ({
                  value: preset.value,
                  label: preset.label,
                })),
              ]}
              trigger={
                <PropTrigger label="交易时段">
                  {getSessionSelectValue(trade) ? (
                    <span
                      className={
                        'dv-prop-chip is-session is-' +
                        (getTradeSessionMeta(trade)?.kind ?? 'other')
                      }
                    >
                      {SESSION_PRESETS.find((p) => p.value === getSessionSelectValue(trade))
                        ?.label ?? getSessionSelectValue(trade)}
                    </span>
                  ) : (
                    <span className="dv-prop-empty">未设置</span>
                  )}
                </PropTrigger>
              }
            />
    ) },
    { id: 'psychology', filled: Boolean(trade.psychology), control: (
            <Menu
              value={trade.psychology ?? ''}
              onSelect={(v) =>
                updateTradeData(trade.id, {
                  psychology: normalizePsychology(v),
                })
              }
              options={[
                { value: '', label: '未设置' },
                ...PSYCHOLOGY_PRESETS.map((preset) => ({
                  value: preset.value,
                  label: preset.label,
                })),
              ]}
              trigger={
                <PropTrigger label="心理状态">
                  {trade.psychology ? (
                    <span className="dv-prop-chip is-neutral">
                      {PSYCHOLOGY_PRESETS.find((p) => p.value === trade.psychology)?.label ??
                        trade.psychology}
                    </span>
                  ) : (
                    <span className="dv-prop-empty">未设置</span>
                  )}
                </PropTrigger>
              }
            />
    ) },
    { id: 'narrative', filled: Boolean(trade.narrative), control: (
            <Menu
              value={trade.narrative ?? ''}
              onSelect={(v) =>
                updateTradeData(trade.id, {
                  narrative: normalizeNarrative(v),
                })
              }
              options={[
                { value: '', label: '未设置' },
                ...NARRATIVE_PRESETS.map((preset) => ({
                  value: preset.value,
                  label: preset.label,
                })),
              ]}
              trigger={
                <PropTrigger label="市场叙事">
                  {trade.narrative ? (
                    <span className="dv-prop-chip is-neutral">
                      {NARRATIVE_PRESETS.find((p) => p.value === trade.narrative)?.label ??
                        trade.narrative}
                    </span>
                  ) : (
                    <span className="dv-prop-empty">未设置</span>
                  )}
                </PropTrigger>
              }
            />
    ) },
  ]

  const favoriteButton = (
    <IconButton
      className="dv-record-action"
      label={trade.tradeKind === 'case'
        ? (starred ? '取消重点' : '设为重点案例')
        : (starred ? '取消星标' : '星标')}
      tooltip={trade.tradeKind === 'case'
        ? (starred ? '取消重点' : '设为重点案例')
        : (starred ? '取消星标' : '星标')}
      pressed={starred}
      onClick={() => {
        if (trade.tradeKind === 'case') {
          toggleCaseFocus(trade.id)
          toast(starred ? '已取消重点' : '已设为重点案例', { tone: 'success' })
        } else {
          toggleStar(trade.id)
          toast(starred ? '已取消星标' : '已加入星标', { tone: 'success' })
        }
      }}
    >
      <MarkIcon key={trade.id} kind={trade.tradeKind === 'case' ? 'bookmark' : 'star'} active={starred} size={ICON_MD} />
    </IconButton>
  )

  const recordActionIcon = (actionId: RecordActionId) => {
    if (actionId === 'edit') return <Pencil size={ICON_MD} />
    if (actionId === 'copy') return <Copy size={ICON_MD} />
    if (actionId === 'extract-case') return <CaseLibraryNavIcon size={ICON_MD} />
    if (actionId === 'star') return <MarkIcon kind="star" active={starred} size={ICON_MD} />
    if (actionId === 'focus-case') return <MarkIcon kind="bookmark" active={starred} size={ICON_MD} />
    return <Trash2 size={ICON_MD} />
  }
  const detailRecordActions = buildRecordActionDescriptors(trade, { starred })
  const deleteAction = detailRecordActions.find((action) => action.id === 'delete')
  const openDecisionImage = async () => {
    const isCurrent = navigationIntent.capture()
    const saved = await flushNoteDraftToStore(noteDraftKey('trade', trade.id))
    if (!isCurrent() || activeTradeIdRef.current !== trade.id || useStore.getState().librarySession !== librarySession) return
    if (!saved) {
      toast('正文尚未保存，请稍后重试', { tone: 'error' })
      return
    }
    setDecisionImageCaseId(trade.id)
  }

  const moreMenuOptions: MenuOption[] = [
    ...(trade.tradeKind === 'case' || (trade.tradeKind !== 'backtest' && isTerminal(trade.status))
      ? [{ value: 'subscribe', label: subscribed ? '移出近期多看' : '加入近期多看' }] : []),
    ...detailRecordActions
      .filter((action) => action.id !== 'delete')
      .map((action) => ({
        value: action.id === 'copy' ? 'copy-record' : action.id,
        label: action.label,
        icon: recordActionIcon(action.id),
      })),
    { type: 'separator' },
    ...(showCompletionAction
      ? [{ value: 'complete-review', label: '完成复盘', icon: <Circle size={ICON_MD} />, disabled: reviewSubmitting }]
      : []),
    ...(nextPendingReviewId
      ? [{ value: 'next-review', label: '下一条待复盘', icon: <ArrowRight size={ICON_MD} /> }]
      : []),
    ...(reviewComplete
      ? [{ value: 'reopen-review', label: '重新复盘', icon: <RotateCcw size={ICON_MD} /> }]
      : []),
    ...(trade.decisionImageId || matchesReviewCaseScope(trade, 'mistakes', new Set())
      ? [{ value: 'decision-image', label: '设置先判断图', icon: <Image size={ICON_MD} /> }]
      : []),
    { value: 'copy-content', label: contentCopying ? '正在复制图文…' : '复制图文', icon: <Copy size={ICON_MD} />,
      disabled: contentCopying || activeNoteLoad.status === 'loading' },
    { value: 'copy-link', label: '复制链接', icon: <Link2 size={ICON_MD} /> },
    { value: 'copy-ref', label: '复制编号', icon: <Copy size={ICON_MD} /> },
    ...(trade.settlement ? [{ value: 'settlement', label: '成交明细' }] : []),
    { type: 'separator' },
    ...(deleteAction
      ? [{ value: 'delete', label: deleteAction.label, icon: recordActionIcon('delete'), danger: true }]
      : []),
  ]

  const moreMenu = (
    <Menu
      align="right"
      options={moreMenuOptions}
      onSelect={(v) => {
        if (v === 'subscribe') {
          useStore.getState().toggleSubscribe(trade.id)
          toast(subscribed ? '已移出近期多看' : '已加入近期多看')
        } else if (v === 'edit') openComposer(trade)
        else if (v === 'copy-record') copyTradeRecordWithFeedback(trade.id)
        else if (v === 'extract-case') void createCaseFromCurrentTrade()
        else if (v === 'star') {
          toggleStar(trade.id)
          toast(starred ? '已取消星标' : '已加入星标', { tone: 'success' })
        }
        else if (v === 'focus-case') {
          toggleCaseFocus(trade.id)
          toast(starred ? '已取消重点' : '已设为重点案例', { tone: 'success' })
        }
        else if (v === 'complete-review') void completeReview()
        else if (v === 'next-review' && nextPendingReviewId) navigateDetail(nextPendingReviewId)
        else if (v === 'reopen-review') updateTradeData(trade.id, { reviewStatus: 'unreviewed' })
        else if (v === 'decision-image') void openDecisionImage()
        else if (v === 'copy-content') void copyContent()
        else if (v === 'copy-link') copyLink()
        else if (v === 'copy-ref') copyRef()
        else if (v === 'settlement') setSettlementTradeId(trade.id)
        else if (v === 'delete') onDelete()
      }}
      trigger={
        <IconButton className="dv-record-action" label="更多" tooltip="更多">
          <MoreHorizontal size={ICON_MD} />
        </IconButton>
      }
    />
  )

  const completionButton = (
    <Button
      variant="ghost"
      size="sm"
      ref={completionButtonRef}
      className="dv-review-complete-action"
      busy={reviewSubmitting}
      disabled={activeNoteLoad.status !== 'ready' || !reviewReadiness.ready}
      onClick={() => void completeReview()}
    >
      <Circle size={ICON_SM} aria-hidden />
      {reviewSubmitting ? '正在保存…' : '完成复盘'}
    </Button>
  )

  const distance = initialStopDistance(trade)

  return (
    <>
      <TradeDetailLayout
      recordLabel={detailUnit}
      toolbarHost={toolbarHost}
      revealProperties={focusField === 'closedAt'}
      header={(propertiesToggle) => (
        <div className="dv-topbar" role="group" aria-label="记录工具栏">
          {sourceLink}
          <div className="dv-tb-right">
            <SaveStatusIndicator quiet />
            {detailNavigation && (
              <nav className="dv-detail-navigation" aria-label={`${detailUnit}导航`}>
                <span
                  className="dv-detail-position"
                  aria-label={`第 ${detailNavigation.index + 1} 个，共 ${detailNavigation.orderedIds.length} 个${detailUnit}`}
                >
                  {detailNavigation.index + 1}
                  <span aria-hidden>/</span>
                  {detailNavigation.orderedIds.length}
                </span>
                <ShortcutTooltip actionId="trade.prev" label={`上一个${detailUnit}`}>
                  <IconButton
                    label={`上一个${detailUnit}`}
                    className="dv-detail-nav-button"
                    disabled={!detailNavigation.prevId}
                    onClick={() => navigateDetail(detailNavigation.prevId)}
                  >
                    <ChevronUp size={ICON_SM} />
                  </IconButton>
                </ShortcutTooltip>
                <ShortcutTooltip actionId="trade.next" label={`下一个${detailUnit}`}>
                  <IconButton
                    label={`下一个${detailUnit}`}
                    className="dv-detail-nav-button"
                    disabled={!detailNavigation.nextId}
                    onClick={() => navigateDetail(detailNavigation.nextId)}
                  >
                    <ChevronDown size={ICON_SM} />
                  </IconButton>
                </ShortcutTooltip>
              </nav>
            )}
            {propertiesToggle}
            {moreMenu}
          </div>
        </div>
      )}
      content={(
          <div className="dv-main-inner">
            <div className="dv-title-row">
              <h1 className="dv-title">
                <SymbolIcon symbol={trade.symbol} overrides={symbolIcons} size={ICON_2XL} />
                <span className="dv-symbol-name">{trade.symbol}</span>
              </h1>
              {favoriteButton}
            </div>
            <div className="dv-reading-context" aria-label="交易背景">
              <span>{fmtDate(trade.openedAt)}</span>
              <span>{trade.side === 'long' ? '做多' : '做空'}</span>
              <span>{resolveTimeframe(trade.timeframe)}</span>
              <span>{STATUS_META[trade.status].label}</span>
              <span>{getStrategyName(strategies, trade.strategyId)}</span>
              {trade.rMultiple != null && trade.status !== 'planned' && trade.status !== 'open' && (
                <span className={`dv-reading-r is-${tradeMetricTone(trade.status, trade.rMultiple)}`}>
                  {fmtR(trade.rMultiple)}
                </span>
              )}
              <span>{TRADE_KIND_META[trade.tradeKind].label}</span>
              {trade.ref && <span className="dv-record-ref">{trade.ref}</span>}
            </div>
            {contentCopyIssue?.tradeId === trade.id && (
              <div ref={contentCopyIssueRef} className="dv-note-load is-error" role="alert">
                <AlertCircle size={ICON_MD} aria-hidden />
                <span>{contentCopyIssue.message}</span>
              </div>
            )}
            {needsResult && (
              <section
                className={
                  'dv-review-stage' +
                  ' is-result-pending' +
                  (hasResultConflict ? ' is-result-conflict' : '')
                }
                aria-label="交易闭环状态"
              >
                <span className="dv-review-stage-icon">
                  <AlertCircle size={ICON_MD} />
                </span>
                <div className="dv-review-stage-copy">
                  <strong>
                    {hasResultConflict ? '交易结果存在冲突' : '交易结果待补齐'}
                  </strong>
                  <span aria-live="polite">
                    {hasResultConflict
                      ? '盈亏、R 倍数或结算状态方向不一致，请核对后重新确认。'
                      : '补充盈亏或 R 倍数后，才会计入统计。'}
                  </span>
                </div>
                <div className="dv-review-stage-actions">
                  <Button ref={resultActionRef} variant="bordered" size="sm"
                    type="button"
                    onClick={() => requestTradeClose(
                      trade.id,
                      trade.status === 'win' || trade.status === 'loss' || trade.status === 'breakeven'
                        ? trade.status
                        : undefined,
                    )}
                  >
                    {hasResultConflict ? '修正结果' : '补齐结果'}
                  </Button>
                </div>
              </section>
            )}
            <div
              ref={noteDocumentRef}
              className={'dv-document dv-editor'
                + (trade.tradeKind === 'case' ? ' dv-case-writing' : ' dv-trade-writing')
                + (activeNoteLoad.status === 'loading' ? ' is-note-loading' : '')
                + (activeNoteLoad.status === 'error' ? ' is-note-readonly' : '')}
            >
              <div className="dv-writing-header">
                {trade.tradeKind !== 'case' && <h2>交易复盘</h2>}
                <div className="dv-writing-tools" ref={setReviewToolsContainer} />
              </div>
              <div className="dv-note-status">
                {activeNoteLoad.status === 'loading' && (
                  <div className="dv-note-load is-loading" role="status" aria-live="polite">
                    <LoadingIndicator size={ICON_SM} />
                    <span>复盘笔记载入中…</span>
                  </div>
                )}
                {activeNoteLoad.status === 'error' && (
                  <div className="dv-note-load is-error" role="alert">
                    <AlertCircle size={ICON_MD} aria-hidden />
                    <div className="dv-note-load-copy">
                      <strong>复盘笔记未完整载入</strong>
                      <span>
                        {activeNoteLoad.reason === 'prepare'
                          ? '这篇笔记的草稿尚未保存，请重新载入后继续编辑。'
                          : '图片附件读取失败，正文已安全保留；当前为只读模式。'}
                      </span>
                    </div>
                    <div className="dv-note-load-actions">
                      {activeNoteLoad.reason === 'incomplete' && (
                        <Button size="sm" variant="bordered"
                          type="button"
                          onClick={() => {
                            const count = removeMissingImages()
                            if (count === 0) {
                              toast('没有找到可移除的缺失图片引用')
                              return
                            }
                            toast(`已移除 ${count} 个缺失图片引用`, { tone: 'success' })
                          }}
                        >
                          移除缺失图片并继续编辑
                        </Button>
                      )}
                      <Button size="sm" variant="bordered"
                        type="button"
                        disabled={noteRetrying}
                        onClick={retryNote}
                      >
                        <RotateCcw size={ICON_SM} aria-hidden />
                        {noteRetrying ? '正在载入…' : '重新载入'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
              <Editor
                key={trade.id}
                content={noteEditorContent}
                onChange={onEditorChange}
                ariaLabel={trade.tradeKind === 'case' ? '案例沉淀正文' : '复盘正文'}
                noteDraftId={noteDraftKey('trade', trade.id)}
                readOnly={activeNoteLoad.status !== 'ready'}
                blurOnEscape
                reviewContextTools
                reviewToolsContainer={reviewToolsContainer}
                reviewTemplates={reviewTemplates}
                reviewContextPinned={reviewContextPinned}
                placeholder={
                  trade.tradeKind === 'case'
                    ? '写下案例复盘思路…'
                    : '记下交易判断，或粘贴截图…'
                }
              />
              {(showCompletionAction || reviewComplete) && (
                <div className="dv-review-actions" role="group" aria-label="复盘状态与推进">
                  {showCompletionAction && (
                    reviewIssue
                      ? <Tooltip asChild content={reviewIssue} label="无法完成复盘">{completionButton}</Tooltip>
                      : completionButton
                  )}
                  {reviewComplete && (
                    <Tooltip
                      asChild
                      content={trade.reviewedAt ? `复盘完成于 ${fmtDateTime(trade.reviewedAt)}` : '复盘已完成'}
                      label={trade.reviewedAt ? `复盘完成于 ${fmtDateTime(trade.reviewedAt)}` : '复盘已完成'}
                    >
                      <span ref={completedReviewRef} className="dv-review-complete-meta" tabIndex={-1}>
                        <CheckCircle size={ICON_SM} aria-hidden />
                        <span>已复盘</span>
                      </span>
                    </Tooltip>
                  )}
                  {nextPendingReviewId && (
                    <Button ref={nextReviewButtonRef} variant="ghost" size="sm" onClick={() => navigateDetail(nextPendingReviewId)}>
                      下一条待复盘
                      <ArrowRight size={ICON_SM} aria-hidden />
                    </Button>
                  )}
                </div>
              )}
            </div>

            {trade.tradeKind === 'case' && (
              <CaseSourceReference key={trade.id} trade={trade} sourceTrade={sourceTrade} />
            )}

            <section className="dv-comments" aria-label="复盘追记">
              <div className="dv-comments-header">
                {commentItems.length > 0 && <h2 className="dv-comments-title">复盘追记 · {commentItems.length}</h2>}
                <Button
                  ref={commentToggleRef}
                  variant="ghost"
                  size="sm"
                  className="dv-comment-toggle"
                  aria-expanded={commentOpen}
                  aria-controls={commentOpen ? 'detail-comment-composer' : undefined}
                  onClick={() => setCommentOpen(open => !open)}
                >
                  {commentOpen ? <X size={ICON_SM} aria-hidden /> : <Plus size={ICON_SM} aria-hidden />}
                  {commentOpen ? '收起输入框' : comment ? '继续写追记' : '添加追记'}
                </Button>
              </div>
              {commentItems.length > 0 && (
                <ul className="dv-feed dv-comment-feed">
                  {commentItems.map(({ event, node }) => (
                    <FeedItem
                      key={event.id}
                      kind={event.kind}
                      deletable
                      onDelete={event.commentId ? () => {
                        removeComment(trade.id, event.commentId!)
                        toast('复盘追记已删除', { tone: 'success' })
                      } : undefined}
                    >
                      {node}
                    </FeedItem>
                  ))}
                </ul>
              )}
              {commentOpen && <div className="dv-comment" id="detail-comment-composer">
                <UserAvatar className="dv-comment-avatar" />
                <div className={`dv-comment-box${comment.trim() ? ' has-value' : ''}`}>
                  <textarea
                    ref={commentRef}
                    className="dv-comment-input"
                    aria-label="补充追记"
                    placeholder="补记后来观察到的变化…"
                    value={comment}
                    onChange={(event) => {
                      setComment(event.target.value)
                      adjustCommentHeight()
                    }}
                    onKeyDown={(event) => {
                      if (isComposingKey(event.nativeEvent)) return
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        closeComment()
                      }
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault()
                        sendComment()
                      }
                    }}
                    rows={1}
                  />
                  <div className="dv-comment-bar">
                    <Tooltip content="保存追记" label="保存追记">
                      <button
                        type="button"
                        className="dv-comment-send"
                        disabled={!comment.trim()}
                        onClick={sendComment}
                        aria-label="保存追记"
                      >
                        <Send size={ICON_SM} />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              </div>}
            </section>

            {activities.system.length > 0 && (
              <section className="dv-system-activity">
                <button
                  type="button"
                  className="dv-activity-toggle"
                  aria-expanded={activityOpen}
                  onClick={() => setActivityOpen((open) => !open)}
                >
                  <span>活动记录 · {activities.system.length}</span>
                  <DisclosureIcon kind="menu" size={ICON_SM} />
                </button>
                {activityOpen && (
                  <div className="dv-activity-panel">
                    {feedHiddenCount > 0 && (
                      <button type="button" className="dv-feed-more" onClick={() => setFeedExpanded(true)}>
                        展开更早的 {feedHiddenCount} 条
                      </button>
                    )}
                    <ul className="dv-feed">
                      {systemFeedItems.map(({ event, node }) => (
                        <FeedItem key={event.id} kind={event.kind}>{node}</FeedItem>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}
          </div>
      )}
      properties={(
        <>
          <Section title="属性">
            <Menu
              value={trade.status}
              onSelect={(v) =>
                transitionTradeStatus(trade, v as TradeStatus, {
                  setStatus,
                  requestTradeOpen,
                  requestTradeClose,
                  toast,
                })
              }
              options={STATUS_OPTS.map((s) => ({
                value: s,
                label: STATUS_META[s].label,
                icon: <StatusIcon status={s} size={ICON_MD} />,
              }))}
              trigger={
                <PropTrigger label="状态">
                  <StatusIcon key={trade.id} status={trade.status} size={ICON_MD} />
                  <span>{STATUS_META[trade.status].label}</span>
                </PropTrigger>
              }
            />
            <Menu
              value={trade.conviction}
              onSelect={(v) => setConviction(trade.id, v as Conviction)}
              options={CONV_OPTS.map((c) => ({
                value: c,
                label: CONVICTION_META[c].label,
                icon: <ConvictionIcon conviction={c} size={ICON_MD} />,
              }))}
              trigger={
                <PropTrigger label="信心度">
                  <ConvictionIcon conviction={trade.conviction} size={ICON_MD} />
                  <span>{CONVICTION_META[trade.conviction].label}</span>
                </PropTrigger>
              }
            />
            <Menu
              value={trade.side}
              onSelect={(v) => commitTradeResultEdit({
                kind: 'execution',
                patch: { side: v as TradeSide },
              })}
              options={[
                { value: 'long', label: '做多' },
                { value: 'short', label: '做空' },
              ]}
              trigger={
                <PropTrigger label="方向">
                  <span className={`dv-prop-chip is-side is-${trade.side}`}>
                    {trade.side === 'long' ? '做多' : '做空'}
                  </span>
                </PropTrigger>
              }
            />
            <Menu
              value={resolveTimeframe(trade.timeframe)}
              onSelect={(v) =>
                updateTradeData(trade.id, {
                  timeframe: resolveTimeframe(v),
                })
              }
              options={TIMEFRAME_PRESETS.map((preset) => ({
                value: preset,
                label: preset,
              }))}
              trigger={
                <PropTrigger label="波段级别">
                  <span
                    className={
                      'dv-prop-chip is-timeframe is-' +
                      getTimeframeTone(resolveTimeframe(trade.timeframe))
                    }
                  >
                    {resolveTimeframe(trade.timeframe)}
                  </span>
                </PropTrigger>
              }
            />
            <Menu
              value={trade.strategyId}
              onSelect={(v) => {
                if (v === '__manage_strategies__') {
                  navigate('/settings/strategies')
                  return
                }
                setStrategy(trade.id, v)
              }}
              options={[
                ...strategies.map(strategySelectOption),
                { type: 'separator' },
                { value: '__manage_strategies__', label: '管理策略…' },
              ]}
              trigger={
                <PropTrigger label="策略">
                  <StrategyLabel strategyId={trade.strategyId} strategies={strategies} />
                </PropTrigger>
              }
            />
            <Menu
              value={trade.tradeKind}
              onSelect={(v) => transitionTradeKind(trade.id, v as TradeKind)}
              options={(trade.tradeKind === 'backtest' ? ['backtest' as const] : KIND_OPTS).map((k) => ({
                value: k,
                label: TRADE_KIND_META[k].label,
              }))}
              trigger={
                <PropTrigger label="类型">
                  <span className="dv-prop-chip is-neutral">
                    {TRADE_KIND_META[trade.tradeKind].label}
                  </span>
                </PropTrigger>
              }
            />
            {trade.tradeKind === 'case' && (
              <>
                <Menu
                  value={trade.caseType ?? 'exemplar'}
                  onSelect={(v) => updateTradeData(trade.id, { caseType: v as CaseType })}
                  options={CASE_TYPE_OPTS.map((value) => ({
                    value,
                    label: CASE_TYPE_META[value].label,
                  }))}
                  trigger={
                    <PropTrigger label="案例类型">
                      <span className="dv-prop-chip is-category">
                        {CASE_TYPE_META[trade.caseType ?? 'exemplar'].label}
                      </span>
                    </PropTrigger>
                  }
                />
                <Menu
                  value={trade.masteryState ?? 'new'}
                  onSelect={(v) => updateCaseMastery(v as MasteryState)}
                  options={MASTERY_OPTS.map((value) => ({
                    value,
                    label: MASTERY_STATE_META[value].label,
                  }))}
                  trigger={
                    <PropTrigger label="掌握状态">
                      <span className="dv-prop-chip is-neutral">
                        {MASTERY_STATE_META[trade.masteryState ?? 'new'].label}
                      </span>
                    </PropTrigger>
                  }
                />
              </>
            )}
            {trade.status === 'missed' && (
              <Menu
                value={trade.missReason ?? 'other'}
                onSelect={(v) => updateTradeData(trade.id, { missReason: v as MissReason })}
                options={MISS_OPTS.map((r) => ({
                  value: r,
                  label: MISS_REASON_META[r].label,
                }))}
                trigger={
                  <PropTrigger label="错过原因">
                    <span className="dv-prop-chip is-neutral">
                      {MISS_REASON_META[trade.missReason ?? 'other'].label}
                    </span>
                  </PropTrigger>
                }
              />
            )}
          </Section>

          <Section title="交易数据">
            {trade.tradeKind === 'live' && trade.status === 'planned' && !trade.openingRisk?.confirmedAt && (
              <>
                <EditableDataRow
                  label="计划风险" value={trade.openingRisk?.amountUsd ?? null} nullable inputType="number"
                  format={(value) => value === null && defaultRiskUsd !== undefined
                    ? `沿用 ${formatRiskUsd(defaultRiskUsd)}` : formatRiskUsd(value as number | null)}
                  onSave={(value) => saveOpeningRisk(value as number | null)}
                  masked={privacyMode}
                />
                {plannedRiskUsd !== undefined && (
                  <EditableDataRow
                    label="止损风险估算" value={trade.openingRisk?.stopRiskUsd ?? null} nullable inputType="number"
                    format={(value) => value == null ? formatRiskUsd(estimateInitialStopRiskUsd(trade) ?? null) : formatRiskUsd(value as number)}
                    onSave={(value) => saveOpeningRisk(plannedRiskUsd, value as number | null)}
                    masked={privacyMode}
                  />
                )}
                {plannedRiskUsd !== undefined && trade.entry !== 0 && trade.stopLoss != null && trade.size > 0 && (
                  <EditableDataRow label="每手每价位 USD" value={trade.openingRisk?.usdPerPriceUnit ?? null}
                    nullable inputType="number" format={(value) => value == null ? '可用于估算' : String(value)}
                    onSave={(value) => {
                      if (value === null || (typeof value === 'number' && Number.isFinite(value) && value > 0)) {
                        saveOpeningRisk(plannedRiskUsd, null, value)
                      } else toast('请填写券商合约规格里的正数', { tone: 'error' })
                    }} />
                )}
              </>
            )}
            {trade.openingRisk?.confirmedAt && <DataRow label="开仓时计划风险" value={formatRiskUsd(trade.openingRisk.amountUsd)} />}
            <EditableDataRow
              label="仓位"
              value={trade.size}
              format={String}
              inputType="number"
              onSave={(v) => commitTradeResultEdit({
                kind: 'execution',
                patch: { size: v as number },
              })}
            />
            <EditableDataRow
              label="初始止损距离"
              inputUnit="ticks"
              value={distance.value}
              format={v => v == null ? '—' : `${v} ticks`}
              inputType="number"
              step="1"
              nullable
              onSave={(v) => {
                if (v != null && (!Number.isSafeInteger(v) || v < 0)) {
                  toast('请输入非负整数 Ticks', { tone: 'warning' })
                  return
                }
                updateTradeData(trade.id, { [distance.field]: v == null ? null : storedStopDistance(trade.symbol, v) })
              }}
            />
            <EditableDataRow
              label="止损价"
              value={trade.stopLoss ?? null}
              format={(v) => (v == null ? '—' : fmtPrice(v))}
              inputType="number"
              nullable
              onSave={(v) => commitTradeResultEdit({
                kind: 'execution',
                patch: { stopLoss: v as number | null },
              })}
            />
            <EditableDataRow
              label={trade.settlement ? '净盈亏' : '盈亏'}
              value={trade.pnl}
              format={(v) =>
                trade.status === 'planned' || trade.status === 'open'
                  ? '—'
                  : formatTradeCashPnl({ ...trade, pnl: v as number }, profile.legacyCashCurrencyAssumption, privacyMode)
              }
              inputType="number"
              nullable
              color={privacyMode || trade.pnl == null ? undefined : `var(--result-${tradeMetricTone(trade.status, trade.pnl)})`}
              masked={privacyMode}
              onSave={(v) => commitTradeResultEdit({
                kind: 'result',
                source: 'pnl',
                value: v as number | null,
              })}
            />
            {resultRFromOpeningRisk(trade, trade.pnl) !== null ? (
              <DataRow label="R 倍数" value={fmtR(trade.rMultiple)} />
            ) : <EditableDataRow
              label="R 倍数"
              value={trade.rMultiple}
              format={(v) =>
                trade.status === 'planned' || trade.status === 'open'
                  ? '—'
                  : fmtR(v as number)
              }
              inputType="number"
              step="0.1"
              nullable
              color={trade.rMultiple == null ? undefined : `var(--result-${tradeMetricTone(trade.status, trade.rMultiple)})`}
              onSave={(v) => commitTradeResultEdit({
                kind: 'result',
                source: 'r',
                value: v as number | null,
              })}
            />}
            {trade.settlement && (
              <>
                <DataRow label="开平仓佣金" value={trade.settlement.commission === null
                  ? '未提供' : fmtMoney(trade.settlement.commission, trade.settlement.currency, privacyMode).replace(/^\+/, '')} />
                <Button type="button" size="sm" onClick={() => setSettlementTradeId(trade.id)}>成交明细<ChevronRight size={ICON_SM} aria-hidden /></Button>
              </>
            )}
          </Section>

          <Section title="补充信息">
            {supplementaryProperties.map((item) => (
              <div key={item.id} className="dv-supplementary-field">{item.control}</div>
            ))}
          </Section>

          <Section title="时间" defaultOpen={focusField === 'closedAt'}>
            <EditableDateRow
              label="开仓"
              value={trade.openedAt}
              onSave={(v) => {
                const project = useStore.getState().backtestProjects.find(item => item.id === trade.backtestProjectId)
                if (trade.tradeKind === 'backtest' && project && v.slice(0, 10) < project.startedAt) { toast('历史日期不能早于项目开始日期'); return }
                updateTradeData(trade.id, { openedAt: v })
              }}
            />
            {isTerminal(trade.status) ? (
              <EditableDateRow
                label="平仓"
                value={trade.closedAt ?? ''}
                autoEdit={focusField === 'closedAt'}
                onSave={(v) => requestTradeDataUpdate({ closedAt: v })}
              />
            ) : (
              <DataRow label="平仓" value="—" />
            )}
            {isTerminal(trade.status) && trade.tradeKind !== 'case' && performanceDateState ? (
              <DataRow label="绩效日期状态" value={performanceDateState} />
            ) : null}
            {trade.tradeKind === 'case' && trade.masteryState !== 'mastered' && trade.nextReviewAt && (
              <EditableDateRow
                label="下次复看"
                value={trade.nextReviewAt}
                onSave={(value) => updateTradeData(trade.id, { nextReviewAt: value })}
              />
            )}
          </Section>

          <Section title={`标签${trade.tags.length ? ` · ${trade.tags.length}` : ''}`} defaultOpen={false}>
            <TagEditor
              tags={trade.tags}
              suggestions={tagPresets}
              presets={tagPresets}
              onAdd={(tag) => addTag(trade.id, tag)}
              onRemove={(tag) => removeTag(trade.id, tag)}
            />
          </Section>

          <Section title={`错误 / 违规${trade.mistakeTags.length ? ` · ${trade.mistakeTags.length}` : ''}`} defaultOpen={false}>
            <TagEditor
              tone="diagnostic"
              tags={trade.mistakeTags}
              suggestions={mistakeTagPresets}
              presets={mistakeTagPresets}
              onAdd={(tag) => addTag(trade.id, tag, 'mistake')}
              onRemove={(tag) =>
                updateTradeData(trade.id, {
                  mistakeTags: trade.mistakeTags.filter((t) => t !== tag),
                })
              }
            />
          </Section>


        </>
      )}
      />
      {settlementTradeId === trade.id && (
        <TradeSettlementDialog trade={trade} masked={privacyMode} onClose={() => setSettlementTradeId(null)} />
      )}
      {decisionImageCaseId === trade.id && (
        <CaseDecisionImageModal
          key={trade.id}
          trade={trade}
          onClose={() => setDecisionImageCaseId(null)}
          onSave={(decisionImageId) => {
            updateTradeData(trade.id, { decisionImageId })
            setDecisionImageCaseId(null)
            toast(decisionImageId ? '已设置先判断图' : '已取消截图标记', { tone: 'success' })
          }}
        />
      )}
    </>
  )
}

function Section({
  title,
  children,
  defaultOpen = true,
}: {
  title: string
  children: React.ReactNode
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={"dv-section" + (open ? " is-open" : "")}>
      <button className="dv-section-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>{title}</span>
        <DisclosureIcon size={ICON_SM} className="dv-section-chev" />
      </button>
      {open && <div className="dv-section-body">{children}</div>}
    </div>
  )
}

function PropTrigger({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <button type="button" className="dv-prop-row">
      <span className="dv-prop-label">{label}</span>
      <span className="dv-prop-value">{children}</span>
    </button>
  )
}

function EditableDataRow({
  label,
  value,
  format,
  inputType = 'text',
  inputUnit,
  step,
  nullable,
  color,
  masked = false,
  onSave,
}: {
  label: string
  value: number | null
  format: (v: number | null) => string
  inputUnit?: string
  inputType?: 'number' | 'text'
  step?: string
  nullable?: boolean
  color?: string
  masked?: boolean
  onSave: (v: number | null) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (masked) setEditing(false)
    else if (editing) inputRef.current?.focus()
  }, [editing, masked])

  const [invalid, setInvalid] = useState(false)
  const startEdit = () => {
    if (masked) return
    setInvalid(false)
    setDraft(value == null ? '' : String(value))
    setEditing(true)
  }

  const commit = () => {
    const empty = draft.trim() === ''
    if (inputRef.current?.validity.badInput || (empty ? !nullable : !Number.isFinite(Number(draft)))) {
      setInvalid(true)
      return
    }
    setEditing(false)
    if (empty) {
      if (value !== null) onSave(null)
      return
    }
    const num = Number(draft)
    if (num !== value) onSave(num)
  }

  if (editing && !masked) {
    return (
      <div className="dv-datarow dv-datarow-edit">
        <span className="dv-datarow-label">{inputUnit ? `${label}（${inputUnit}）` : label}</span>
        <input
          ref={inputRef}
          className="dv-datarow-input"
          aria-label={inputUnit ? `${label}（${inputUnit}）` : label}
          type={inputType}
          step={step}
          value={draft}
          aria-invalid={invalid}
          onChange={(e) => { setInvalid(false); setDraft(e.target.value) }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (isComposingKey(e.nativeEvent)) return
            if (e.key === 'Enter') commit()
            if (e.key === 'Escape') {
              e.stopPropagation()
              setEditing(false)
            }
          }}
        />
        {invalid && <span className="dv-number-error" role="alert">数字无效，未保存。按 Esc 还原</span>}
      </div>
    )
  }

  return masked ? (
    <Tooltip asChild content="直播模式下已隐藏盈亏金额" label="直播模式下已隐藏盈亏金额">
      <button
        className="dv-datarow dv-datarow-btn"
        onClick={startEdit}
        type="button"
        aria-disabled
      >
        <span className="dv-datarow-label">{label}</span>
        <span className="dv-datarow-value" style={color ? { color } : undefined}>
          {format(value)}
        </span>
      </button>
    </Tooltip>
  ) : (
    <button
      className="dv-datarow dv-datarow-btn"
      onClick={startEdit}
      type="button"
    >
      <span className="dv-datarow-label">{label}</span>
      <span className="dv-datarow-value" style={color ? { color } : undefined}>
        {format(value)}
      </span>
    </button>
  )
}

function EditableDateRow({
  label,
  value,
  onSave,
  autoEdit = false,
}: {
  label: string
  value: string
  onSave: (v: string) => void
  autoEdit?: boolean
}) {
  const [editing, setEditing] = useState(autoEdit)
  const [draft, setDraft] = useState(value.slice(0, 10))
  if (editing) {
    return (
      <div className="dv-datarow dv-datarow-edit">
        <span className="dv-datarow-label">{label}</span>
        <DatePicker
          className="dv-date-picker"
          ariaLabel={label}
          value={draft}
          autoFocus
          autoOpen
          onOpenChange={(open) => {
            if (!open) setEditing(false)
          }}
          onValueChange={(next) => {
            setDraft(next)
            if (next && next !== value.slice(0, 10)) onSave(next)
            setEditing(false)
          }}
        />
      </div>
    )
  }

  return (
    <button className="dv-datarow dv-datarow-btn" onClick={() => setEditing(true)} type="button">
      <span className="dv-datarow-label">{label}</span>
      <span className="dv-datarow-value">{fmtDate(value)}</span>
    </button>
  )
}

function DataRow({
  label,
  value,
  color,
}: {
  label: string
  value: string
  color?: string
}) {
  return (
    <div className="dv-datarow">
      <span className="dv-datarow-label">{label}</span>
      <span className="dv-datarow-value" style={color ? { color } : undefined}>
        {value}
      </span>
    </div>
  )
}


function renderActivity(
  event: DisplayActivityEvent,
  strategies: Strategy[],
  tradeKind: TradeKind,
): React.ReactNode {
  const time = fmtDateTime(event.timestamp)
  switch (event.kind) {
    case 'create':
      return (
        <>
          你 <b>创建</b>了{tradeKind === 'case' ? '这个案例' : '这笔交易'} · {fmtDate(event.timestamp)}
        </>
      )
    case 'status':
      return (
        <>
          你将状态改为 <b>{STATUS_META[event.status!].label}</b> · {time}
        </>
      )
    case 'strategy':
      return (
        <>
          你将策略改为 <b>{getStrategyName(strategies, event.strategyId)}</b> · {time}
        </>
      )
    case 'tag':
      return event.tagAction === 'remove' ? (
        <>
          你移除了标签 <b>{event.tag}</b> · {time}
        </>
      ) : (
        <>
          你添加了标签 <b>{event.tag}</b> · {time}
        </>
      )
    case 'comment':
      return (
        <>
          你补充了 <b>复盘追记</b>：{event.text} · {time}
        </>
      )
    case 'note': {
      const edits = event.noteEditCount ?? 1
      return (
        <>
          你 <b>更新了复盘笔记</b>
          {edits > 1 ? `（${edits} 次）` : ''} · {time}
        </>
      )
    }
    case 'tradeKind': {
      const fromLabel = event.fromTradeKind ? TRADE_KIND_META[event.fromTradeKind]?.label : ''
      const toLabel = event.toTradeKind ? TRADE_KIND_META[event.toTradeKind]?.label : ''
      return (
        <>
          你将类型从 <b>{fromLabel}</b> 改为 <b>{toLabel}</b> · {time}
        </>
      )
    }
    default:
      return null
  }
}

function FeedItem({
  kind,
  children,
  deletable,
  onDelete,
}: {
  kind: ActivityKind
  children: React.ReactNode
  deletable?: boolean
  onDelete?: () => void
}) {
  const [deleteOpen, setDeleteOpen] = useState(false)
  const handleContextMenu = (e: React.MouseEvent) => {
    if (e.target instanceof Element && e.target.closest('img')) return
    if (!deletable || !onDelete) return
    e.preventDefault()
    setDeleteOpen(true)
  }

  return (
    <>
      <li
        className={'dv-feed-item' + (deletable ? ' dv-feed-item-deletable' : '')}
        onContextMenu={handleContextMenu}
      >
        <span className={'dv-feed-dot dv-feed-dot-' + kind} />
        <span className="dv-feed-text">{children}</span>
        {deletable && onDelete && (
          <Tooltip content="删除追记" label="删除追记">
            <button
              type="button"
              className="dv-feed-delete"
              aria-label="删除追记"
              onClick={() => setDeleteOpen(true)}
            >
              <X size={ICON_SM} />
            </button>
          </Tooltip>
        )}
      </li>
      {deleteOpen && onDelete ? (
        <ModalShell
          title="删除这条复盘追记？"
          description="删除后无法恢复。"
          size="compact"
          onClose={() => setDeleteOpen(false)}
          footer={(
            <>
              <Button
                type="button"
                size="lg" variant="bordered"
                data-autofocus
                onClick={() => setDeleteOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="lg" variant="danger-solid"
                onClick={() => {
                  setDeleteOpen(false)
                  onDelete()
                }}
              >
                删除追记
              </Button>
            </>
          )}
        />
      ) : null}
    </>
  )
}
