import { textToNoteHtml } from '@/lib/plainNote'
import { DurableStorePublishError } from '@/lib/committedPublish'
import { getProjectTrades, projectPath } from '@/lib/backtestProjects'
import { ICON_2XL, ICON_SM, ICON_XL, ICON_MD } from '@/icons/iconSize'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { Plus, X } from '@/icons/appIcons'
import { DisclosureIcon } from '@/icons/StateIcons'
import { strategySelectOption } from '@/components/StrategyIcon'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Select } from '@/components/ui/Select'
import { DatePicker } from '@/components/ui/DatePicker'
import { SymbolIcon } from '@/components/SymbolIcon'
import { currentLiveStageIdForWrite, useStore } from '@/store/useStore'
import {
  CASE_TYPE_META,
  TIMEFRAME_PRESETS,
  TRADE_KIND_META,
  DEFAULT_TIMEFRAME,
  resolveTimeframe,
  type CaseType,
  type Trade,
  type TradeKind,
  type TradeSide,
  type TradeStatus,
} from '@/data/trades'
import { collectSymbolOptions } from '@/lib/symbolIcons'
import {
  SESSION_PRESETS,
  getSessionSelectValue,
  normalizeSession,
} from '@/lib/tradeView'
import { getJournalViewState } from '@/lib/journalQuickViews'
import { tradeDetailNavState, tradeDetailPath } from '@/lib/tradeRoute'
import { composerDefaultsForWorkspace } from '@/lib/createRecordAction'
import { getNextTradeRef } from '@/lib/quickNoteRecordDraft'
import { defaultTradeKindForPath } from '@/lib/tradeKind'
import { applyCaseClassificationMutation } from '@/lib/reviewCaseClassification'
import { commitComposerTradeBatch } from '@/lib/tradeComposerCommit'
import { addDaysToCurrentTradingDay, getTradingDayKey } from '@/lib/periods'
import { trackPendingStorageOperation } from '@/storage/pendingOperations'
import { MAX_WEB_JOURNAL_ENTRY_BYTES } from '@/lib/webJournalArchiveContract'
import { toast } from '@/lib/toast'
import { revokeObjectUrlAfterExit } from '@/lib/objectUrl'
import { registerTradeComposerDraftGuard } from '@/lib/tradeComposerDraftGuard'
import { DialogSaveButton } from '@/components/ui/DialogSaveButton'
import { Button } from '@/components/ui/Button'
import { ModalShell } from '@/components/ui/ModalShell'
import { OverflowTooltip } from '@/components/ui/Tooltip'
import './TradeComposer.css'

const CASE_TYPES: CaseType[] = ['exemplar', 'mistake', 'ambiguous', 'missed']

interface UploadedImage {
  id: string
  file: File
  preview: string
}

function composerSnapshot(input: {
  symbol: string
  side: TradeSide
  timeframe: string
  session: string
  openedAt: string
  strategyId: string
  kind: TradeKind
  status: Extract<TradeStatus, 'planned' | 'missed'>
  entry: string
  size: string
  stopLoss: string
  backtestR: string
  quickText: string
  caseType: CaseType
  imageIds: string[]
}): string {
  return JSON.stringify(input)
}

function optionalNumber(value: string): number | null {
  if (!value.trim()) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function TradeComposer() {
  const navigate = useNavigate()
  const location = useLocation()
  const open = useStore((s) => s.composerOpen)
  const editing = useStore((s) => s.composerTrade)
  const group = useStore(s => s.composerGroup)
  const projectId = useStore(s => s.composerProjectId)
  const projects = useStore(s => s.backtestProjects)
  const project = projects.find(item => item.id === projectId)
  const requestedKind = useStore((s) => s.composerKind)
  const strategies = useStore((s) => s.strategies)
  const symbolCatalog = useStore((s) => s.symbolCatalog)
  const symbolIcons = useStore((s) => s.symbolIcons)
  const close = useStore((s) => s.closeComposer)
  const tradingDayStartHour = useStore((s) => s.display.tradingDayStartHour)

  const defaults = useMemo(() => composerDefaultsForWorkspace(location.pathname, location.search), [location.pathname, location.search])
  const symbolOptions = useMemo(
    () => collectSymbolOptions(symbolCatalog, [], [editing?.symbol ?? defaults.symbol ?? '']),
    [symbolCatalog, editing?.symbol, defaults.symbol],
  )
  const defaultSymbol = symbolOptions[0] ?? ''
  const [requestedMonth, setRequestedMonth] = useState<string | undefined>()

  const [symbol, setSymbol] = useState(defaultSymbol)
  const [side, setSide] = useState<TradeSide>('long')
  const [timeframe, setTimeframe] = useState<string>(DEFAULT_TIMEFRAME)
  const [session, setSession] = useState('')
  const [openedAt, setOpenedAt] = useState(() =>
    getTradingDayKey(new Date(), useStore.getState().display.tradingDayStartHour),
  )
  const [strategyId, setStrategyId] = useState('')
  const [kind, setKind] = useState<TradeKind>('live')
  const [status, setStatus] = useState<Extract<TradeStatus, 'planned' | 'missed'>>('planned')
  const [entry, setEntry] = useState('')
  const [size, setSize] = useState('')
  const [stopLoss, setStopLoss] = useState('')
  const [invalidNumber, setInvalidNumber] = useState<string | null>(null)
  const [backtestError, setBacktestError] = useState<{ field: 'date' | 'r'; message: string } | null>(null)
  const [backtestR, setBacktestR] = useState('')
  const [quickText, setQuickText] = useState('')
  const [showMore, setShowMore] = useState(false)
  const [caseType, setCaseType] = useState<CaseType>('exemplar')
  const [images, setImages] = useState<UploadedImage[]>([])
  const [isDragging, setIsDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false)
  const previewUrlsRef = useRef(new Set<string>())
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dropZoneRef = useRef<HTMLDivElement>(null)
  const submittingRef = useRef(false)
  const caseTypeDirtyRef = useRef(false)
  const baselineRef = useRef('')
  const defaultKind = defaultTradeKindForPath(location.pathname, location.search)
  const activeKind = editing?.tradeKind ?? kind
  const recordLabel = activeKind === 'backtest' ? '回测记录' : activeKind === 'case' ? '案例' : '交易'
  const isNew = !editing
  const isTradeQuickNew = isNew && activeKind !== 'case'
  const currentSnapshotRef = useRef('')
  currentSnapshotRef.current = composerSnapshot({
    symbol, side, timeframe, session, openedAt, strategyId, kind, status,
    entry, size, stopLoss, backtestR, quickText, caseType,
    imageIds: images.map((image) => image.id),
  })

  useEffect(() => {
    if (!open) return
    caseTypeDirtyRef.current = false
  }, [open])

  const initialized = useRef<{ tradeId?: string; projectId: string | null; kind: TradeKind | null; group: typeof group } | null>(null)
  useLayoutEffect(() => {
    if (!open) { initialized.current = null; return }
    const owner = initialized.current
    if (owner && owner.tradeId === editing?.id && owner.projectId === projectId && owner.kind === requestedKind && owner.group === group) return
    initialized.current = { tradeId: editing?.id, projectId, kind: requestedKind, group }
    const today = getTradingDayKey(new Date(), tradingDayStartHour)
    const month = !editing && !project && group?.month && group.month !== today.slice(0, 7) ? group.month : undefined
    setRequestedMonth(month)
    const nextSymbol = editing?.symbol ?? project?.symbol ?? defaults.symbol?.trim().toUpperCase() ?? defaultSymbol
    const nextSide = editing?.side ?? defaults.side ?? 'long'
    const nextTimeframe = resolveTimeframe(editing?.timeframe)
    const nextSession = editing ? getSessionSelectValue(editing) : ''
    const nextOpenedAt = editing?.openedAt.slice(0, 10) ?? (project ? getProjectTrades(useStore.getState().trades, project.id).at(-1)?.openedAt.slice(0, 10) ?? project.startedAt : month ? '' : today)
    const scopedStrategy = group?.strategyId ?? defaults.strategyId
    const matchingStrategy = strategies.find(item => item.id === scopedStrategy || encodeURIComponent(item.id) === scopedStrategy)
    const nextStrategyId = editing?.strategyId ?? project?.defaultStrategyId ?? matchingStrategy?.id ?? strategies[0]?.id ?? ''
    const nextKind = editing?.tradeKind ?? requestedKind ?? defaultKind
    const nextStatus = editing ? (editing.status === 'missed' ? 'missed' : 'planned') : group?.status ?? defaults.status
    const nextEntry = editing?.entry ? String(editing.entry) : ''
    const nextSize = editing?.size ? String(editing.size) : ''
    const nextStopLoss = editing?.stopLoss != null ? String(editing.stopLoss) : ''
    const nextCaseType = editing?.caseType ?? (!editing && nextKind === 'case' ? (nextStatus === 'missed' ? 'missed' : defaults.caseType) : undefined) ??
      (editing?.status === 'missed'
        ? 'missed'
        : editing?.reviewCategory === 'mistake'
          ? 'mistake'
          : editing?.reviewCategory === 'ambiguous'
            ? 'ambiguous'
            : 'exemplar')
    setSymbol(nextSymbol)
    setSide(nextSide)
    setTimeframe(nextTimeframe)
    setSession(nextSession)
    setOpenedAt(nextOpenedAt)
    setStrategyId(nextStrategyId)
    setKind(nextKind)
    setStatus(nextStatus)
    setEntry(nextEntry)
    setSize(nextSize)
    setStopLoss(nextStopLoss)
    setInvalidNumber(null)
    setBacktestError(null)
    setBacktestR(editing?.rMultiple != null ? String(editing.rMultiple) : '')
    setQuickText('')
    setShowMore(Boolean(editing) || (nextKind !== 'backtest' && nextStatus === 'missed') || (nextKind === 'case' && nextCaseType !== 'exemplar'))
    setCaseType(nextCaseType)
    setDiscardConfirmOpen(false)
    baselineRef.current = composerSnapshot({
      symbol: nextSymbol,
      side: nextSide,
      timeframe: nextTimeframe,
      session: nextSession,
      openedAt: nextOpenedAt,
      strategyId: nextStrategyId,
      kind: nextKind,
      status: nextStatus,
      entry: nextEntry,
      size: nextSize,
      stopLoss: nextStopLoss,
      backtestR: editing?.rMultiple != null ? String(editing.rMultiple) : '',
      quickText: '',
      caseType: nextCaseType,
      imageIds: [],
    })
  }, [open, editing, strategies, defaultSymbol, tradingDayStartHour, projectId, project, requestedKind, defaultKind, defaults, group])

  useEffect(() => registerTradeComposerDraftGuard(() =>
    useStore.getState().composerOpen && currentSnapshotRef.current !== baselineRef.current,
  ), [])

  const releaseImagePreview = (preview: string) => {
    if (previewUrlsRef.current.delete(preview)) revokeObjectUrlAfterExit(preview)
  }

  useEffect(() => () => {
    previewUrlsRef.current.forEach(releaseImagePreview)
  }, [])

  // 重置状态
  useEffect(() => {
    if (!open) {
      previewUrlsRef.current.forEach(releaseImagePreview)
      setSymbol(defaultSymbol)
      setSide('long')
      setTimeframe(DEFAULT_TIMEFRAME)
      setSession('')
      setOpenedAt(getTradingDayKey(new Date(), tradingDayStartHour))
      setStrategyId('')
      setKind('live')
      setStatus('planned')
      setEntry('')
      setSize('')
      setStopLoss('')
      setQuickText('')
      setShowMore(false)
      setCaseType('exemplar')
      setImages([])
      setIsDragging(false)
    }
  }, [open, defaultSymbol, tradingDayStartHour])

  // 处理粘贴图片
  useEffect(() => {
    if (!open) return

    const handlePaste = async (e: ClipboardEvent) => {
      if (submittingRef.current) return
      const items = e.clipboardData?.items
      if (!items) return

      for (const item of items) {
        if (item.type.startsWith('image/')) {
          e.preventDefault()
          const file = item.getAsFile()
          if (file) {
            await addImage(file)
          }
        }
      }
    }

    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [open])

  // 添加图片
  const addImage = async (file: File) => {
    if (submittingRef.current) return
    if (file.size > MAX_WEB_JOURNAL_ENTRY_BYTES) {
      toast('单张原图超过 32 MB，无法加入资料库；请缩小图片后重试', { tone: 'warning' })
      return
    }
    const id = crypto.randomUUID()
    const preview = URL.createObjectURL(file)
    previewUrlsRef.current.add(preview)
    setImages((prev) => [...prev, { id, file, preview }])
  }

  // 删除图片
  const removeImage = (id: string) => {
    const image = images.find((item) => item.id === id)
    if (image) releaseImagePreview(image.preview)
    setImages((prev) => prev.filter((item) => item.id !== id))
  }

  // 处理拖拽
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    if (submittingRef.current) return

    const files = e.dataTransfer.files
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        await addImage(file)
      }
    }
  }

  const handleQuickCreate = (continueRecording = false) => {
    if (submittingRef.current || !openedAt) return
    if (!symbol.trim()) {
      toast('请先选择交易品种', { tone: 'warning' })
      return
    }
    const invalid = Object.entries({ entry, size, stopLoss }).find(([, value]) => value.trim() && optionalNumber(value) === null)
    if (isTradeQuickNew && invalid) {
      setShowMore(true)
      setInvalidNumber(invalid[0])
      requestAnimationFrame(() => {
        const input = document.getElementById(`composer-number-${invalid[0]}`)
        input?.closest('.composer-essential-field')?.scrollIntoView({ block: 'nearest' })
        input?.focus({ preventScroll: true })
      })
      return
    }
    if (activeKind === 'backtest') {
      if (!project || (project.archivedAt && !editing)) { toast('请先打开一个未归档的回测项目', { tone: 'warning' }); return }
      if (openedAt < project.startedAt) { setBacktestError({ field: 'date', message: '历史日期不能早于项目开始日期' }); document.querySelector<HTMLButtonElement>('.composer-date-field button')?.focus(); return }
      if (status !== 'missed' && ((backtestR.trim() && optionalNumber(backtestR) === null) || (document.getElementById('backtest-r') as HTMLInputElement | null)?.validity.badInput)) { setBacktestError({ field: 'r', message: '请输入有效的 R 数值' }); document.getElementById('backtest-r')?.focus(); return }
    }
    submittingRef.current = true
    setSubmitting(true)

    const operation = (async () => {
      const kind = activeKind
      const now = new Date()

      const backtestResult = status === 'missed' ? null : optionalNumber(backtestR)
      const changeResult = !editing || (editing.status === 'missed') !== (status === 'missed') ||
        (status !== 'missed' && backtestResult !== editing.rMultiple)
      const fields = {
        symbol: symbol.trim().toUpperCase(),
        side,
        timeframe: resolveTimeframe(timeframe),
        session: normalizeSession(session),
        strategyId,
        openedAt: editing && openedAt === editing.openedAt.slice(0, 10) ? editing.openedAt : openedAt,
        ...(kind === 'backtest' && project ? { backtestProjectId: project.id, symbol: project.symbol } : {}),
        ...(kind === 'backtest' && changeResult ? {
          rMultiple: backtestResult,
          resultSource: backtestResult !== null ? 'r' as const : undefined,
          pnl: null,
          status: status === 'missed' ? 'missed' as const : backtestResult === null ? 'planned' as const
            : backtestResult > 0 ? 'win' as const : backtestResult < 0 ? 'loss' as const : 'breakeven' as const,
          closedAt: backtestResult !== null ? editing?.closedAt ?? openedAt : null,
        } : {}),
        entry: Number(entry) || 0,
        size: Number(size) || 0,
        stopLoss: optionalNumber(stopLoss),
      }
      const newTradeId = crypto.randomUUID()
      const recordedAt = now.toISOString()
      const result = await commitComposerTradeBatch({
        targetTradeId: editing?.id ?? newTradeId,
        images: images.map((image) => ({
          file: image.file,
          mime: image.file.type || 'image/png',
        })),
        buildTrade: (state, imageHtml) => {
          const textHtml = textToNoteHtml(quickText)
          const appendedNote = [textHtml, imageHtml].filter(Boolean).join('\n')
          if (editing) {
            const latest = state.trades.find((item) => item.id === editing.id)
            if (!latest) return null
            const candidate: Trade = {
              ...latest,
              ...fields,
              note: [latest.note, appendedNote].filter(Boolean).join('\n'),
            }
            if (kind !== 'case') return candidate
            if (!caseTypeDirtyRef.current) return candidate
            const classified = applyCaseClassificationMutation(candidate, { caseType })
            return candidate.reviewCategory === 'focus' || candidate.reviewStatus === 'focus'
              ? { ...classified.trade, isFocusCase: true }
              : classified.trade
          }
          const candidate: Trade = {
            id: newTradeId,
            ref: getNextTradeRef(state.trades, kind),
            status,
            conviction: 'medium',
            tradeKind: kind,
            ...(kind === 'paper' || kind === 'backtest'
              ? {}
              : { liveStageId: currentLiveStageIdForWrite(state) }),
            tags: [],
            mistakeTags: [],
            reviewStatus: 'unreviewed',
            reviewCategory: 'normal',
            ...(kind === 'case'
              ? {
                  masteryState: 'new' as const,
                  nextReviewAt: addDaysToCurrentTradingDay(now, tradingDayStartHour, 3),
                }
              : {}),
            exit: null,
            pnl: null,
            rMultiple: null,
            recordedAt,
            closedAt: null,
            note: appendedNote,
            ...fields,
          }
          return kind === 'case'
            ? applyCaseClassificationMutation(candidate, { caseType }).trade
            : candidate
        },
      })
      const trade = result.trade

      if (!trade) {
        toast(`该${recordLabel}已不存在，未保存本次修改`, { tone: 'error' })
        close()
        return
      }

      if (continueRecording && project && !editing) {
        const path = projectPath(project.id)
        if (location.pathname !== path) navigate(path)
        previewUrlsRef.current.forEach(releaseImagePreview)
        setImages([])
        setIsDragging(false)
        useStore.getState().openComposer(null, 'backtest', project.id, { status })
        requestAnimationFrame(() => {
          const firstField = status === 'missed' ? '[aria-label="回测历史日期"]' : '#backtest-r'
          document.querySelector<HTMLElement>(firstField)?.focus({ preventScroll: true })
        })
        toast('已保存，可继续下一笔', { tone: 'success' })
        return
      }
      close()
      if (!editing) {
        navigate(tradeDetailPath(trade), {
          state: tradeDetailNavState({
            pathname: location.pathname,
            search: location.search,
            ...getJournalViewState(location.state),
          }),
        })
        toast(trade.tradeKind === 'case' ? '已创建案例' : '已记录', { tone: 'success' })
        return
      }
      toast(editing ? '已保存' : '已记录', {
        tone: 'success',
        actionLabel: '打开记录',
        onAction: () => navigate(tradeDetailPath(trade)),
      })
    })().catch((error) => {
      console.error('[TradeComposer] quick create failed', error)
      if (error instanceof DurableStorePublishError) {
        close()
        return // 已提交后的发布失败由资料库恢复页处理。
      }
      toast('保存失败，交易和本次截图均未写入；请重试', { tone: 'error' })
    }).finally(() => {
      submittingRef.current = false
      setSubmitting(false)
    })
    return trackPendingStorageOperation(operation)
  }

  const requestClose = () => {
    if (submittingRef.current) return
    if (currentSnapshotRef.current === baselineRef.current) close()
    else setDiscardConfirmOpen(true)
  }

  if (!open) return null

  const directionField = <div className="composer-essential-field">
    <span className="composer-essential-label">方向</span>
    <SegmentedControl<TradeSide>
      className="composer-side-control"
      label="交易方向"
      size="md"
      value={side}
      options={[{ value: 'long', label: '做多' }, { value: 'short', label: '做空' }]}
      onChange={setSide}
    />
  </div>
  const numberField = (key: string, label: string, value: string, change: (value: string) => void, placeholder = '—') => {
    const invalid = invalidNumber === key
    const id = `composer-number-${key}`
    return <div className="composer-essential-field">
      <label className="composer-essential-label" htmlFor={id}>{label}</label>
      <input id={id} inputMode="decimal" value={value} placeholder={placeholder} aria-invalid={invalid || undefined}
        aria-describedby={invalid ? id + '-error' : undefined} onChange={event => { change(event.target.value); if (invalid) setInvalidNumber(null) }} />
      {invalid && <span id={id + '-error'} className="composer-validation" role="alert">请输入有效数字</span>}
    </div>
  }
  const backtestParticipation = <div className="composer-essential-field">
    <span className="composer-essential-label">参与情况</span>
    <Select value={status} onValueChange={value => setStatus(value === 'missed' ? 'missed' : 'planned')} ariaLabel="参与情况"
      options={[{ value: 'planned', label: '模拟参与' }, { value: 'missed', label: '未参与' }]} />
  </div>
  const strategyField = <div className="composer-essential-field">
    <span className="composer-essential-label">策略</span>
    <Select value={strategyId} onValueChange={setStrategyId} ariaLabel="交易策略" options={strategies.length === 0 ? [{ value: '', label: '未设置' }] : strategies.map(strategySelectOption)} />
  </div>

  return (
    <>
    <ModalShell
      title={editing ? `编辑${TRADE_KIND_META[editing.tradeKind].label}` : `新建${recordLabel}`}
      busy={submitting}
      size="compact"
      panelClassName={`composer-modal${activeKind === 'backtest' ? ' composer-backtest' : ''}`}
      bodyClassName="composer-body-quick"
      footerClassName="composer-footer-quick"
      initialFocusSelector={requestedMonth || (activeKind === 'backtest' && status === 'missed') ? '.composer-date-field button' : activeKind === 'backtest' ? '#backtest-r' : '.composer-input-symbol .ui-select-trigger'}
      onClose={requestClose}
      footer={(
        <>
          <div className="composer-footer-actions">
            {activeKind === 'backtest' && !editing && <Button variant="bordered" size="lg" disabled={submitting} onClick={() => handleQuickCreate(true)}>保存并继续</Button>}
            <Button variant="bordered" size="lg" onClick={requestClose} disabled={submitting}>
              取消
            </Button>
            <DialogSaveButton
              className={activeKind === 'backtest' ? undefined : 'composer-btn-primary'}
              onClick={() => handleQuickCreate()}
              disabled={!symbol.trim() || !openedAt || submitting}
            >
              {submitting ? '保存中…' : editing ? '保存' : isTradeQuickNew ? '保存记录' : `创建${recordLabel}`}
            </DialogSaveButton>
          </div>
        </>
      )}
    >
          {activeKind === 'backtest' && <>
            <div className="composer-backtest-context"><SymbolIcon symbol={symbol} overrides={symbolIcons} size={ICON_MD} quiet /><span className="composer-backtest-symbol">{symbol}</span>{project && <OverflowTooltip text={project.name}><span className="composer-backtest-project">{project.name}</span></OverflowTooltip>}</div>
            <div className="composer-backtest-result">
              <div className="composer-backtest-pair">
                {status === 'missed' ? backtestParticipation : <div className="composer-field-quick"><label htmlFor="backtest-r">R 结果</label><input id="backtest-r" aria-label="回测 R 结果" type="number" step="any" className="composer-input-quick" value={backtestR} aria-describedby={backtestError?.field === 'r' ? 'backtest-error backtest-r-help' : 'backtest-r-help'} aria-invalid={backtestError?.field === 'r'} onChange={event => { if (backtestError?.field === 'r') setBacktestError(null); setBacktestR(event.target.value) }} /></div>}
                <div className="composer-essential-field composer-date-field"><span className="composer-essential-label">历史日期</span><DatePicker value={openedAt} onValueChange={value => { if (backtestError?.field === 'date') setBacktestError(null); setOpenedAt(value) }} ariaLabel="回测历史日期" ariaInvalid={backtestError?.field === 'date'} ariaDescribedBy={backtestError?.field === 'date' ? 'backtest-error' : undefined} required /></div>
              </div>
              {status !== 'missed' && <p id="backtest-r-help" className="composer-backtest-hint">留空可稍后补录。</p>}
              {backtestError && <p id="backtest-error" className="composer-validation" role="alert">{backtestError.message}</p>}
            </div>
            <div className="composer-backtest-pair">{directionField}{strategyField}</div>
          </>}
          {activeKind !== 'backtest' && <section className="composer-hero" aria-label={`${recordLabel}身份`}>
            <div className="composer-field-quick">
              <label>品种</label>
              <Select
                value={symbol}
                onValueChange={setSymbol}
                ariaLabel={`${recordLabel}品种`}
                className="composer-input-quick composer-input-symbol"
                options={symbolOptions.map((preset) => ({
                  value: preset,
                  label:
                    editing &&
                    editing.symbol === preset &&
                    !symbolCatalog.includes(preset)
                      ? `${preset}（历史）`
                      : preset,
                  icon: <SymbolIcon symbol={preset} overrides={symbolIcons} size={ICON_2XL} />,
                }))}
              />
            </div>
            {directionField}
          </section>}

          {requestedMonth && <div className="composer-essential-field composer-date-field">
            <span className="composer-essential-label">交易日期 · {requestedMonth}</span>
            <DatePicker value={openedAt} initialMonth={requestedMonth} onValueChange={setOpenedAt} ariaLabel="交易日期" required />
          </div>}
          {isNew ? (
            <div className="composer-quick-context">
              <label htmlFor="composer-quick-text">一句话（可选）</label>
              <input
                id="composer-quick-text"
                data-composer-quick-text
                value={quickText}
                placeholder="记录当下看到的机会或判断"
                onChange={(event) => setQuickText(event.target.value)}
              />
            </div>
          ) : null}

          {activeKind !== 'backtest' && (
            <div className={isTradeQuickNew ? 'composer-archive-row composer-archive-row-paired' : 'composer-archive-row'}>
              {isTradeQuickNew && (
                <div className="composer-essential-field">
                  <span className="composer-essential-label">记录类型</span>
                  <Select
                    value={activeKind}
                    onValueChange={(value) => setKind(value as Extract<TradeKind, 'live' | 'paper'>)}
                    ariaLabel="记录类型"
                    options={[
                      { value: 'live', label: '实盘' },
                      { value: 'paper', label: '模拟盘' },
                    ]}
                  />
                </div>
              )}
              {strategyField}
            </div>
          )}

          <div className="composer-media">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={async (event) => {
                for (const file of Array.from(event.target.files ?? [])) await addImage(file)
                event.target.value = ''
              }}
            />
            <div
              ref={dropZoneRef}
              className={`composer-drop-zone${isDragging ? ' is-dragging' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  fileInputRef.current?.click()
                }
              }}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              aria-label="选择截图，或拖入 / 粘贴"
            >
              <span className="composer-drop-zone-icon" aria-hidden>
                <Plus size={ICON_XL} />
              </span>
              <span>
                {images.length > 0
                  ? `已添加 ${images.length} 张，点击继续添加`
                  : '选择截图，或拖入 / 粘贴'}
              </span>
              <kbd aria-hidden>Enter</kbd>
            </div>
            {images.length > 0 && (
              <div className="composer-images-preview">
                {images.map((img) => (
                  <div key={img.id} className="composer-image-thumb">
                    <img src={img.preview} alt="预览" />
                    <button
                      type="button"
                      className="composer-image-remove"
                      onClick={() => removeImage(img.id)}
                      aria-label="删除图片"
                    >
                      <X size={ICON_SM} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          {isNew ? (
            <Button
              type="button"
              variant="ghost"
              className="composer-more-toggle"
              aria-expanded={showMore}
              onClick={() => setShowMore((value) => !value)}
            >
              {showMore ? '收起更多信息' : '更多信息'}
              <DisclosureIcon size={ICON_SM} expanded={showMore} />
            </Button>
          ) : null}

          {showMore ? <div className="composer-parameter-grid">
            {activeKind === 'backtest' && status !== 'missed' && backtestParticipation}
            {isTradeQuickNew && activeKind !== 'backtest' ? (
              <div className="composer-essential-field">
                <span className="composer-essential-label">状态</span>
                <Select
                  value={status}
                  onValueChange={(value) => setStatus(value as Extract<TradeStatus, 'planned' | 'missed'>)}
                  ariaLabel="记录状态"
                  options={[
                    { value: 'planned', label: '计划中' },
                    { value: 'missed', label: '错过机会' },
                  ]}
                />
              </div>
            ) : null}
            <div className="composer-essential-field">
              <span className="composer-essential-label">波段级别</span>
              <Select
                value={timeframe || DEFAULT_TIMEFRAME}
                onValueChange={setTimeframe}
                ariaLabel="参与波段级别"
                options={TIMEFRAME_PRESETS.map((preset) => ({
                  value: preset,
                  label: preset,
                }))}
              />
            </div>
            <div className="composer-essential-field">
              <span className="composer-essential-label">交易时段</span>
              <Select
                value={session}
                onValueChange={setSession}
                ariaLabel="交易时段"
                placeholder="未设置"
                options={[
                  { value: '', label: '未设置' },
                  ...SESSION_PRESETS.map((preset) => ({
                    value: preset.value,
                    label: preset.label,
                  })),
                ]}
              />
            </div>
            {activeKind === 'case' ? (
              <div className="composer-essential-field">
                <span className="composer-essential-label">案例类型</span>
                <Select
                  value={caseType}
                  onValueChange={(value) => {
                    const nextCaseType = value as CaseType
                    if (nextCaseType === caseType) return
                    caseTypeDirtyRef.current = true
                    setCaseType(nextCaseType)
                  }}
                  ariaLabel="案例类型"
                  options={CASE_TYPES.map((value) => ({
                    value,
                    label: CASE_TYPE_META[value].label,
                  }))}
                />
              </div>
            ) : null}
            {activeKind !== 'backtest' && !requestedMonth && <div className="composer-essential-field composer-date-field">
              <span className="composer-essential-label">交易日期</span>
              <DatePicker
                value={openedAt}
                onValueChange={setOpenedAt}
                ariaLabel="交易日期"
                required
              />
            </div>}
            {isTradeQuickNew ? <>
              {numberField('entry', '入场价', entry, setEntry, '价格')}
              {numberField('size', '仓位', size, setSize, '数量')}
              {numberField('stopLoss', '止损价', stopLoss, setStopLoss, '止损价')}
            </> : null}
          </div> : null}
    </ModalShell>
    {discardConfirmOpen ? (
      <ModalShell
        title="放弃未保存的修改？"
        description="字段和本次添加的截图尚未保存。"
        size="compact"
        onClose={() => setDiscardConfirmOpen(false)}
        footer={(
          <>
            <Button variant="bordered" data-autofocus onClick={() => setDiscardConfirmOpen(false)}>
              继续编辑
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setDiscardConfirmOpen(false)
                close()
              }}
            >
              放弃修改
            </Button>
          </>
        )}
      />
    ) : null}
    </>
  )
}
