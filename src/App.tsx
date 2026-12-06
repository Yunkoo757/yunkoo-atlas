import { NavigationIntentBoundary } from './hooks/useNavigationIntent'
import { ImageActions } from './components/ImageActions'
import {
  BrowserRouter,
  HashRouter,
  Routes,
  Route,
  Navigate,
  Link,
  useNavigate,
  useLocation,
  useParams,
} from 'react-router-dom'
import { Suspense, lazy, useEffect, useRef, useState, useCallback } from 'react'
import { useStore } from './store/useStore'
import { useShortcutStore } from './store/shortcutStore'
import { isStorageHydrated, publishDurableStoreRefresh } from './storage/bootstrap'
import { getStorage } from './storage/provider'
import { disablePersistWrites, flushPersistNow, hasPendingChanges, setPreFlushCallback, storageDocumentSignal, suspendPersist } from './storage/persist'
import { flushNoteDraftsToStore, hasPendingNoteDrafts } from './storage/noteDrafts'
import { flushStorageBeforeCutover, lockStorageCutoverInteraction } from './storage/cutover'
import { waitForPendingStorageOperations } from './storage/pendingOperations'
import { RendererCloseBarrier } from './storage/closeBarrier'
import { assertTradeComposerDraftCanClose, UnsavedTradeComposerDraftError } from './lib/tradeComposerDraftGuard'
import { shouldPreventAppUnload } from './storage/unloadGuard'
import { getDesktopPlatform, getJournalBridge, isElectron } from './storage/runtime'
import { Sidebar } from './components/Sidebar'
import { WindowTitlebar } from './components/WindowTitlebar'
import { TradeWorkspaceContext } from './components/TradeWorkspaceContext'
import { getJournalViewState } from './lib/journalQuickViews'
import { WindowToolbarHost } from './components/ui/Toolbar'
import { AppFrame } from './components/ui/AppFrame'
import { StageRolloverBanner } from './components/StageRolloverBanner'
import { DeferredTradeOverlays } from './components/DeferredTradeOverlays'
import { ToastHost } from './components/Toast'
import { Button } from './components/ui/Button'
import { ErrorDetails } from './components/ui/ErrorDetails'
import { InlineStatus, type InlineStatusTone } from './components/ui/InlineStatus'
import { ModalShell } from './components/ui/ModalShell'
import type { QuitIntent, WindowsCloseChoice } from './types/journalBridge'
import { toast, toastStore } from './lib/toast'
import { AsyncGeneration } from './lib/asyncGeneration'
import { WebStorageGuard } from './components/WebStorageGuard'
import { DelayedRouteFallback, RouteContentMotion, RouteErrorBoundary, RouteNotFound } from './components/RouteState'
import { LoadingIndicator } from './icons/LoadingIndicator'
import { ICON_XL } from './icons/iconSize'
import { TradesPage } from './views/TradesPage'
const CommandPalette = lazy(() => import('./components/CommandPalette').then(module => ({ default: module.CommandPalette })))
const WelcomeScreen = lazy(() => import('./components/WelcomeScreen').then(module => ({ default: module.WelcomeScreen })))
const SettingsLayout = lazy(() => import('./views/settings/SettingsLayout').then(module => ({ default: module.SettingsLayout })))
const BacktestProjectsView = lazy(() => import('./views/BacktestProjectsView').then(m => ({ default: m.BacktestProjectsView })))
const TradeTrashView = lazy(() => import('./views/TradeTrashView').then(m => ({ default: m.TradeTrashView })))
const StrategyHeader = lazy(() => import('./components/StrategyHeader').then(module => ({ default: module.StrategyHeader })))
import { getStrategyName } from './lib/strategies'
import {
  normalizeTradeWorkspaceSearch,
  resolveTradeLogFilter,
  tradeHomeHref,
  tradeWorkspacePageFromSearch,
} from './lib/tradeWorkspaceQuery'
import { normalizeReviewCaseScope } from './lib/reviewCaseScope'
import { getTradingDayKey, isValidPeriodSlug, PERIOD_LABELS } from './lib/periods'
import { routeWithSearch } from './lib/tradeView'
import { listPathFromLegacyTablePath } from './lib/routeContext'
import { useShortcutHost } from './shortcuts/ShortcutHost'
import { parseAnalysisScope } from './lib/analysisScope'
import { weekStartFor } from './data/weeklyReviews'
import {
  classifyUncertainStageRolloverSnapshot,
  createStageRolloverCheck,
  executeDueStageRollover,
  reconcileCommittedStageRollover,
  STAGE_MANAGEMENT_OPEN_EVENT,
} from './lib/stageRolloverCommit'
import { notifyStorageRecoveryRequired } from './lib/storageRecovery'
import { createForegroundStageRolloverScheduler } from './lib/stageRolloverScheduler'
import { useWorkspaceStartup } from './hooks/useWorkspaceStartup'
import './App.css'

const CLOSE_SAVE_RECEIPT_MS = 560

const checkDueStageRollover = createStageRolloverCheck(async () => {
  if (!isElectron() || !isStorageHydrated()) return { kind: 'not-scheduled' }
  const result = await executeDueStageRollover({
    captureLatest: () => {
      const state = useStore.getState()
      const now = new Date()
      return {
        state,
        currentTradingDayKey: getTradingDayKey(now, state.display.tradingDayStartHour),
      }
    },
    flushBeforeCommit: async () => {
      const complete = await flushNoteDraftsToStore()
      if (!complete) throw new Error('笔记中的图片尚未保存完成')
      await flushStorageBeforeCutover()
    },
    commitDurably: (input) => window.journalBridge!.commitStageRollover(input),
    recoverAfterCommitError: async (input) => classifyUncertainStageRolloverSnapshot(
      input,
      await getStorage().loadSnapshot(),
    ),
    postpone: async (scheduled) => {
      const previous = useStore.getState().scheduledStageRollover
      useStore.getState().publishPostponedRollover(scheduled)
      try {
        await flushPersistNow()
      } catch (error) {
        storageDocumentSignal.throwIfAborted()
        useStore.setState({ scheduledStageRollover: previous })
        try { await flushPersistNow() } catch { /* 保留旧 UI 状态并由错误提示要求用户重试。 */ }
        throw error
      }
    },
    publish: async (authoritative) => {
      const { applySnapshotToStore } = await import('./lib/snapshotStore')
      await reconcileCommittedStageRollover(authoritative, {
        reloadAuthoritativeSnapshot: () => getStorage().loadSnapshot(),
        publishDurableSnapshot: (snapshot, publish) => publishDurableStoreRefresh(() => {
          applySnapshotToStore(snapshot, publish)
        }),
      })
    },
    enterRecoveryRequired: (message) => {
      disablePersistWrites()
      notifyStorageRecoveryRequired(message)
    },
  })
  if (result.kind === 'committed') {
    toast('已安全切换到新的实盘阶段', { tone: 'success', dedupeKey: 'stage-rollover-committed' })
  } else if (result.kind === 'postponed') {
    toast('阶段切换条件尚未满足，已顺延到下周', { tone: 'warning', dedupeKey: 'stage-rollover-postponed' })
  } else if (result.kind === 'failed') {
    toast(result.message, { tone: 'error', dedupeKey: `stage-rollover-${result.reason}` })
  }
  return result
})

function currentBusinessWeek(): string {
  const state = useStore.getState()
  const tradingDayKey = getTradingDayKey(new Date(), state.display.tradingDayStartHour)
  return weekStartFor(tradingDayKey)
}

type CloseSaveState =
  | { phase: 'idle' }
  | { phase: 'saving' }
  | { phase: 'saved' }
  | { phase: 'error'; message: string; intent?: QuitIntent; unsavedComposer?: boolean }

function waitForCloseFeedback(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function CloseSaveReceipt({
  state,
  onDismiss,
  onRetry,
}: {
  state: CloseSaveState
  onDismiss: () => void
  onRetry: () => void
}) {
  if (state.phase === 'idle') return null

  const retryUpdate = state.phase === 'error' && state.intent === 'quit-and-install'
  const retryLabel = retryUpdate ? '重试更新' : '重试退出'
  const message = state.phase === 'saving'
    ? '正在安全保存…'
    : state.phase === 'saved'
      ? '已安全保存'
      : retryUpdate ? '更新未完成，已取消安装' : '保存未完成，已取消退出'
  const tone: InlineStatusTone = state.phase === 'saving'
    ? 'progress'
    : state.phase === 'saved'
      ? 'success'
      : 'error'

  if (state.phase === 'error' && state.unsavedComposer) {
    return (
      <ModalShell
        title={message}
        description={state.message}
        size="compact"
        onClose={onDismiss}
        footer={<>
          <Button variant="bordered" onClick={onRetry}>{retryLabel}</Button>
          <Button variant="primary" data-autofocus onClick={onDismiss}>继续使用</Button>
        </>}
      />
    )
  }

  return (
    <div className={`app-close-save is-${state.phase}`}>
      <InlineStatus
        className="app-close-save-panel"
        tone={tone}
        title={message}
        detail={state.phase === 'error' ? <ErrorDetails message={state.message} /> : undefined}
        action={state.phase === 'error' ? (
          <>
            <Button size="sm" onClick={onDismiss}>继续使用</Button>
            <Button size="sm" variant="primary" onClick={onRetry}>{retryLabel}</Button>
          </>
        ) : undefined}
      />
    </div>
  )
}

export function WindowsClosePrompt({
  remember,
  onRememberChange,
  onChoose,
}: {
  remember: boolean
  onRememberChange: (remember: boolean) => void
  onChoose: (choice: WindowsCloseChoice) => void
}) {
  return (
    <ModalShell
      title="关闭 Trader Atlas"
      description="选择点击窗口关闭按钮后的行为。"
      size="compact"
      dismissible={false}
      onClose={() => {}}
      footer={(
        <>
          <Button variant="bordered" onClick={() => onChoose('quit')}>彻底退出</Button>
          <Button data-autofocus variant="primary" onClick={() => onChoose('tray')}>隐藏主窗口</Button>
        </>
      )}
    >
      <InlineStatus
        tone="info"
        title="隐藏后仍会继续保护和自动备份本地资料库"
        detail={window.journalBridge?.platform === 'darwin'
          ? '可从菜单栏图标或 Dock 重新打开；Command+Q 始终安全退出。'
          : '可从系统托盘重新打开；选择彻底退出会先完成安全保存。'}
      />
      <label className="app-windows-close-remember">
        <input
          type="checkbox"
          checked={remember}
          onChange={(event) => onRememberChange(event.currentTarget.checked)}
        />
        <span>记住此选择，可在“设置 → 显示”中修改</span>
      </label>
    </ModalShell>
  )
}

const Dashboard = lazy(() =>
  import('./views/Dashboard').then((module) => ({ default: module.Dashboard })),
)
const DetailView = lazy(() =>
  import('./views/DetailView').then((module) => ({ default: module.DetailView })),
)
function LegacyLiveArchiveRedirect() {
  const location = useLocation()
  const { archiveId } = useParams()
  const params = new URLSearchParams(location.search)
  if (archiveId) {
    params.set('archiveReason', 'missing')
    params.set('requestedKey', archiveId)
  }
  const search = params.toString()
  return (
    <Navigate
      to={{ pathname: '/live-history', search: search ? `?${search}` : '' }}
      replace
    />
  )
}
const ImportDataHealthView = lazy(() =>
  import('./views/ImportDataHealthView').then((module) => ({ default: module.ImportDataHealthView })),
)
const ReviewSessionView = lazy(() =>
  import('./views/ReviewSessionView').then((module) => ({ default: module.ReviewSessionView })),
)
const WeeklyReviewView = lazy(() =>
  import('./views/WeeklyReviewView').then((module) => ({ default: module.WeeklyReviewView })),
)
const StrategiesPanel = lazy(() =>
  import('./views/settings/StrategiesPanel').then((module) => ({ default: module.StrategiesPanel })),
)
const RiskManagementSettingsPanel = lazy(() =>
  import('./views/settings/RiskManagementSettingsPanel').then((module) => ({ default: module.RiskManagementSettingsPanel })),
)
const RiskDataRepairView = lazy(() =>
  import('./views/settings/RiskDataRepairView').then((module) => ({ default: module.RiskDataRepairView })),
)
const QuickNotesView = lazy(() =>
  import('./views/QuickNotesView').then((module) => ({ default: module.QuickNotesView })),
)
const ShortcutsPanel = lazy(() =>
  import('./views/settings/ShortcutsPanel').then((module) => ({ default: module.ShortcutsPanel })),
)
const DisplaySettingsPanel = lazy(() =>
  import('./views/settings/DisplaySettingsPanel').then((module) => ({ default: module.DisplaySettingsPanel })),
)
const DataSettingsPanel = lazy(() =>
  import('./views/settings/DataSettingsPanel').then((module) => ({ default: module.DataSettingsPanel })),
)
const StageOwnershipRepairView = lazy(() =>
  import('./views/StageOwnershipRepairView').then((module) => ({ default: module.StageOwnershipRepairView })),
)
const ProfileSettingsPanel = lazy(() =>
  import('./views/settings/ProfileSettingsPanel').then((module) => ({ default: module.ProfileSettingsPanel })),
)
const TagPresetsPanel = lazy(() =>
  import('./views/settings/TagPresetsPanel').then((module) => ({ default: module.TagPresetsPanel })),
)
const SymbolsPanel = lazy(() =>
  import('./views/settings/SymbolsPanel').then((module) => ({ default: module.SymbolsPanel })),
)
const UpdatesSettingsPanel = lazy(() =>
  import('./views/settings/UpdatesSettingsPanel').then((module) => ({ default: module.UpdatesSettingsPanel })),
)
const ReviewTemplatesPanel = lazy(() =>
  import('./views/settings/ReviewTemplatesPanel').then((module) => ({ default: module.ReviewTemplatesPanel })),
)
const ReviewAssistantSettingsPanel = lazy(() =>
  import('./views/settings/ReviewAssistantSettingsPanel').then(module => ({ default: module.ReviewAssistantSettingsPanel })),
)
const ReviewAssistantLauncher = lazy(() =>
  import('./features/reviewAssistant/ReviewAssistantLauncher').then(module => ({ default: module.ReviewAssistantLauncher })),
)

export function TradeLogPage() {
  const { pathname, search, state } = useLocation()
  const liveStages = useStore((state) => state.liveStages)
  const currentLiveStageId = useStore((state) => state.currentLiveStageId)
  const legacyPage = tradeWorkspacePageFromSearch(search)
  const normalized = normalizeTradeWorkspaceSearch(search, liveStages, currentLiveStageId)
  const normalizedSearch = normalized.toString()
  if (legacyPage) {
    return <Navigate to={{
      pathname: legacyPage === 'stats' ? '/dashboard' : '/weekly-review',
      search: normalizedSearch ? `?${normalizedSearch}` : '',
    }} replace />
  }
  if (normalizedSearch !== new URLSearchParams(search).toString()) {
    return <Navigate to={{ pathname, search: normalizedSearch ? `?${normalizedSearch}` : '' }} state={getJournalViewState(state)} replace />
  }
  const filter = resolveTradeLogFilter(normalized)
  return (
    <TradesPage
      title="交易日志"
      filter={filter}
      listPath="/list"
    />
  )
}

function StatisticsPage() {
  return <Dashboard header={<TradeWorkspaceContext page="stats" compact />} />
}

function WeeklyReviewPage() {
  return <WeeklyReviewView header={<TradeWorkspaceContext page="review" />} />
}

function LegacyTradeLogRedirect({
  section,
  scope,
  source,
  filter,
}: {
  section?: 'stats' | 'reviews'
  scope?: 'history'
  source?: 'paper'
  filter?: 'active' | 'starred' | 'missed' | 'incomplete'
}) {
  const { search } = useLocation()
  const params = new URLSearchParams(search)
  if (section) {
    params.delete('section')
    const query = params.toString()
    return <Navigate to={{
      pathname: section === 'stats' ? '/dashboard' : '/weekly-review',
      search: query ? `?${query}` : '',
    }} replace />
  }
  if (scope) params.set('scope', scope)
  if (source) params.set('source', source)
  if (filter) params.set('filter', filter)
  const query = params.toString()
  return <Navigate to={{ pathname: '/list', search: query ? `?${query}` : '' }} replace />
}

export function StrategyPage() {
  const { id } = useParams()
  const { pathname, search } = useLocation()
  const strategies = useStore((s) => s.strategies)
  const liveStages = useStore((state) => state.liveStages)
  const currentLiveStageId = useStore((state) => state.currentLiveStageId)
  const strategyId = id ?? ''
  const listPath = `/strategy/${encodeURIComponent(strategyId)}`
  const title = getStrategyName(strategies, strategyId)
  const normalized = normalizeTradeWorkspaceSearch(search, liveStages, currentLiveStageId)
  const normalizedSearch = normalized.toString()
  if (normalizedSearch !== new URLSearchParams(search).toString()) {
    return <Navigate to={{ pathname, search: normalizedSearch ? `?${normalizedSearch}` : '' }} replace />
  }
  const parsedScope = parseAnalysisScope(normalized)
  const analysisScope = parsedScope.explicit ? parsedScope.scope : undefined
  const params = new URLSearchParams(search)
  if (!analysisScope) {
    // 策略是交易日志的筛选维度，而不是可混排实盘、模拟与案例的第四个资料库。
    params.delete('sources')
    params.delete('kind')
    params.delete('range')
    params.delete('statsCycle')
    params.delete('liveCycle')
    params.set('strategyId', strategyId)
    const query = params.toString()
    return <Navigate to={{ pathname: '/list', search: query ? `?${query}` : '' }} replace />
  }
  return (
    <TradesPage
      title={title}
      filter={{ type: 'strategy', strategyId, analysisScope }}
      listPath={listPath}
      header={<StrategyHeader strategyId={strategyId} analysisScope={analysisScope} search={search} />}
    />
  )
}

export function PeriodPage() {
  const { slug } = useParams()
  const location = useLocation()
  if (!slug || !isValidPeriodSlug(slug)) {
    const requestedPath = `${location.pathname}${location.search}`
    return (
      <section className="app-route-state" data-invalid-period role="alert" aria-labelledby="invalid-period-title">
        <h1 id="invalid-period-title">范围不存在</h1>
        <p>无法识别范围“{requestedPath}”，原请求未被改写。</p>
        <p>请选择有效范围，或返回今日交易日志。</p>
        <div className="app-route-state-actions">
          <Link className="ui-btn ui-btn-bordered" to="/period/today">返回今日</Link>
        </div>
      </section>
    )
  }
  const listPath = `/period/${slug}`
  return (
    <TradesPage
      title={PERIOD_LABELS[slug]}
      filter={{ type: 'period', period: slug, tradeKind: 'live' }}
      listPath={listPath}
    />
  )
}

function ReviewCasesPage() {
  const { scope: rawScope } = useParams()
  const scope = normalizeReviewCaseScope(rawScope)
  const listPath = scope === 'all' ? '/review-cases' : `/review-cases/${scope}`
  return (
    <TradesPage
      title="案例库"
      filter={{ type: 'all', tradeKind: 'case', reviewCaseScope: scope }}
      listPath={listPath}
    />
  )
}

function LegacyRouteFallback() {
  const { pathname, search } = useLocation()
  const listPath = pathname === '/quick-notes' ? '/notes' : listPathFromLegacyTablePath(pathname)
  if (listPath) return <Navigate to={routeWithSearch(listPath, search)} replace />
  return <RouteNotFound />
}

function TradeHomeRedirect() {
  const rememberedSearch = useStore((state) => state.display.workspaceMemory?.trade?.search ?? '')
  return <Navigate to={tradeHomeHref(rememberedSearch)} replace />
}

function Shell() {
  const desktop = getDesktopPlatform()
  const [pageToolbarHost, setPageToolbarHost] = useState<HTMLDivElement | null>(null)
  const [detailToolbarHost, setDetailToolbarHost] = useState<HTMLDivElement | null>(null)
  const [assistantTriggerHost, setAssistantTriggerHost] = useState<HTMLDivElement | null>(null)
  const sidebarCollapsed = useStore(state => state.display.sidebarCollapsed === true) && Boolean(desktop)
  const [commandPalette, setCommandPalette] = useState<'unloaded' | 'open' | 'closed'>('unloaded')
  const cmdkOpen = commandPalette === 'open'
  const [cmdkReturnFocus, setCmdkReturnFocus] = useState<HTMLElement | null>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const setCmdkOpenStore = useShortcutStore((s) => s.setCmdkOpen)

  useEffect(() => window.journalBridge?.onTrayNavigate((destination) => navigate(destination)), [navigate])

  const toggleCmdk = useCallback(() => {
    setCmdkReturnFocus(null)
    setCommandPalette(current => current === 'open' ? 'closed' : 'open')
  }, [])
  const openCmdk = useCallback((returnFocusTo?: HTMLElement | null) => {
    setCmdkReturnFocus(returnFocusTo ?? null)
    setCommandPalette('open')
  }, [])

  useEffect(() => {
    setCmdkOpenStore(cmdkOpen)
  }, [cmdkOpen, setCmdkOpenStore])

  useShortcutHost({
    onToggleCmdk: toggleCmdk,
  })

  return (
    <>
      <AppFrame
        titlebar={desktop && <WindowTitlebar pageToolbarRef={setPageToolbarHost} detailToolbarRef={setDetailToolbarHost}
          assistantTriggerRef={setAssistantTriggerHost} onOpenSearch={openCmdk} searchOpen={cmdkOpen} sidebarCollapsed={sidebarCollapsed} />}
        sidebarCollapsed={sidebarCollapsed}
        sidebar={<Sidebar showSearch={!desktop} onOpenSearch={() => openCmdk()} />}
        panel={desktop && assistantTriggerHost && <Suspense fallback={null}><ReviewAssistantLauncher triggerHost={assistantTriggerHost} /></Suspense>}
      >
        <WindowToolbarHost.Provider value={pageToolbarHost}>
        <StageRolloverBanner />
        <RouteErrorBoundary resetKey={`${location.pathname}${location.search}`}>
          <Suspense fallback={<DelayedRouteFallback />}>
            <RouteContentMotion pathname={location.pathname} />
            <Routes>
          <Route path="/" element={<TradeHomeRedirect />} />
          <Route
            path="/list"
            element={<TradeLogPage />}
          />
          <Route
            path="/board"
            element={<TradeLogPage />}
          />
          <Route path="/active" element={<LegacyTradeLogRedirect filter="active" />} />
          <Route path="/active/board" element={<LegacyTradeLogRedirect filter="active" />} />
          <Route path="/inbox" element={<Navigate to="/active" replace />} />
          <Route path="/inbox/board" element={<Navigate to="/active/board" replace />} />
          <Route path="/my-trades" element={<Navigate to="/list" replace />} />
          <Route path="/my-trades/board" element={<Navigate to="/board" replace />} />
          <Route path="/favorites" element={<LegacyTradeLogRedirect filter="starred" />} />
          <Route path="/favorites/board" element={<LegacyTradeLogRedirect filter="starred" />} />
          <Route path="/missed" element={<LegacyTradeLogRedirect filter="missed" />} />
          <Route path="/missed/board" element={<LegacyTradeLogRedirect filter="missed" />} />
          <Route path="/period/:slug" element={<PeriodPage />} />
          <Route path="/period/:slug/board" element={<PeriodPage />} />
          <Route path="/today-record" element={<LegacyTradeLogRedirect filter="incomplete" />} />
          <Route path="/backtests" element={<BacktestProjectsView />} />
          <Route path="/backtests/:id" element={<BacktestProjectsView />} />
          <Route path="/notes" element={<QuickNotesView />} />
          <Route path="/notes/:id" element={<QuickNotesView />} />
          <Route path="/today-record/board" element={<Navigate to="/today-record" replace />} />
          <Route path="/sim" element={<LegacyTradeLogRedirect source="paper" />} />
          <Route path="/sim/board" element={<LegacyTradeLogRedirect source="paper" />} />
          <Route path="/review-cases" element={<ReviewCasesPage />} />
          <Route path="/review-cases/board" element={<ReviewCasesPage />} />
          <Route path="/review-cases/:scope" element={<ReviewCasesPage />} />
          <Route path="/review-cases/:scope/board" element={<ReviewCasesPage />} />
          <Route path="/review-session" element={<ReviewSessionView />} />
          <Route path="/weekly-review" element={<WeeklyReviewPage />} />
          <Route path="/paper" element={<Navigate to="/sim" replace />} />
          <Route path="/paper/board" element={<Navigate to="/sim/board" replace />} />
          <Route path="/practice" element={<Navigate to="/sim" replace />} />
          <Route path="/practice/board" element={<Navigate to="/sim/board" replace />} />
          <Route path="/strategy/:id" element={<StrategyPage />} />
          <Route path="/strategy/:id/board" element={<StrategyPage />} />
          <Route path="/dashboard" element={<StatisticsPage />} />
          <Route path="/live-history" element={<LegacyTradeLogRedirect scope="history" />} />
          <Route path="/live-history/board" element={<LegacyTradeLogRedirect scope="history" />} />
          <Route path="/live-archive" element={<LegacyLiveArchiveRedirect />} />
          <Route path="/live-archive/:archiveId" element={<LegacyLiveArchiveRedirect />} />
          <Route path="/import-data-health" element={<ImportDataHealthView />} />
          <Route path="/trade/:id" element={<DetailView toolbarHost={detailToolbarHost} />} />
          <Route path="/cases" element={<Navigate to="/review-cases" replace />} />
          <Route path="/trash" element={<Navigate to="/trade-trash" replace />} />
          <Route path="/trade-trash" element={<TradeTrashView />} />
          <Route path="/settings" element={<SettingsLayout />}>
            <Route index element={<Navigate to="profile" replace />} />
            <Route path="profile" element={<ProfileSettingsPanel />} />
            <Route path="shortcuts" element={<ShortcutsPanel />} />
            <Route path="strategies" element={<StrategiesPanel />} />
            <Route path="risk" element={<RiskManagementSettingsPanel />} />
            <Route path="risk/data-repair" element={<RiskDataRepairView />} />
            <Route path="tags" element={<TagPresetsPanel />} />
            <Route path="symbols" element={<SymbolsPanel />} />
            <Route path="review-templates" element={<ReviewTemplatesPanel />} />
            <Route path="review-assistant" element={<ReviewAssistantSettingsPanel />} />
            <Route path="dispute-types" element={<Navigate to="/settings/tags" replace />} />
            <Route path="display" element={<DisplaySettingsPanel />} />
            <Route path="data" element={<DataSettingsPanel />} />
            <Route path="data/stage-ownership-repair" element={<StageOwnershipRepairView />} />
            <Route path="updates" element={<UpdatesSettingsPanel />} />
          </Route>
          <Route path="/strategies" element={<Navigate to="/settings/strategies" replace />} />
            <Route path="*" element={<LegacyRouteFallback />} />
            </Routes>
          </Suspense>
        </RouteErrorBoundary>
        </WindowToolbarHost.Provider>
      </AppFrame>
      {(commandPalette !== 'unloaded' || location.state?.restoreCommandSearch) && (
        <Suspense fallback={null}>
          <CommandPalette
            open={cmdkOpen}
            onOpen={() => setCommandPalette('open')}
            onClose={() => setCommandPalette('closed')}
            returnFocusTo={cmdkReturnFocus}
          />
        </Suspense>
      )}
      <DeferredTradeOverlays />
      <ImageActions />
      <ToastHost />
    </>
  )
}

export function App() {
  const { screen, retry, selectAnotherLibrary, activateSelection, recover, reloadAuthorized } = useWorkspaceStartup(checkDueStageRollover)
  const [closeSaveState, setCloseSaveState] = useState<CloseSaveState>({ phase: 'idle' })
  const [windowsClosePromptOpen, setWindowsClosePromptOpen] = useState(false)
  const [rememberWindowsClose, setRememberWindowsClose] = useState(false)
  const closeSaveGeneration = useRef(new AsyncGeneration())
  const closeBarrier = useRef(new RendererCloseBarrier({
    lockInteraction: lockStorageCutoverInteraction,
    suspend: () => {
      const pause = suspendPersist()
      return () => pause.resume({ flushNow: false })
    },
    drain: waitForPendingStorageOperations,
    flush: flushPersistNow,
  }))

  useEffect(() => {
    toastStore.setSuspended(closeSaveState.phase !== 'idle')
  }, [closeSaveState.phase])

  useEffect(() => {
    setPreFlushCallback(async () => {
      const complete = await flushNoteDraftsToStore()
      if (!complete) throw new Error('笔记中的图片尚未保存完成')
    })
    const safeFlush = () => {
      // hydrate 完成前禁止 flush，避免空默认 store 覆盖磁盘资料库
      if (!isStorageHydrated() || closeBarrier.current.isHolding()) return
      flushPersistNow().catch(() => {})
    }
    const rolloverScheduler = createForegroundStageRolloverScheduler({
      capture: () => {
        const state = useStore.getState()
        return {
          visible: document.visibilityState === 'visible',
          tradingDayStartHour: state.display.tradingDayStartHour,
          scheduledStageRollover: state.scheduledStageRollover,
        }
      },
      checkDue: checkDueStageRollover,
      reportError: (error) => console.error('Scheduled stage rollover check failed', error),
    })
    rolloverScheduler.start()
    const unsubscribeRolloverBoundary = useStore.subscribe((state, previous) => {
      if (
        state.scheduledStageRollover !== previous.scheduledStageRollover
        || state.currentLiveStageId !== previous.currentLiveStageId
        || state.liveStages !== previous.liveStages
        || state.display.tradingDayStartHour !== previous.display.tradingDayStartHour
      ) {
        rolloverScheduler.notifyBoundaryChange()
      }
    })
    let lastVisibleBusinessWeek = currentBusinessWeek()
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (
        !reloadAuthorized.current &&
        shouldPreventAppUnload(hasPendingChanges(), hasPendingNoteDrafts())
      ) {
        e.preventDefault()
        e.returnValue = ''
      }
      // 恢复路径已经锁住旧 storage；主进程激活 fresh disk 实例后发起的 reload
      // 既不能被 beforeunload 拦住，也不能再从旧 renderer 排队一次 flush。
      if (!reloadAuthorized.current) safeFlush()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        safeFlush()
        rolloverScheduler.notifyBoundaryChange()
      } else if (document.visibilityState === 'visible') {
        const visibleBusinessWeek = currentBusinessWeek()
        if (visibleBusinessWeek !== lastVisibleBusinessWeek) {
          lastVisibleBusinessWeek = visibleBusinessWeek
        }
        rolloverScheduler.notifyForeground()
      }
    }
    const onWindowFocus = () => rolloverScheduler.notifyForeground()
    const onStageManagementOpen = () => { void checkDueStageRollover() }
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener(STAGE_MANAGEMENT_OPEN_EVENT, onStageManagementOpen)

    // Electron 主进程关闭前触发 flush
    const bridge = getJournalBridge()
    if (bridge) {
      let unsubscribeBeforeClose: (() => void) | undefined
      let unsubscribeCloseError: (() => void) | undefined
      let unsubscribeAutoBackupFailure: (() => void) | undefined
      let unsubscribeWindowsCloseExplanation: (() => void) | undefined
      let unsubscribeWindowsClosePreferenceError: (() => void) | undefined
      try {
        if (bridge?.onBeforeClose) {
          unsubscribeBeforeClose = bridge.onBeforeClose(async () => {
            const generation = closeSaveGeneration.current.begin()
            toastStore.setSuspended(true)
            setCloseSaveState({ phase: 'saving' })
            const closeAttempt = closeBarrier.current.begin()
            // 给状态至少一帧绘制时间，避免快速落盘时提示从未真正出现。
            await waitForCloseFeedback(48)
            try {
              if (isStorageHydrated()) await closeBarrier.current.flush(closeAttempt)
              if (!closeSaveGeneration.current.isCurrent(generation)) return
              assertTradeComposerDraftCanClose()
              setCloseSaveState({ phase: 'saved' })
              await waitForCloseFeedback(CLOSE_SAVE_RECEIPT_MS)
              if (!closeSaveGeneration.current.isCurrent(generation)) return
            } catch (error) {
              if (!closeSaveGeneration.current.isCurrent(generation)) return
              closeBarrier.current.cancel()
              setCloseSaveState({
                phase: 'error',
                message: error instanceof Error ? error.message : '请检查磁盘空间后重试。',
                unsavedComposer: error instanceof UnsavedTradeComposerDraftError,
              })
              throw error
            }
          })
        }
        if (bridge?.onAutoBackupFailure) {
          unsubscribeAutoBackupFailure = bridge.onAutoBackupFailure(() => {
            toast('自动备份失败，请检查磁盘空间或在设置中手动创建备份', {
              tone: 'error',
              dedupeKey: 'automatic-backup-failure',
            })
          })
        }
        if (bridge?.onWindowsClosePreferenceError) {
          unsubscribeWindowsClosePreferenceError = bridge.onWindowsClosePreferenceError((message: string) => {
            toast(message, { tone: 'error', dedupeKey: 'windows-close-preference-save' })
          })
        }
        if (bridge?.onCloseSaveError) {
          unsubscribeCloseError = bridge.onCloseSaveError((message, intent) => {
            closeSaveGeneration.current.invalidate()
            closeBarrier.current.cancel()
            toastStore.setSuspended(true)
            // 错误回执已覆盖底部通知，不再额外 toast，避免双条重叠
            setCloseSaveState((state) => ({
              phase: 'error',
              message,
              intent,
              unsavedComposer: state.phase === 'error' && state.unsavedComposer,
            }))
          })
        }
        if (bridge?.onWindowsCloseExplanation) {
          unsubscribeWindowsCloseExplanation = bridge.onWindowsCloseExplanation(() => {
            setRememberWindowsClose(false)
            setWindowsClosePromptOpen(true)
          })
        }
      } catch { /* bridge not available */ }

      return () => {
        closeBarrier.current.cancel()
        setPreFlushCallback(null)
        rolloverScheduler.stop()
        unsubscribeRolloverBoundary()
        window.removeEventListener('beforeunload', onBeforeUnload)
        window.removeEventListener('focus', onWindowFocus)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        window.removeEventListener(STAGE_MANAGEMENT_OPEN_EVENT, onStageManagementOpen)
        unsubscribeBeforeClose?.()
        unsubscribeCloseError?.()
        unsubscribeAutoBackupFailure?.()
        unsubscribeWindowsCloseExplanation?.()
        unsubscribeWindowsClosePreferenceError?.()
      }
    }

    return () => {
      setPreFlushCallback(null)
      rolloverScheduler.stop()
      unsubscribeRolloverBoundary()
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('focus', onWindowFocus)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener(STAGE_MANAGEMENT_OPEN_EVENT, onStageManagementOpen)
    }
  }, [])

  const closingUi = (
    <>
      <CloseSaveReceipt
        state={closeSaveState}
        onDismiss={() => setCloseSaveState({ phase: 'idle' })}
        onRetry={() => {
          const bridge = window.journalBridge
          if (closeSaveState.phase !== 'error') return
          if (closeSaveState.intent === 'quit-and-install') void bridge?.installUpdate()
          else void bridge?.requestClose(closeSaveState.intent)
        }}
      />
      {windowsClosePromptOpen ? (
        <WindowsClosePrompt
          remember={rememberWindowsClose}
          onRememberChange={setRememberWindowsClose}
          onChoose={(choice) => {
            setWindowsClosePromptOpen(false)
            const bridge = window.journalBridge
            if (bridge) void bridge.resolveWindowsClose(choice, rememberWindowsClose)
          }}
        />
      ) : null}
    </>
  )

  if (screen.kind === 'error' || screen.kind === 'recovery') {
    const storageRecoveryRequired = screen.kind === 'recovery'
    const recoveringStorage = screen.kind === 'recovery' && screen.reopening
    const bridge = getJournalBridge()
    return (
      <div className="app-storage-error">
        <InlineStatus
          className="app-storage-error-card"
          tone="error"
          title={(
            <>
              <span className="app-storage-error-eyebrow">
                {storageRecoveryRequired ? '本地资料库需要重新打开' : '本地资料库未打开'}
              </span>
              <h1>已停止进入工作区，避免覆盖现有数据</h1>
            </>
          )}
          detail={(
            <>
              <span>{screen.message}</span>
              <small>
                {storageRecoveryRequired
                  ? '主进程将从磁盘重新建立资料库实例；软件不会用当前界面的旧状态继续保存。'
                  : '软件不会在加载失败时创建空数据或继续保存。'}
              </small>
            </>
          )}
          action={(
            <div className="app-storage-error-actions">
              {storageRecoveryRequired ? (
                <Button
                  size="lg"
                  variant="primary"
                  onClick={() => void recover()}
                  disabled={recoveringStorage}
                >
                  {recoveringStorage ? '正在重新打开…' : '重新打开资料库'}
                </Button>
              ) : (
                <Button
                  size="lg"
                  variant="primary"
                  onClick={() => void retry()}
                >
                  重试打开
                </Button>
              )}
              {bridge && !storageRecoveryRequired && (
                <Button
                  size="lg"
                  variant="bordered"
                  onClick={() => selectAnotherLibrary(bridge)}
                >
                  选择其他资料库
                </Button>
              )}
            </div>
          )}
        />
        {closingUi}
      </div>
    )
  }

  if (screen.kind === 'welcome') {
    return <>
      <Suspense fallback={<DelayedRouteFallback />}>
        <WelcomeScreen pickFolder={screen.bridge.pickLibraryFolder} activateSelection={activateSelection} />
      </Suspense>
      {closingUi}
    </>
  }

  if (screen.kind === 'loading') {
    return (
      <div className="app-loading" role="status" aria-live="polite">
        <LoadingIndicator size={ICON_XL} aria-hidden />
        <span>加载资料库…</span>
        {closingUi}
      </div>
    )
  }

  const Router = isElectron() ? HashRouter : BrowserRouter
  return (
    <>
      <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <NavigationIntentBoundary><Shell /></NavigationIntentBoundary>
      </Router>
      {closingUi}
      {!isElectron() ? <WebStorageGuard /> : null}
    </>
  )
}
