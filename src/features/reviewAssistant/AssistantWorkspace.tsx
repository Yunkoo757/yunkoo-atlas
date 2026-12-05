import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useMatch, useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowUp, Settings, SquarePen, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { IconButton } from '@/components/ui/IconButton'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { PopoverSurface } from '@/components/ui/PopoverSurface'
import { Select } from '@/components/ui/Select'
import { ModalShell, useModalShortcutScope } from '@/components/ui/ModalShell'
import type { Trade } from '@/data/trades'
import { formatWeeklyReviewRange, weekEndFor, weekStartFor } from '@/data/weeklyReviews'
import { useBusinessDateAnchor } from '@/hooks/useLocalDateKey'
import { ICON_SM } from '@/icons/iconSize'
import { shiftCalendarDay } from '@/lib/calendarDay'
import { fmtMoney, fmtR } from '@/lib/format'
import { isComposingKey } from '@/lib/keyboardComposition'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'
import { findTradeByRouteParam, relatedTradeDetailState, tradeDetailNavState, tradeDetailPath } from '@/lib/tradeRoute'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { getJournalBridge } from '@/storage/runtime'
import { getNoteDraft, noteDraftKey } from '@/storage/noteDrafts'
import { useStore } from '@/store/useStore'
import { useShortcutStore } from '@/store/shortcutStore'
import { AssistantEvidence } from './AssistantEvidence'
import { AssistantMark, type AssistantPhase } from './AssistantMark'
import { AssistantRecordList } from './AssistantRecordList'
import { AssistantReadinessPanel } from './AssistantReadinessPanel'
import { AssistantThread } from './AssistantThread'
import { AssistantWritePreview, type AssistantPreview } from './AssistantWritePreview'
import { RecordRepairDialog } from './RecordRepairDialog'
import { AutomaticRepairDialog } from './AutomaticRepairDialog'
import type { OandaOpeningOrder } from '@/lib/brokerReconciliation'
import { automaticRepairRows } from './automaticRepair'
import { repairRows, saveRecordRepairs, type RecordRepairRequest } from './recordRepair'
import { verifiedAutofill } from './verifiedAutofill'
import { previewRecordAction } from './commitRecordAction'
import { previewReviewAction } from './commitReviewAction'
import {
  DIAGNOSIS_EXCERPT_LIMIT, REVIEW_ACTION_LIMIT, REVIEW_ASSISTANT_SETTINGS_PATH, REVIEW_QUESTION_LIMIT,
  type ReviewAssistantSettings,
} from './contracts'
import { assistantScopeKey, buildAssistantContext, type AssistantScope } from './conversationEvidence'
import { resolveAssistantTarget } from './reviewTarget'
import { assistantPageScope } from './pageScope'
import { useAssistantConversation, type AssistantTurn } from './useAssistantConversation'
import { answerAssistantQuestion, STOP_LINE_REVIEW_QUESTION } from './groundedAnswers'
import { planAssistantQuestion } from './assistantQuestion'
import { WEEKLY_DIAGNOSIS_QUESTION, WEEKLY_READINESS_QUESTION } from './weeklyReviewQuestion'

export function AssistantWorkspace({ visible, onClose, onPhase }: {
  visible: boolean; onClose(): void; onPhase(phase: AssistantPhase): void
}) {
  const { currentTradingDayKey, tradingDayStartHour } = useBusinessDateAnchor()
  const location = useLocation()
  const navigate = useNavigate()
  const routeRef = useMatch('/trade/:id')?.params.id
  const trades = useStore(state => state.trades)
  const strategies = useStore(state => state.strategies)
  const strategyNames = useMemo(() => new Map(strategies.map(strategy => [strategy.id, strategy.name])), [strategies])
  const stageId = useStore(state => state.currentLiveStageId)
  const stages = useStore(state => state.liveStages)
  const symbolCatalog = useStore(state => state.symbolCatalog)
  const sessionId = useStore(state => state.librarySession)
  const currency = useStore(state => state.profile.legacyCashCurrencyAssumption)
  const masked = useStore(state => state.display.privacyMode)
  const hideClosed = useStore(state => state.display.hideClosed)
  const list = useShortcutStore(state => state.listContext)
  const current = findTradeByRouteParam(trades, routeRef)
  const selectedWeek = resolveAssistantTarget(location, useStore.getState(), currentTradingDayKey)
  const weekStart = weekStartFor(currentTradingDayKey)
  const week = { librarySession: sessionId, stageId, weekStart }
  const currentTrade = current && !current.deletedAt ? current : undefined
  const pageScope = useMemo(() => assistantPageScope({
    location, list, record: currentTrade ?? (routeRef ? { id: routeRef } : undefined),
    week: { librarySession: sessionId, stageId: selectedWeek.stageId, weekStart: selectedWeek.weekStart },
    today: currentTradingDayKey, hideClosed,
  }), [location, list, currentTrade, routeRef, sessionId, selectedWeek.stageId, selectedWeek.weekStart, currentTradingDayKey, hideClosed])
  const pageKey = pageScope.kind === 'week' ? `${location.pathname}:${assistantScopeKey(pageScope)}` : assistantScopeKey(pageScope)
  const [override, setOverride] = useState<{ pageKey: string; scope: AssistantScope } | null>(null)
  const scope = override?.pageKey === pageKey ? override.scope : pageScope
  const [evidence, setEvidence] = useState<{ trade: Trade; stopLineAt?: string | null } | null>(null)
  const [settings, setSettings] = useState<ReviewAssistantSettings | null>(null)
  const [settingsError, setSettingsError] = useState('')
  const [preview, setPreview] = useState<AssistantPreview | null>(null)
  const [repair, setRepair] = useState<{ request: RecordRepairRequest; trigger: HTMLElement | null; manual?: boolean } | null>(null)
  const [orderHistory, setOrderHistory] = useState<{ session: number; history: readonly OandaOpeningOrder[] } | null>(null)
  const [confirmNewChat, setConfirmNewChat] = useState(false)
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
  const newChatTrigger = useRef<HTMLButtonElement>(null)
  const previewTrigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const draftFieldId = useId()
  const criteriaFieldId = `${draftFieldId}-criteria`
  const api = getJournalBridge()?.reviewAssistant
  const activeKey = assistantScopeKey(scope)
  const { conversation, status, waiting, hasHistory, resetting, update, submit, cancel, retry, reset } =
    useAssistantConversation(activeKey)
  const chosen = conversation.chosen
  const draftTurn = draftOpen && chosen ? conversation.turns.find(turn => turn.id === chosen.turnId) : undefined
  const scopeTradeId = scope.kind === 'record' ? scope.tradeId : null
  const scopeTrade = scopeTradeId ? trades.find(trade => trade.id === scopeTradeId && !trade.deletedAt) : undefined
  const context = useMemo(() => buildAssistantContext(scope, trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames,
    conversation.includeExcerpt ? conversation.excerpt : ''),
  [scope, trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames, conversation.includeExcerpt, conversation.excerpt])

  useLayoutEffect(() => {
    setOverride(null)
  }, [pageKey])
  useLayoutEffect(() => {
    setEvidence(null)
    setDraftOpen(false)
    setPreview(null)
    setRepair(null)
    setConfirmNewChat(false)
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
  useEffect(() => {
    if (!visible) return
    if (evidence) evidenceHeader.current?.focus({ preventScroll: true })
    else if (draftTurn) draftBack.current?.focus({ preventScroll: true })
    else input.current?.focus({ preventScroll: true })
  }, [visible, evidence, draftTurn])
  useLayoutEffect(() => {
    if (visible && !evidence && !draftTurn && threadScroll.current) threadScroll.current.scrollTop = positions.current[activeKey] ?? 0
  }, [activeKey, evidence, draftTurn, visible])

  if (!visible) return null

  const options = new Map<string, { scope: AssistantScope; label: string }>()
  const add = (option: AssistantScope, label: string) => options.set(assistantScopeKey(option), { scope: option, label })
  if (pageScope.kind === 'workbench') add(pageScope, pageScope.label)
  add({ kind: 'week', mode: 'weekly-trades', target: week, symbol: '' }, '本周实盘')
  add({ kind: 'week', mode: 'weekly-trades', target: { ...week, weekStart: shiftCalendarDay(weekStart, -7) }, symbol: '' }, '上周实盘')
  add({ kind: 'week', mode: 'loss-reentry', target: week, symbol: '' }, '本周连亏重进')
  if (selectedWeek.weekStart !== weekStart || selectedWeek.stageId !== stageId) {
    add({ kind: 'week', mode: 'weekly-trades', target: selectedWeek, symbol: '' }, '当前周复盘')
  }
  if (currentTrade) add({ kind: 'record', tradeId: currentTrade.id, librarySession: sessionId }, `${currentTrade.ref} · ${currentTrade.symbol}`)
  const symbolsFor = (target: typeof week) => {
    const start = shiftCalendarDay(target.weekStart, -1)
    const end = shiftCalendarDay(weekEndFor(target.weekStart), 1)
    return [...new Set(trades.filter(trade =>
      trade.tradeKind === 'live' && trade.liveStageId === target.stageId && !trade.deletedAt && trade.symbol.trim() &&
      (trade.closedTradingDayKey ?? trade.closedAt?.slice(0, 10) ?? trade.openedAt.slice(0, 10)) >= start &&
      trade.openedAt.slice(0, 10) <= end).map(trade => trade.symbol))].sort()
  }
  const symbols = scope.kind === 'week' ? symbolsFor(scope.target) : []
  // The symbol acts as a secondary filter and does not invent another primary scope option.
  const primaryScope = scope.kind === 'week' ? { ...scope, symbol: '' } : scope
  const primaryKey = assistantScopeKey(primaryScope)
  if (!options.has(primaryKey)) add(primaryScope,
    scope.kind === 'record' ? scopeTrade ? `${scopeTrade.ref} · ${scopeTrade.symbol}` : '已选交易'
      : scope.kind === 'week' ? formatWeeklyReviewRange(scope.target.weekStart) : scope.label)
  const scopeLabel = scope.kind === 'week'
    ? `${scope.target.weekStart.slice(0, 4)}年 · ${formatWeeklyReviewRange(scope.target.weekStart)} · ${stages.find(stage => stage.id === scope.target.stageId)?.name ?? '实盘'}`
    : scope.kind === 'workbench'
      ? context ? `当前筛选 · ${context.eligibleCount} ${scope.mode === 'cases' ? '个案例' : '条记录'}` : '正在读取当前筛选'
      : scopeTrade ? `${scopeTrade.ref} · ${scopeTrade.tradeKind === 'case' ? '案例' : '交易'}` : '当前记录已不可用'
  const isWaiting = status?.kind === 'waiting'
  const canThink = Boolean(api && settings?.configured && settings.encryptionAvailable)
  const canAsk = Boolean(context)
  const openSettings = () => { onClose(); navigate(REVIEW_ASSISTANT_SETTINGS_PATH) }
  const clearTransient = () => { setEvidence(null); setDraftOpen(false); setRepair(null); setPreviewError(''); setSendError(''); setAutofillError('') }
  const startNewChat = () => {
    reset()
    clearTransient()
    setConfirmNewChat(false)
    setExpandedEvidence(new Set())
    positions.current = {}
    if (threadScroll.current) threadScroll.current.scrollTop = 0
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
  }
  const selectScope = (next: AssistantScope) => {
    setEvidence(null)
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
  const send = async () => {
    if (!waiting && !resetting && !applyingRef.current && canAsk && context) {
      setPreviewError('')
      setSendError('')
      setAutofillError('')
      const plan = planAssistantQuestion({ question: conversation.input, scope, currentWeek: week, symbolCatalog, symbolsFor, strategies,
        currentRecordSymbol: scopeTrade?.symbol,
        workbenchSymbols: context.auditedTrades?.map(trade => trade.symbol),
        findRecord: ref => trades.find(trade => !trade.deletedAt && trade.ref.toUpperCase() === ref.toUpperCase()),
        previous: conversation.turns.at(-1)?.plan, openedRef: conversation.followUpRef })
      const { scope: effectiveScope, topic } = plan
      const excerpt = effectiveScope.kind === 'record' && scope.kind === 'record' && effectiveScope.tradeId === scope.tradeId &&
        conversation.includeExcerpt ? conversation.excerpt : ''
      const requestContext = buildAssistantContext(effectiveScope, trades, currentTradingDayKey, tradingDayStartHour, currency, strategyNames, excerpt, plan)
      if (!requestContext) return
      const readinessFilter = topic.kind === 'diagnosis' ? 'all' : topic.kind === 'readiness' ? topic.filter : undefined
      const local = answerAssistantQuestion(requestContext, plan, canThink)
      if (!local && !canThink) {
        setSendError(settingsError || (settings?.configured ? '当前系统安全存储暂不可用。' : '连接 DeepSeek 后可以分析这类问题。'))
        return
      }
      const subScope = [...plan.facets.strategyIds.map(id => strategyNames.get(id) ?? id), ...plan.facets.sessions]
      const scopeHint = effectiveScope.kind === 'workbench'
        ? [effectiveScope.label, ...(plan.workbenchWeek ? [formatWeeklyReviewRange(plan.workbenchWeek)] : []),
          ...subScope, ...plan.symbols].join(' · ')
        : assistantScopeKey(effectiveScope) !== activeKey || plan.symbols.length > 1 || subScope.length
        ? effectiveScope.kind === 'week'
          ? [formatWeeklyReviewRange(effectiveScope.target.weekStart), ...subScope, ...plan.symbols].join(' · ')
          : requestContext.records[0]?.displayRef
        : undefined
      const repairs = verifiedAutofill(plan, requestContext, { librarySession: sessionId, trades, strategies,
        orders: orderHistory?.session === sessionId ? orderHistory.history : [], startHour: tradingDayStartHour })
      if (repairs.length) {
        applyingRef.current = true
        setApplying(true)
        try {
          const saved = await saveRecordRepairs(repairs)
          const state = useStore.getState()
          if (state.librarySession !== sessionId) return
          const refreshedContext = buildAssistantContext(effectiveScope, state.trades, currentTradingDayKey, tradingDayStartHour,
            currency, strategyNames, excerpt, plan) ?? requestContext
          const response = topic.kind === 'repair' ? { blocks: [{
            title: '止损点数已登记', text: '依据已核对的开仓订单写入空白点数栏。',
            evidence: refreshedContext.records.filter(row => repairs.some(item => item.before.ref === row.displayRef)).map(row => row.ref),
          }], actions: [] } : answerAssistantQuestion(refreshedContext, plan, false)
          const receipt = saved.actionId ? { actionId: saved.actionId, librarySession: sessionId,
            rows: repairs.map(item => ({ ref: item.before.ref, value: item.changes[0].after, source: item.changes[0].source })) } : undefined
          submit(plan, refreshedContext, response ?? local, { scopeHint, readinessFilter, autofill: receipt })
        } catch (error) {
          setAutofillError(userFacingErrorMessage(error, '自动补录未完成，请重试。'))
        } finally {
          applyingRef.current = false
          setApplying(false)
        }
        return
      }
      submit(plan, requestContext, local, { scopeHint, readinessFilter })
      if (topic.kind === 'repair') {
        const manual = Boolean(topic.intent.field && topic.intent.value)
        const rows = manual ? repairRows(requestContext, plan.refs, true) : automaticRepairRows(requestContext, plan.refs)
        if (rows.length && (!manual || rows.length === 1)) {
          setRepair({ request: { librarySession: sessionId, rows, intent: topic.intent }, trigger: input.current, manual })
        }
      }
    }
  }
  const openOriginal = (trade: Trade) => {
    if (currentTrade?.id === trade.id) return
    const state = currentTrade ? relatedTradeDetailState(currentTrade.id, trade.id, location.state) :
      tradeDetailNavState({ pathname: location.pathname, search: location.search, anchorTradeId: trade.id })
    navigate(tradeDetailPath(trade), { state })
  }
  const openForReview = (trade: Trade) => {
    openOriginal(trade)
    onClose()
  }
  const startPreview = () => {
    if (!conversation.chosen) return
    setPreviewError('')
    try {
      const { draft, scope: destination } = conversation.chosen
      if (destination.kind === 'workbench') return
      setPreview(destination.kind === 'week'
        ? { kind: 'week', value: previewReviewAction(useStore.getState(), destination.target, draft) }
        : { kind: 'record', value: previewRecordAction(destination.librarySession, destination.tradeId, draft) })
    } catch (error) {
      setPreviewError(userFacingErrorMessage(error, '无法生成写入预览。'))
      const field = conversation.chosen.draft.action.trim() ? criteriaFieldId : draftFieldId
      document.getElementById(field)?.focus()
    }
  }
  const chooseDraft = (turn: AssistantTurn, index: number) => {
    const action = turn.answer.actions[index]
    if (!action || turn.plan.scope.kind === 'workbench') return
    setPreviewError('')
    update({ chosen: { turnId: turn.id, index, scope: turn.plan.scope,
      draft: { action: action.action, criteria: action.criteria } } })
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
    const text = conversation.excerpt || (scopeTrade
      ? stripNoteToPlainText(getNoteDraft(noteDraftKey('trade', scopeTrade.id)) ?? scopeTrade.note).slice(0, DIAGNOSIS_EXCERPT_LIMIT) : '')
    update({ includeExcerpt: include, excerpt: text })
  }
  const evidenceSummary = context?.summary
  const summary = evidenceSummary?.type === 'weekly-trades' ||
    (evidenceSummary?.type === 'workbench' && evidenceSummary.kind === 'journal') ? evidenceSummary : null
  const isCaseScope = scope.kind === 'record' ? scopeTrade?.tradeKind === 'case' : scope.kind === 'workbench' && scope.mode === 'cases'
  const promptExamples = scope.kind === 'record'
    ? isCaseScope ? ['这个案例的复盘资料还缺什么？', '这个案例有哪些已登记的判断依据？']
      : context?.records[0]?.prices?.actualStopDistance != null
      ? ['这笔实际止损多少点？', '这笔最值得核对的执行偏差是什么？']
      : ['这笔的净盈亏和佣金是多少？', '这笔最值得核对的执行偏差是什么？']
    : scope.kind === 'workbench'
      ? scope.mode === 'cases'
        ? ['当前范围有多少个案例？', '看看当前案例哪些复盘资料需要补齐。']
        : ['当前列表的胜率、净盈亏和平均 R 是多少？', '看看当前列表哪些复盘资料需要补齐。']
    : scope.mode === 'loss-reentry'
      ? [STOP_LINE_REVIEW_QUESTION, WEEKLY_READINESS_QUESTION]
      : [WEEKLY_DIAGNOSIS_QUESTION, WEEKLY_READINESS_QUESTION]
  const fillQuestion = (value: string) => {
    setSendError('')
    update({ input: value })
    input.current?.focus()
  }

  return <PopoverSurface id="atlas-review-assistant-workspace" kind="modal" className="assistant-workspace" role="region" labelledBy={panelId}
    onFocusCapture={() => setFocused(true)}
    onBlur={event => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setFocused(false)
    }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || preview || repair || confirmNewChat || event.defaultPrevented || isComposingKey(event.nativeEvent)) return
      if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return
      event.preventDefault()
      event.stopPropagation()
      if (evidence) setEvidence(null)
      else if (draftTurn) setDraftOpen(false)
      else onClose()
    }}>
    <header className="assistant-workspace-header">
      <div className="assistant-title">
        <AssistantMark phase={waiting ? 'thinking' : 'idle'} />
        <h2 id={panelId}>复盘助手</h2>
      </div>
      <div className="assistant-header-actions">
        <Button ref={newChatTrigger} variant="bordered" size="sm" disabled={resetting || applying}
          onClick={() => hasHistory ? setConfirmNewChat(true) : startNewChat()}>
          <SquarePen size={ICON_SM} aria-hidden />新对话
        </Button>
        <IconButton label="模型设置" onClick={openSettings}><Settings size={ICON_SM} aria-hidden /></IconButton>
        <IconButton label="关闭复盘助手" onClick={onClose}><X size={ICON_SM} aria-hidden /></IconButton>
      </div>
    </header>
    {evidence ? <div className="assistant-workspace-scroll" ref={evidenceHeader} tabIndex={-1}>
      <AssistantEvidence key={evidence.trade.id} trade={evidence.trade} masked={masked} stopLineAt={evidence.stopLineAt}
        scopeDisabled={waiting} strategyName={strategyNames.get(evidence.trade.strategyId)}
        onBack={() => setEvidence(null)} onOriginal={() => openOriginal(evidence.trade)}
        onRepair={trigger => setRepair({ request: { librarySession: sessionId, rows: [{ id: evidence.trade.id, gaps: [] }] }, trigger })}
        onScope={() => selectScope({ kind: 'record', tradeId: evidence.trade.id, librarySession: sessionId })} />
    </div> : draftTurn && chosen ? <>
      <div className="assistant-workspace-scroll">
        <section className="assistant-draft" aria-label="行动草稿">
          <header>
            <Button ref={draftBack} size="sm" onClick={() => setDraftOpen(false)}>
              <ArrowLeft size={ICON_SM} aria-hidden />返回问答
            </Button>
            <h3>行动草稿</h3>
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
        <div className="assistant-scope-controls">
          <Select ariaLabel="诊断范围" value={primaryKey} disabled={waiting || applying}
            options={[...options].map(([value, item]) => ({ value, label: item.label }))}
            onValueChange={value => { const next = options.get(value); if (next) selectScope(next.scope) }} />
          {scope.kind === 'week' && symbols.length > 0 &&
            <Select ariaLabel="品种范围" value={scope.symbol} disabled={waiting || applying}
              options={[{ value: '', label: '全部品种' }, ...symbols.map(symbol => ({ value: symbol, label: symbol }))]}
              onValueChange={value => selectScope({ ...scope, symbol: value })} />}
        </div>
        <p className="assistant-meta">{scopeLabel}</p>
      </section>
      <div className="assistant-workspace-scroll" key={activeKey} ref={threadScroll}
        onScroll={event => { positions.current[activeKey] = event.currentTarget.scrollTop }}>
        {conversation.turns.length === 0 && !isWaiting && <div className="assistant-intro">
          {summary && <dl className="assistant-overview" aria-label="范围内交易结果">
            <div><dt>净盈亏 USD</dt><dd>{fmtMoney(summary.usdNet, 'USD', masked)}</dd></div>
            <div><dt>平均 R</dt><dd>{fmtR(summary.averageR)}</dd></div>
            <div><dt>已平仓</dt><dd>{summary.closed} 笔</dd>
              {summary.missed > 0 && <small>{summary.missed} 笔错过</small>}</div>
          </dl>}
          {summary?.type === 'weekly-trades' && scope.kind === 'week' && scope.mode === 'loss-reentry' &&
            <p className="assistant-meta">{summary.reentry.fast} 次快速重进 · 停做线触发后 {summary.reentry.afterStop} 笔开仓</p>}
          <div className="assistant-examples" aria-label="推荐问题">
            {promptExamples.map(example => <Button key={example} variant="bordered" size="sm" disabled={waiting}
              onClick={() => fillQuestion(example)}>{example}</Button>)}
          </div>
          {context && context.records.length > 0 && <details open={expandedEvidence.has(activeKey)}
            onToggle={event => toggleEvidence(activeKey, event.currentTarget.open)}>
            <DisclosureSummary>{scope.kind === 'record' && isCaseScope ? '案例证据' : isCaseScope ? '范围内案例' : '范围内交易证据'}（{context.records.length}{context.eligibleCount > context.records.length ? `／${context.eligibleCount}` : ''}）</DisclosureSummary>
            <AssistantRecordList trades={Object.values(context.tradesByAlias)}
              onEvidence={trade => openEvidence(trade, context.records.find(row => row.displayRef === trade.ref)?.stopLineAt)} />
          </details>}
        </div>}
        <AssistantThread turns={conversation.turns} chosen={chosen} masked={masked}
          expandedEvidence={expandedEvidence} onToggleEvidence={toggleEvidence}
          pendingQuestion={status?.attempt.question}
          onQuestion={fillQuestion}
          onEvidence={openEvidence}
          onReviewTrade={openForReview}
          onRepair={(request, trigger) => setRepair({ request, trigger, manual: Boolean(request.intent?.value) })}
          onDraft={openDraft} />
        {status && status.kind !== 'cancelled' && status.attempt.readinessFilter &&
          <AssistantReadinessPanel context={status.attempt.context} filter={status.attempt.readinessFilter}
            open={expandedEvidence.has(`readiness:${status.attempt.request.id}`)}
            onToggle={open => toggleEvidence(`readiness:${status.attempt.request.id}`, open)}
            onTrade={openForReview} />}
      </div>
      <form className="assistant-composer" onSubmit={event => { event.preventDefault(); void send() }}>
        {sendError && <InlineStatus tone="neutral" compact title={sendError} action={<Button size="sm" onClick={openSettings}>模型设置</Button>} />}
        {applying && <InlineStatus tone="progress" compact title="正在补录有开仓证据的止损点数" />}
        {autofillError && <InlineStatus tone="error" compact title={autofillError} />}
        {context?.eligibleCount === 0 && <InlineStatus tone="neutral" compact
          title={scope.kind === 'workbench' ? '当前筛选没有匹配记录。' : '当前范围没有可用的交易证据。'} />}
        {!context && scope.kind !== 'workbench' && <InlineStatus tone="warning" compact title="这笔记录已不可用，请切换范围。" />}
        {status?.kind === 'waiting' && <InlineStatus tone="progress" compact title="DeepSeek 正在回答"
          action={<Button size="sm" variant="bordered" onClick={cancel}>取消请求</Button>} />}
        {status?.kind === 'error' && <InlineStatus tone="error" compact title={status.message}
          action={<Button size="sm" variant="bordered" onClick={retry}>重试</Button>} />}
        {status?.kind === 'cancelled' && <InlineStatus tone="neutral" compact title="已取消本次提问。"
          action={<Button size="sm" variant="bordered" onClick={retry}>重试</Button>} />}
        {conversation.followUpRef && <div className="assistant-follow-up">
          <span className="assistant-meta">追问依据 · {conversation.followUpRef}</span>
          <IconButton label="移除追问依据" size="sm" disabled={waiting}
            onClick={() => update({ followUpRef: undefined })}><X size={ICON_SM} aria-hidden /></IconButton>
        </div>}
        <div className="assistant-input-row">
          <textarea aria-label="输入复盘问题" placeholder={conversation.turns.length ? '继续追问…' : '输入你的复盘问题…'}
            ref={input} rows={2} value={conversation.input} maxLength={REVIEW_QUESTION_LIMIT} disabled={applying}
            onChange={event => { setSendError(''); setAutofillError(''); update({ input: event.target.value }) }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || isComposingKey(event.nativeEvent)) return
              event.preventDefault()
              void send()
            }} />
          <Button type="submit" variant="primary" className="assistant-send" aria-label="发送问题"
            disabled={!canAsk || waiting || resetting || applying || !conversation.input.trim()}>
            <ArrowUp size={ICON_SM} aria-hidden />发送
          </Button>
        </div>
        {scopeTrade && <details className="assistant-payload">
          <DisclosureSummary>本次发送的资料</DisclosureSummary>
          <p className="assistant-meta">发送所选记录的成交与风险摘要。</p>
          <label className="assistant-check">
            <input type="checkbox" checked={conversation.includeExcerpt} disabled={waiting}
              onChange={event => toggleExcerpt(event.target.checked)} />附带正文摘录
          </label>
          {conversation.includeExcerpt && <textarea aria-label="正文摘录" value={conversation.excerpt} rows={2}
            maxLength={DIAGNOSIS_EXCERPT_LIMIT} disabled={waiting} onChange={event => update({ excerpt: event.target.value })} />}
        </details>}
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
    {confirmNewChat && <ModalShell size="compact" title="清空历史并开始新对话？"
      description="将清空当前资料库中所有范围的助手对话、未发送内容和未写入的行动草稿。"
      initialFocusSelector="[data-assistant-keep-chat]" returnFocusTo={newChatTrigger.current}
      onClose={() => setConfirmNewChat(false)}
      footer={<>
        <Button variant="bordered" data-assistant-keep-chat="" onClick={() => setConfirmNewChat(false)}>返回对话</Button>
        <Button variant="danger" onClick={startNewChat}>清空并开始</Button>
      </>} />}
  </PopoverSurface>
}
