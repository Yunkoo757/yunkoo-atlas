import { nextFrame as frame, waitFor } from '../test/browserTiming'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Sidebar } from '@/components/Sidebar'
import type { Trade } from '@/data/trades'
import type { SidebarWorkspaceItem } from '@/lib/sidebarWorkspace'
import { useStore } from '@/store/useStore'
import '@/styles/tokens.css'
import '@/styles/global.css'

declare global {
  interface Window {
    __sidebarCapabilityMenuBrowserTest: Promise<void>
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds)
  })
}

function ScopeTestControls() {
  const location = useLocation()
  const navigate = useNavigate()
  return <div>
    <output data-test-location>{location.pathname}{location.search}</output>
    {['all', 'paper', 'live'].map((kind) => <button key={kind} data-test-kind={kind} onClick={() => {
      const params = new URLSearchParams(location.search)
      params.set('liveStage', 'all')
      params.set('kind', kind)
      navigate(`${location.pathname}?${params}`)
    }}>{kind}</button>)}
  </div>
}

function CanonicalRedirects() {
  return (
    <Routes>
      <Route path="/favorites" element={<Navigate to="/list?view=starred" replace />} />
      <Route path="/missed" element={<Navigate to="/list?view=missed" replace />} />
      <Route path="*" element={null} />
    </Routes>
  )
}

const sidebarItems: SidebarWorkspaceItem[] = [
  {
    id: 'system:active',
    target: { kind: 'system', id: 'active', workspaces: ['trade'] },
    placement: 'pinned',
    order: 0,
  },
  {
    id: 'system:favorites',
    target: { kind: 'system', id: 'favorites', workspaces: ['trade', 'paper'] },
    placement: 'pinned',
    order: 1,
  },
  {
    id: 'system:missed',
    target: { kind: 'system', id: 'missed', workspaces: ['trade', 'paper'] },
    placement: 'pinned',
    order: 2,
  },
  {
    id: 'strategy:navigation-1',
    target: { kind: 'strategy', strategyId: 'navigation-1' },
    placement: 'pinned',
    order: 3,
  },
]

async function run(): Promise<void> {
  const rootElement = document.getElementById('root')
  assert(rootElement, '缺少测试挂载节点')
  const previous = useStore.getState()
  const root = createRoot(rootElement)

  try {
    useStore.setState((state) => ({
      trades: [],
      strategies: [{ id: 'navigation-1', name: '导航1', icon: 'target', color: '#5e6ad2' }],
      savedTradeViews: [],
      riskPolicyVersions: [],
      monthlyRiskLimits: [],
      weeklyRiskPreparations: [],
      display: {
        ...state.display,
        tradingDayStartHour: 0,
        sidebarRiskScope: 'day',
        sidebarWorkspaceItems: sidebarItems,
        sidebarPrimaryOrder: [
          'dashboard',
          'reviewSession',
          'weeklyReview',
          'reviewCases',
          'trades',
          'quickNotes',
          'today',
        ],
      },
    }))
    root.render(
      <MemoryRouter initialEntries={['/list']}>
        <Sidebar />
        <CanonicalRedirects />
        <ScopeTestControls />
      </MemoryRouter>,
    )

    await waitFor(() => document.querySelector('[data-primary-id="trades"]') !== null, '核心导航没有渲染')

    const primaryLabels = [...document.querySelectorAll<HTMLElement>('.sb-primary [data-primary-id] .sb-item-label')]
      .map((node) => node.textContent?.trim())
    assert(
      primaryLabels.join(',') === '统计分析,随机复盘,周期复盘,案例库,交易日志',
      '工作区必须按用户保存的顺序渲染',
    )

    const headerActions = [...document.querySelectorAll<HTMLButtonElement>('.sb-header-actions button')]
    assert(
      headerActions.map((button) => button.className).join(',')
        === 'sb-hbtn sb-hbtn-search,sb-hbtn sb-hbtn-create',
      '侧栏头部必须按 Linear 风格呈现搜索与圆形记录按钮',
    )
    const createAction = document.querySelector<HTMLButtonElement>('.sb-hbtn-create')
    assert(createAction, '记录交易必须并入侧栏头部操作组')
    const createStyle = getComputedStyle(createAction)
    const searchStyle = getComputedStyle(headerActions[0]!)
    assert(
      createStyle.width === '28px' && createStyle.height === '28px'
        && createStyle.borderRadius === '9999px',
      '记录交易必须保持与搜索一致的 28px 圆形 Compose 按钮',
    )
    assert(
      createStyle.color !== searchStyle.color
        && createStyle.borderStyle === 'none'
        && createStyle.boxShadow !== 'none' && !!createAction.querySelector('.atlas-compose-nib'),
      '新建按钮需要可辨识的笔尖、独立底面和轻量内高光',
    )
    assert(!document.querySelector('.sb-quick-record'), '记录交易不得继续成为孤立行')
    assert(document.body.textContent?.includes('工作区'), '主导航分组必须使用工作区表述')
    assert(!document.body.textContent?.includes('核心'), '侧栏不得继续使用模糊的核心表述')

    const setupRisk = document.querySelector<HTMLAnchorElement>('a.sb-risk-summary')
    assert(setupRisk && setupRisk.textContent?.includes('风险额度') && setupRisk.getAttribute('href') === '/settings/risk', '无额度时应该提供有名称的设置入口')
    assert(!setupRisk.hasAttribute('aria-haspopup') && !!setupRisk.querySelector('svg.lucide-atlas-risk'), '初次设置入口应使用风险管理的额度表盘并直接导航')
    assert(!document.querySelector('.sb-footer a[href="/settings"]'), '侧栏底部不得重复保留通用设置入口')
    setupRisk.click()
    await waitFor(() => document.querySelector('[data-test-location]')?.textContent === '/settings/risk', '未设额度应直接进入风险规则')
    assert(!document.querySelector('.sb-risk-periods'), '未设置时不能显示空明细')
    document.querySelector<HTMLAnchorElement>('a[data-primary-id="trades"]')?.click()
    await waitFor(() => !!document.querySelector('[data-test-location]')?.textContent?.startsWith('/list'), '返回交易日志失败')

    const now = new Date()
    const today = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-')
    const stageId = useStore.getState().currentLiveStageId
    useStore.setState({
      riskPolicyVersions: [{
        id: 'sidebar-risk-policy',
        liveStageId: stageId,
        sourceWeekStart: '2020-01-06',
        effectiveTradingDay: '2020-01-06',
        capitalBase: 10_000,
        riskPercent: 1,
        riskAmount: 100,
        dailyLossLimitR: 2,
        weeklyLossLimitR: 5,
        monthlyLossLimitRDefault: 10,
        disciplineText: '',
        confirmedAt: '2020-01-06T00:00:00.000Z',
      }],
      monthlyRiskLimits: [{
        id: 'sidebar-risk-month',
        liveStageId: stageId,
        monthKey: today.slice(0, 7),
        limitR: 10,
        sourcePolicyVersionId: 'sidebar-risk-policy',
        lockedAt: '2020-01-06T00:00:00.000Z',
      }],
      weeklyRiskPreparations: [],
    })
    await waitFor(
      () => document.querySelector('.sb-risk-summary')?.getAttribute('data-sidebar-risk-state') === 'normal',
      '配置生效后风险入口应自动切换为额度摘要',
    )
    const riskTrigger = document.querySelector<HTMLButtonElement>('button.sb-risk-summary')
    const gauge = riskTrigger?.querySelector<SVGSVGElement>('.sb-risk-gauge')
    assert(riskTrigger && gauge?.dataset.empty === 'true' && riskTrigger.textContent?.includes('今日余 2R') && riskTrigger.querySelector('.sb-risk-value strong')?.textContent === '2R', '未使用的额度应显示零进度和当前周期余额')
    assert(riskTrigger.getAttribute('aria-expanded') === 'false', '明细应默认关闭')
    riskTrigger.click()
    await waitFor(() => !!document.querySelector('.sb-risk-popover[role="dialog"]'), '点击额度没有打开明细')
    const panel = document.querySelector<HTMLElement>('.sb-risk-popover[role="dialog"]')!
    await Promise.all(panel.getAnimations().map(animation => animation.finished))
    assert(document.activeElement === panel, '打开风险明细时焦点应进入面板')
    assert(panel.querySelectorAll('dt').length === 3 && panel.querySelector('[data-risk-period="week"] dd')?.textContent === '0/ 5R', '应可直接阅读三周期已用额度和上限')
    assert(!panel.querySelector('[href="/settings/risk/data-repair"]'), '额度已知时不应提供多余的数据修复入口')
    const anchor = riskTrigger.getBoundingClientRect(), box = panel.getBoundingClientRect()
    assert(Math.abs(anchor.left - box.left) < 1 && Math.abs(anchor.right - box.right) < 1 && box.bottom < anchor.top, '额度面板必须与入口同宽并向上展开')
    const rules = panel.querySelector<HTMLAnchorElement>('.sb-risk-manage')
    assert(rules?.getAttribute('href') === '/settings/risk', '已配置时仍需保留风险规则入口')
    rules.focus()
    window.dispatchEvent(new Event('resize'))
    await frame()
    assert(document.activeElement === rules, '调整窗口大小时面板不能抢走链接焦点')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await waitFor(() => !document.querySelector('.sb-risk-popover[role="dialog"]'), 'Escape 没有收起风险明细')
    assert(document.activeElement === riskTrigger, 'Escape 关闭后应把焦点还给风险入口')

    const loss: Trade = {
      id: 'sidebar-gauge-loss', ref: 'TRD-001', symbol: 'BTCUSDT', side: 'long', status: 'loss',
      conviction: 'medium', strategyId: 'navigation-1', tags: [], mistakeTags: [],
      reviewStatus: 'unreviewed', reviewCategory: 'normal', tradeKind: 'live', liveStageId: stageId,
      entry: 100, exit: 90, size: 10, pnl: -100, rMultiple: null, resultSource: 'pnl',
      openedAt: today, closedAt: today, closedTradingDayKey: today, note: '',
    }
    const hasProgress = (scope: string, offset: number) => riskTrigger.dataset.riskScope === scope
      && Number(gauge.style.getPropertyValue('--sb-risk-arc-offset')) === offset
    useStore.setState({ trades: [loss] })
    await waitFor(() => hasProgress('day', 0.5), '当前周期的交易变化应立即更新图标到一半')
    assert(gauge.style.getPropertyValue('--sb-risk-needle-angle') === '270deg', '指针对准进度弧的中点')
    useStore.getState().setDisplay({ sidebarRiskScope: 'week' })
    await waitFor(() => hasProgress('week', 0.8), '表盘随当前展示周期同步切换')
    useStore.setState({ trades: [{ ...loss, pnl: -220 }] })
    await waitFor(() => hasProgress('day', 0) && riskTrigger.dataset.sidebarRiskState === 'triggered', '触线时图标应表达实际超限的周期，进度封顶')
    useStore.setState({ trades: [{ ...loss, pnl: null, resultSource: undefined }] })
    await waitFor(() => !riskTrigger.querySelector('.sb-risk-gauge') && !!riskTrigger.querySelector('svg.lucide-atlas-risk'), '无法核算时应回到静态表盘')
    useStore.setState((state) => ({ trades: [], display: { ...state.display, sidebarRiskScope: 'day' } }))
    await waitFor(() => !!riskTrigger.querySelector('.sb-risk-gauge[data-empty="true"]'), '额度恢复时应回到已知零进度')

    const primary = document.querySelector<HTMLAnchorElement>('a[data-primary-id="trades"]')
    assert(primary, '缺少交易日志主导航')
    const activePrimaryRow = primary.closest<HTMLElement>('.sb-sortable-row')
    assert(activePrimaryRow, '当前主导航缺少可排序行容器')
    assert(activePrimaryRow.classList.contains('is-active'), '当前主导航外层必须表达选中状态')
    const activePrimaryStyle = getComputedStyle(primary)
    const activePrimaryIcon = primary.querySelector<SVGElement>('svg')
    assert(activePrimaryIcon, '当前主导航缺少图标')
    const activeProbe = document.createElement('span')
    activeProbe.style.color = 'var(--text-nav-active)'
    activeProbe.style.background = 'var(--surface-nav-active)'
    const activeIconProbe = document.createElement('span')
    activeIconProbe.style.color = 'var(--nav-active-icon)'
    document.body.appendChild(activeProbe)
    document.body.appendChild(activeIconProbe)
    const activeProbeStyle = getComputedStyle(activeProbe)
    assert(
      activePrimaryStyle.color === activeProbeStyle.color
        && activePrimaryStyle.fontWeight === '500'
        && getComputedStyle(activePrimaryIcon).color === getComputedStyle(activeIconProbe).color
        && getComputedStyle(activePrimaryIcon).color !== activePrimaryStyle.color,
      '父层选中的可排序导航必须提升文字与字重，并使用统一的低饱和图标强调色',
    )
    assert(
      getComputedStyle(activePrimaryRow).backgroundColor === activeProbeStyle.backgroundColor
        && activeProbeStyle.backgroundColor !== 'rgba(0, 0, 0, 0)',
      '当前位置必须使用独立且清晰的导航高亮表面，不能复用弱于 hover 的通用 selected 底色',
    )
    activeProbe.remove()
    activeIconProbe.remove()

    assert(
      !document.querySelector('[data-sidebar-workspace-id="system:favorites"]'),
      '星标交易已提升为交易日志顶部快捷视图，不得在侧栏形成重复入口',
    )
    assert(
      !document.querySelector('[data-sidebar-workspace-id="system:missed"]'),
      '错过机会已提升为交易日志顶部快捷视图，不得在侧栏形成重复入口',
    )

    assert(!document.querySelector('.sb-row-drag-handle'), '日常侧栏不应同时暴露来源菜单和排序抓手')
    const manageButton = document.querySelector<HTMLButtonElement>('.sb-workspace-manage')
    assert(manageButton, '缺少添加或管理入口')
    manageButton.click()
    await waitFor(
      () => document.querySelector('[data-sidebar-primary-item="trades"]') !== null,
      '管理器没有呈现工作区导航排序列表',
    )
    for (let index = 0; index < 4; index += 1) {
      const primaryHandle = document.querySelector<HTMLButtonElement>(
        '[data-sidebar-primary-item="trades"] [aria-label="排序 交易日志"]',
      )
      assert(primaryHandle, '管理器必须提供交易日志排序抓手')
      primaryHandle.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true,
        altKey: true,
        key: 'ArrowUp',
      }))
      await frame()
    }
    const commitButton = document.querySelector<HTMLButtonElement>('#sidebar-workspace-editor .modal-shell-footer .ui-btn-primary')
    assert(commitButton, '管理器缺少完成按钮')
    commitButton.click()
    await waitFor(
      () => useStore.getState().display.sidebarPrimaryOrder?.at(0) === 'trades',
      '在管理器调整工作区入口后没有持久化新顺序',
    )
    primary.focus()
    await frame()
    document.documentElement.dataset.keyboardFocusRings = 'on'
    document.documentElement.dataset.keyboardNavigation = 'true'
    primary.blur()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    primary.focus()
    await frame()
    assert(getComputedStyle(primary).outlineStyle === 'none', '主导航不得使用会被侧栏裁切的外扩 outline')
    assert(getComputedStyle(primary).boxShadow === 'none', '可排序导航的内部链接不得只绘制半截焦点框')
    assert(getComputedStyle(activePrimaryRow).boxShadow === 'none', '导航行不得保留键盘焦点边框')
    assert(
      activePrimaryRow.getBoundingClientRect().width > primary.getBoundingClientRect().width,
      '焦点回归 fixture 必须覆盖带右侧能力菜单的整行导航',
    )
    delete document.documentElement.dataset.keyboardNavigation
    delete document.documentElement.dataset.keyboardFocusRings
    assert(!document.querySelector('[role="tooltip"]'), '聚焦工作台主导航不得显示 Tooltip')
    primary.blur()
    primary.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await wait(700)
    assert(!document.querySelector('[role="tooltip"]'), '悬停工作台主导航不得显示 Tooltip')

    const search = document.querySelector<HTMLButtonElement>('.sb-hbtn-search')
    assert(search, '搜索按钮必须保留')
    search.focus()
    await frame()
    assert(document.activeElement === search && !document.querySelector('[role="tooltip"]'), 'Tab 到搜索按钮应安静接收焦点')
    search.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await waitFor(
      () => document.querySelector('[role="tooltip"]') !== null,
      '悬停搜索按钮应显示名称与快捷键',
    )

    assert(!document.querySelector('[data-sidebar-workspace-id="system:missed"]'), '旧版错过机会配置只保留来源范围，不得恢复重复侧栏入口')
    assert(document.querySelector('[data-sidebar-workspace-id="system:active"]'), '用户保存的进行中入口不得被渲染层静默隐藏')
    assert(!document.querySelector('[aria-label="排序 错过机会"]'), '系统快捷项排序必须收口到管理器')
    assert(!document.querySelector('[aria-label="排序 进行中"]'), '系统快捷项排序必须收口到管理器')

    assert(!document.querySelector('[aria-label="导航1包含来源"]'), '策略是交易日志筛选，不得再提供跨来源混排菜单')
    const strategyLink = document.querySelector<HTMLAnchorElement>('[data-sidebar-workspace-id="strategy:navigation-1"] a')
    assert(strategyLink, '缺少导航1策略入口')
    assert(strategyLink.getAttribute('href') === '/list?strategyId=navigation-1', '策略入口必须落在交易日志并携带策略筛选')
    strategyLink.click()
    await waitFor(
      () => strategyLink.closest('.sb-sortable-row')?.classList.contains('is-active') ?? false,
      '进入策略聚合页后，策略入口没有表达选中状态',
    )
    const strategyIcon = strategyLink.querySelector<SVGElement>('.strategy-icon svg')
    assert(strategyIcon, '策略入口缺少图标')
    const strategyColorProbe = document.createElement('span')
    strategyColorProbe.style.color = 'var(--nav-active-icon)'
    document.body.appendChild(strategyColorProbe)
    assert(
      getComputedStyle(strategyIcon).color === getComputedStyle(strategyColorProbe).color,
      '策略入口选中后必须服从统一的导航激活色，避免策略颜色制造重复焦点',
    )
    strategyColorProbe.remove()

    // Exercise the actual sidebar links, including stale workspace memory.
    for (const kind of ['all', 'paper', 'live']) {
      document.querySelector<HTMLButtonElement>(`[data-test-kind="${kind}"]`)!.click()
      await waitFor(() => document.querySelector('[data-test-location]')!.textContent!.includes(`kind=${kind}`), '记录类型未切换')
      for (let round = 0; round < 2; round += 1) {
        document.querySelector<HTMLAnchorElement>('[data-primary-id="trades"] a')!.click()
        await waitFor(() => document.querySelector('[data-test-location]')!.textContent === `/list?liveStage=all&kind=${kind}`, '返回交易日志丢失阶段或记录类型')
        document.querySelector<HTMLAnchorElement>('[data-sidebar-workspace-id="strategy:navigation-1"] a')!.click()
        await waitFor(() => document.querySelector('[data-test-location]')!.textContent === `/list?strategyId=navigation-1&liveStage=all&kind=${kind}`, '再次进入策略重置了筛选范围')
      }
    }

  } finally {
    delete document.documentElement.dataset.keyboardNavigation
    delete document.documentElement.dataset.keyboardFocusRings
    root.unmount()
    useStore.setState(previous, true)
  }
}

window.__sidebarCapabilityMenuBrowserTest = run()
