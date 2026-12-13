import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Link, MemoryRouter } from 'react-router-dom'
import '../styles/tokens.css'
import '../styles/global.css'
import { Sidebar } from './Sidebar'
import { CommandPalette } from './CommandPalette'
import { useShortcutStore } from '../store/shortcutStore'
import { WindowTitlebar } from './WindowTitlebar'
import { WINDOW_TITLEBAR_HEIGHT } from '../lib/windowBounds'
import { useStore } from '../store/useStore'
import { useShortcutHost } from '../shortcuts/ShortcutHost'
import { ReviewAssistantLauncher } from '../features/reviewAssistant/ReviewAssistantLauncher'
import { useAssistantLauncherPosition } from '../features/reviewAssistant/launcherPosition'
import { AppFrame } from './ui/AppFrame'
import { Toolbar, WindowToolbarHost } from './ui/Toolbar'

declare global {
  interface Window {
    __desktopShellTest?: Promise<void>
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function DesktopFixture({ onSearch }: { onSearch: (button: HTMLElement) => void }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const [assistantHost, setAssistantHost] = useState<HTMLDivElement | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const collapsed = useStore(state => state.display.sidebarCollapsed === true)
  const searchOpen = useShortcutStore(state => state.cmdkOpen)
  const setSearchOpen = useShortcutStore(state => state.setCmdkOpen)
  useShortcutHost({ onToggleCmdk: () => setSearchOpen(!searchOpen) })
  return (
    <AppFrame
      titlebar={<WindowTitlebar pageToolbarRef={setHost} assistantTriggerRef={setAssistantHost} onOpenSearch={button => {
        onSearch(button)
        setSearchOpen(true)
      }} searchOpen={searchOpen} sidebarCollapsed={collapsed} />}
      sidebarCollapsed={collapsed}
      sidebar={<Sidebar showSearch={false} />}
      panel={<>
        {panelOpen && <section data-window-panel style={{ width: 180 }}>右侧窗格</section>}
        {assistantHost && <ReviewAssistantLauncher triggerHost={assistantHost} />}
      </>}
    >
      <WindowToolbarHost.Provider value={host}>
        <Toolbar title="测试页标题" context="当前范围" actions={
          <button data-test-action onClick={() => setPanelOpen(open => !open)}>页面操作</button>
        } />
      </WindowToolbarHost.Provider>
      <Link to="/review-cases/mistakes" data-window-case>错题</Link>
      <Link to="/settings/risk" data-window-settings>风险管理</Link>
      <input aria-label="测试编辑" />
      <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
    </AppFrame>
  )
}

async function run(): Promise<void> {
  const rootElement = document.getElementById('root')
  assert(rootElement, '缺少测试挂载节点')

  const root = createRoot(rootElement)
  let overflowSelection = ''
  root.render(
    <MemoryRouter initialEntries={['/today-record']}>
      <AppFrame
        sidebar={<Sidebar />}
      >
        <Toolbar
          title="桌面壳层"
          context="紧凑桌面宽度"
          actions={(
            <div>
              <button type="button">主要操作</button>
            </div>
          )}
          overflowActions={[
            {
              value: 'secondary-one',
              label: '次要操作一',
              onSelect: () => { overflowSelection = 'secondary-one' },
            },
            { value: 'secondary-two', label: '次要操作二', onSelect: () => {} },
          ]}
        />
        <div style={{ width: '100%', minWidth: 0 }}>主内容</div>
      </AppFrame>
    </MemoryRouter>,
  )

  await nextFrame()
  await nextFrame()

  const sidebar = document.querySelector<HTMLElement>('.sidebar')
  const main = document.querySelector<HTMLElement>('.ui-main-frame')
  assert(sidebar, '桌面壳层必须渲染侧栏')
  assert(main, '桌面壳层必须渲染主内容区')

  if (innerWidth === 960) {
    assert(sidebar.dataset.density === 'compact', '960px 必须使用 compact 侧栏')
    const overflowTrigger = document.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')
    assert(overflowTrigger, '960px 工具栏必须提供更多操作入口')
    overflowTrigger.focus()
    overflowTrigger.click()
    await nextFrame()
    const overflowMenu = document.querySelector<HTMLElement>('[role="menu"]')
    const firstOverflowAction = overflowMenu?.querySelector<HTMLButtonElement>('[role="menuitem"]')
    assert(overflowMenu && firstOverflowAction, '更多操作必须打开可键盘访问的菜单')
    assert(document.activeElement === firstOverflowAction, '更多操作菜单必须聚焦第一个动作')
    firstOverflowAction.click()
    assert(overflowSelection === 'secondary-one', '更多操作必须执行原动作')
  }
  if (innerWidth >= 1100) {
    assert(sidebar.dataset.density === 'standard', '宽桌面必须使用 standard 侧栏')
  }

  assert(!document.querySelector('.ui-mobile-navigation'), '桌面产品壳层不得渲染移动导航')
  assert(main.scrollWidth <= main.clientWidth, '主内容区不得产生水平溢出')
  const mainStyle = getComputedStyle(main)
  const dividerWidth = Number.parseFloat(mainStyle.borderLeftWidth)
  assert(
    dividerWidth >= 0.75 && dividerWidth <= 1,
    `侧栏与主内容之间必须保持单物理像素分隔线：${mainStyle.borderLeftWidth}`,
  )
  assert(mainStyle.borderLeftStyle === 'solid', '桌面壳层分隔线必须使用实线')
  assert(mainStyle.boxShadow === 'none', '桌面壳层不得叠加控件阴影模糊分隔线')

  window.history.replaceState(window.history.state, '', '#/list')
  document.documentElement.style.setProperty('--window-titlebar-height', `${WINDOW_TITLEBAR_HEIGHT}px`)
  let opener: HTMLElement | null = null
  root.render(
    <HashRouter>
      <DesktopFixture onSearch={button => { opener = button }} />
    </HashRouter>,
  )
  await nextFrame()
  const titlebar = document.querySelector<HTMLElement>('.window-titlebar')!
  const search = titlebar.querySelector<HTMLButtonElement>('[data-command-palette-trigger]')!
  const title = titlebar.querySelector<HTMLElement>('[aria-current="page"]')!
  const toggle = titlebar.querySelector<HTMLButtonElement>('[aria-label="折叠左侧导航"]')!
  const back = titlebar.querySelector<HTMLButtonElement>('[aria-label="后退"]')!
  const forward = titlebar.querySelector<HTMLButtonElement>('[aria-label="前进"]')!
  const pane = document.querySelector<HTMLElement>('.ui-main-frame')!.getBoundingClientRect()
  const bar = titlebar.getBoundingClientRect()
  const launcher = () => {
    const controls = document.querySelectorAll<HTMLButtonElement>('button[aria-label="复盘助手"]')
    assert(controls.length === 1, '每个位置只应渲染一个复盘助手入口')
    return controls[0]!
  }
  assert(useAssistantLauncherPosition.getState().position === 'bottom-right', '首次使用应默认偏好右下角入口')
  assert(titlebar.contains(launcher()), '日志末列有操作时入口应移到窗口栏')
  const { setPosition } = useAssistantLauncherPosition.getState()
  setPosition('titlebar')
  await nextFrame()
  assert(titlebar.contains(launcher()), '右上角选项应将入口放到窗口栏')
  assert(document.querySelector('main')!.getBoundingClientRect().width === pane.width, '切换入口不得占用内容宽度')
  setPosition('bottom-right')
  await nextFrame()
  assert(titlebar.contains(launcher()), '切回悬浮偏好也不能遮挡日志末列')
  assert(bar.height === WINDOW_TITLEBAR_HEIGHT && bar.bottom === pane.top, '窗口工具栏必须直接衔接内容窗格')
  assert(title.getBoundingClientRect().left === pane.left, '位置标题必须与内容窗格对齐')
  assert(!document.querySelector('main .ui-toolbar') && !!titlebar.querySelector('[data-test-action]'), '桌面页面操作应由窗口栏承接，内容区不重复显示标题行')
  assert(!title.closest('button') && title.tabIndex === -1, '标题应为静态文本')
  assert(title.querySelector('h1') && !title.querySelector('svg'), '侧栏展开时，顶栏以单独的标题标识日志')
  toggle.click()
  await nextFrame()
  assert(title.querySelector('.window-location-icon'), '侧栏收起时，图形应随标题保留当前位置')
  toggle.click()
  await nextFrame()
  title.click()
  assert(opener === null, '点击标题不应打开搜索')
  assert(document.querySelectorAll('[data-command-palette-trigger]').length === 1, '桌面只保留一个搜索入口')
  assert(title.textContent?.includes('交易日志') && forward.disabled, '日志标题应稳定，前进状态应匹配真实历史')
  assert(!titlebar.querySelector('[data-workspace-page="log"]'), '数据范围属于日志工具栏')
  const panelToggle = titlebar.querySelector<HTMLButtonElement>('[data-test-action]')!
  panelToggle.click()
  await nextFrame()
  const panel = document.querySelector<HTMLElement>('[data-window-panel]')!
  const withPanel = document.querySelector('main')!.getBoundingClientRect()
  assert(withPanel.width === pane.width - 180 && withPanel.right <= panel.getBoundingClientRect().left,
    '停靠窗格应占用独立列并给主内容留出边界')
  panelToggle.click()
  await nextFrame()
  assert(document.querySelector('main')!.getBoundingClientRect().width === pane.width,
    '关闭停靠窗格应归还全部内容宽度')
  async function verifySearchDialogAndDismiss() {
    await nextFrame()
    const input = document.querySelector<HTMLInputElement>('[role="dialog"][aria-label="搜索与命令"] [role="combobox"]')
    assert(input && search.getAttribute('aria-expanded') === 'true', '搜索应打开真实的命令面板并同步窗口工具栏状态')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextFrame()
    assert(!document.querySelector('[role="dialog"][aria-label="搜索与命令"]'), 'Esc 应关闭搜索')
  }
  search.click()
  assert(Object.is(opener, search), '搜索入口必须传递焦点返回目标')
  await verifySearchDialogAndDismiss()
  const mac = /Mac/.test(navigator.platform)
  assert(search.getAttribute('aria-keyshortcuts') === (mac ? '⌘K' : 'Ctrl+K'), '窗口搜索入口必须提示当前平台的默认组合键')
  search.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }))
  await verifySearchDialogAndDismiss()
  search.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true }))
  await verifySearchDialogAndDismiss()
  async function expectTitle(label: string, native = label) {
    for (let i = 0; i < 60 && document.title !== native + ' — Trader Atlas'; i++) await nextFrame()
    assert(document.title === native + ' — Trader Atlas' && title.textContent?.includes(label), '位置应同步到窗口及工具栏：' + label)
  }
  document.querySelector<HTMLAnchorElement>('[data-window-case]')!.click()
  await expectTitle('案例库')
  assert(!back.disabled, '进入案例后可以后退')
  back.click()
  await expectTitle('交易日志')
  assert(!forward.disabled, '回到日志后可以前进')
  forward.click()
  await expectTitle('案例库')
  back.click()
  await expectTitle('交易日志')
  document.querySelector<HTMLAnchorElement>('[data-window-settings]')!.click()
  await expectTitle('设置', '风险管理')
  const checkPreferredPosition = () => {
    if (window.innerWidth < 1100) assert(titlebar.contains(launcher()), '窄窗口应保持窗口栏入口')
    else assert(launcher().closest('.review-assistant-launcher'), '离开日志后应恢复右下角悬浮偏好')
  }
  checkPreferredPosition()
  setPosition('titlebar')
  await nextFrame()
  assert(titlebar.contains(launcher()), '设置页面应响应窗口栏偏好')
  setPosition('bottom-right')
  await nextFrame()
  checkPreferredPosition()
  assert(forward.disabled, '从历史中间切换页面应丢弃旧的前进分支')

  const nav = document.getElementById(toggle.getAttribute('aria-controls')!)!
  const toggleX = toggle.getBoundingClientRect().left
  nav.querySelector<HTMLElement>('a')!.focus()
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }))
  await nextFrame()
  assert(nav.inert && toggle.getAttribute('aria-expanded') === 'false', '快捷键须收起侧栏并移除其所有键盘入口')
  assert(document.activeElement === toggle && toggle.getBoundingClientRect().left === toggleX, '收起后焦点应回到固定的开关')
  assert(document.querySelector('main')!.clientWidth > pane.width, '收起后应把空间交还给当前页面')
  const input = document.querySelector<HTMLInputElement>('[aria-label="测试编辑"]')!
  input.focus()
  input.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }))
  await nextFrame()
  assert(nav.inert && document.activeElement === input, '在编辑区域输入快捷键不得收展侧栏')
  toggle.click()
  await nextFrame()
  assert(!nav.inert && title.textContent === '设置', '展开应恢复原导航并保留当前页面')

  search.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true, cancelable: true }))
  await expectTitle('周期复盘')
  assert(search.getAttribute('aria-expanded') === 'false', 'W 应进入周期复盘并保持搜索关闭')

  root.unmount()
  document.documentElement.style.removeProperty('--window-titlebar-height')
}

window.__desktopShellTest = run()
