import { createRoot } from 'react-dom/client'
import type { Strategy } from '@/data/strategies'
import type { Trade } from '@/data/trades'
import { TradeRow } from '@/components/trades/TradeRow'
import '@/styles/tokens.css'
import '@/styles/global.css'
import './TradeList.css'

declare global {
  interface Window {
    __tradeRowPresentationBrowserTest: Promise<void>
    __atlasBrowserWaitForActions: () => Promise<void>
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function frame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

async function waitForOverflowTooltip(): Promise<HTMLElement | undefined> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const tooltip = [...document.querySelectorAll<HTMLElement>('[role="tooltip"]')]
      .find((item) => item.textContent?.includes('追单') && item.textContent.includes('普通标签'))
    if (tooltip) return tooltip
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return undefined
}

const strategy: Strategy = {
  id: 'row-presentation-strategy',
  name: '行展示策略',
  icon: 'target',
  color: '#5e6ad2',
}

function trade(id: string): Trade {
  return {
    id,
    ref: `ROW-${id.toUpperCase()}`,
    symbol: 'XAUUSD',
    side: 'long',
    status: 'missed',
    conviction: 'medium',
    strategyId: strategy.id,
    tags: ['普通标签'],
    mistakeTags: ['追单'],
    session: 'New York',
    reviewStatus: 'unreviewed',
    reviewCategory: 'normal',
    tradeKind: 'live',
    entry: 100,
    exit: null,
    size: 1,
    pnl: null,
    rMultiple: null,
    openedAt: '2026-07-31T09:00:00',
    closedAt: '2026-07-31T10:00:00',
    missReason: 'hesitation',
    note: '<p>行展示 fixture</p>',
  }
}

function Fixture() {
  return (
    <div className="trade-list">
      <TradeRow
        trade={trade('default')}
        strategies={[strategy]}
        selected={false}
        focused={false}
        starred={false}
        onOpen={() => {}}
        onSelect={() => {}}
        onToggleStar={() => {}}
      />
      <TradeRow
        trade={trade('focused')}
        strategies={[strategy]}
        selected={false}
        focused
        starred={false}
        onOpen={() => {}}
        onSelect={() => {}}
        onToggleStar={() => {}}
      />
      <TradeRow
        trade={trade('selected')}
        strategies={[strategy]}
        selected
        focused={false}
        starred={false}
        onOpen={() => {}}
        onSelect={() => {}}
        onToggleStar={() => {}}
      />
    </div>
  )
}

function assertDefaultRowHoverUsesHoverToken(defaultRow: HTMLElement): void {
  const hoverTokenProbe = document.createElement('div')
  hoverTokenProbe.style.backgroundColor = 'var(--surface-row-hover)'
  document.body.append(hoverTokenProbe)

  try {
    assert(
      getComputedStyle(defaultRow, '::after').backgroundColor === getComputedStyle(hoverTokenProbe).backgroundColor,
      '默认行悬停底色必须等于 --surface-row-hover 的计算色',
    )
  } finally {
    hoverTokenProbe.remove()
  }
}

function computedColorFor(variable: string): string {
  const probe = document.createElement('span')
  probe.style.color = `var(${variable})`
  document.body.append(probe)
  try {
    return getComputedStyle(probe).color
  } finally {
    probe.remove()
  }
}

function computedBorderColorFor(variable: string): string {
  const probe = document.createElement('span')
  probe.style.border = `1px solid var(${variable})`
  document.body.append(probe)
  try {
    return getComputedStyle(probe).borderTopColor
  } finally {
    probe.remove()
  }
}

function assertContextHierarchy(row: HTMLElement): void {
  const status = row.querySelector<HTMLElement>('.status-icon')!
  const side = row.querySelector<HTMLElement>('.side-tag.is-quiet')!
  const strategyEntry = row.querySelector<HTMLElement>('.trade-row-strategy')!
  const mistake = row.querySelector<HTMLElement>('.trade-row-context > .is-mistake')!
  const session = row.querySelector<HTMLElement>('.trade-row-context > .is-session')!
  const ordinary = row.querySelector<HTMLElement>('.trade-row-context > .is-tag')!
  assert(status && side && strategyEntry && mistake && session && ordinary, '列表层级 fixture 必须包含完整上下文')

  assert(getComputedStyle(status).opacity === getComputedStyle(row).getPropertyValue('--list-status-opacity-rest').trim(), '静止状态图标必须以令牌化透明度退后')
  assert(getComputedStyle(side).color === computedColorFor('--direction-list-long'), '方向文字必须消费列表专用色')
  assert(getComputedStyle(ordinary).color === computedColorFor('--list-text-context'), '普通标签必须使用列表上下文灰阶')
  assert(getComputedStyle(ordinary).borderTopColor === 'rgba(0, 0, 0, 0)', '普通标签不得绘制胶囊轮廓')
  assert(getComputedStyle(session).borderTopColor === 'rgba(0, 0, 0, 0)', '时段信息不得绘制胶囊轮廓')
  const mistakeStyle = getComputedStyle(mistake)
  assert(mistakeStyle.color === computedColorFor('--diagnostic-text'), '诊断标签使用暖色诊断文字')
  assert(mistakeStyle.backgroundColor === computedColorFor('--diagnostic-bg'), '错误标签使用半透明砖红诊断底色')
  assert(mistakeStyle.borderTopColor === computedBorderColorFor('--diagnostic-border'), '错误标签使用同色系诊断边框')
  assert(
    getComputedStyle(strategyEntry).borderTopColor === computedBorderColorFor('--list-interactive-border-rest'),
    '策略入口必须消费统一的列表交互边界令牌',
  )
}

async function run(): Promise<void> {
  const rootElement = document.getElementById('root')
  assert(rootElement, '缺少测试挂载节点')
  const root = createRoot(rootElement)

  try {
    root.render(<Fixture />)
    await frame()
    await frame()

    const defaultRow = document.querySelector<HTMLElement>('[data-trade-id="default"]')!
    const focusedRow = document.querySelector<HTMLElement>('[data-trade-id="focused"]')!
    const selectedRow = document.querySelector<HTMLElement>('[data-trade-id="selected"]')!
    const overlay = focusedRow.querySelector<HTMLButtonElement>('.trade-row-open')!
    assert(defaultRow && focusedRow && selectedRow && overlay, '三种标准行状态必须完整渲染')

    await window.__atlasBrowserWaitForActions()
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert(defaultRow.matches(':hover'), '浏览器 runner 必须执行声明的 Playwright hover()')
    assertDefaultRowHoverUsesHoverToken(defaultRow)
    assert(getComputedStyle(focusedRow, '::after').backgroundColor === 'rgba(0, 0, 0, 0)', '程序焦点不得留下悬空短线或整行底色')

    document.documentElement.dataset.keyboardNavigation = 'true'
    overlay.focus()

    assert(overlay.matches(':focus-visible'), 'fixture 必须进入可见焦点态')
    assert(getComputedStyle(overlay).outlineStyle === 'none', '整行入口不得绘制焦点外框')
    assert(getComputedStyle(focusedRow).boxShadow === 'none', '焦点行不得绘制亮边')
    assert(getComputedStyle(focusedRow, '::after').backgroundColor === 'rgba(0, 0, 0, 0)', '键盘焦点不得添加行底色')
    assert(getComputedStyle(focusedRow, '::after').boxShadow === 'none', '键盘焦点不得添加内描边')
    assert(getComputedStyle(selectedRow, '::after').backgroundColor === 'rgba(0, 0, 0, 0)', '多选不得改变整行底色')
    assert(selectedRow.querySelector('.selection-box.is-selected'), '多选仍必须由复选框表达')
    assertContextHierarchy(selectedRow)
    const visibleTag = selectedRow.querySelector<HTMLButtonElement>('.trade-row-context > .is-tag')!
    assert(getComputedStyle(visibleTag).pointerEvents === 'auto', '可见标签必须能够响应实际鼠标悬停')
    assert(visibleTag.scrollWidth <= visibleTag.clientWidth + 1, '可见标签不得裁切内容')

    const context = selectedRow.querySelector<HTMLElement>('.trade-row-context')!
    for (let attempt = 0; attempt < 30 && context.querySelector('.trade-row-more:not([data-more-measure])'); attempt += 1) await frame()
    assert(context.querySelectorAll(':scope > .trade-row-context-item').length === 3, '短策略与短标签有足够空间时必须全部展示')
    assert(!context.querySelector(':scope > .trade-row-more'), '全部放得下时不得提前显示 +N')
    context.style.flex = '0 0 70px'
    for (let attempt = 0; attempt < 30 && !context.querySelector(':scope > .trade-row-more'); attempt += 1) await frame()

    const visibleOverflow = [...selectedRow.querySelectorAll<HTMLElement>('.trade-row-context > .trade-row-more')]
      .find((item) => getComputedStyle(item).display !== 'none')
    assert(visibleOverflow, '标签溢出计数必须按当前宽度显示')
    assert(getComputedStyle(visibleOverflow).pointerEvents === 'auto', '标签溢出计数必须接收悬浮与键盘事件')
    const originalLeft = visibleOverflow.getBoundingClientRect().left
    visibleOverflow.scrollIntoView({ block: 'nearest', inline: 'center' })
    visibleOverflow.focus()
    assert(context.scrollLeft === 0, '聚焦溢出计数时，测量副本不能将可见标签挤出视口')
    assert(Math.abs(visibleOverflow.getBoundingClientRect().left - originalLeft) < 1, '溢出提示的锚点应保持在原处')
    const overflowTooltip = await waitForOverflowTooltip()
    assert(overflowTooltip, '标签溢出提示必须列出被省略的错误标签与普通标签')
    context.style.flex = ''
    for (let attempt = 0; attempt < 30 && context.querySelector(':scope > .trade-row-more'); attempt += 1) await frame()
    assert(!context.querySelector(':scope > .trade-row-more'), '放大后必须重新展示标签')
    assert(document.activeElement === selectedRow.querySelector('.trade-row-open'), '+N 消失时焦点须回到当前行而非页面正文')
    assert(!context.querySelector('.trade-row-context-measure [tabindex]'), '测量副本不得引入重复键盘入口')

    const existingRowHeight = defaultRow.getBoundingClientRect().height
    let opened = 0
    root.render(
      <div className="trade-list">
        <TradeRow
          trade={{ ...trade('case'), tradeKind: 'case', note: '<h2>回踩确认后入场</h2><p>保留原有正文。</p>' }}
          strategies={[strategy]}
          selected={false}
          focused={false}
          starred={false}
          onOpen={() => { opened += 1 }}
          onSelect={() => {}}
          onToggleStar={() => {}}
        />
        <TradeRow
          trade={{
            ...trade('case-screenshots'),
            tradeKind: 'case',
            note: '',
            sourceNoteHtml: '<img src="journal-asset://1"><img src="journal-asset://2">',
          }}
          strategies={[strategy]}
          selected={false}
          focused={false}
          starred={false}
          onOpen={() => {}}
          onSelect={() => {}}
          onToggleStar={() => {}}
        />
      </div>,
    )
    await frame()
    await frame()
    const caseRow = document.querySelector<HTMLElement>('[data-trade-id="case"]')!
    const caseButton = caseRow?.querySelector<HTMLButtonElement>('button.trade-row-symbol-main')
    assert(caseButton, '案例名称必须提供可聚焦的预览入口')
    assert(!caseRow.textContent?.includes('回踩确认后入场'), '案例列表只在预览中展示正文摘要')
    const screenshotCase = document.querySelector('[data-trade-id="case-screenshots"]')
    assert(screenshotCase && !/来源复盘|张截图/.test(screenshotCase.textContent ?? ''), '仅有截图的案例不在列表显示来源提示和截图数量')
    assert(caseRow.getBoundingClientRect().height === existingRowHeight, '案例预览不得增加列表行高')
    caseButton.focus()
    for (let attempt = 0; attempt < 60 && !document.querySelector('.case-content-preview'); attempt += 1) await frame()
    assert(document.querySelector('.case-content-preview')?.textContent?.includes('回踩确认后入场'), '键盘聚焦必须显示原有案例摘要')
    caseButton.click()
    assert(opened === 1, '案例预览入口必须保留点击打开详情的操作')
    caseRow.querySelector<HTMLButtonElement>('.trade-row-context > .trade-row-context-item')!.click()
    assert(Number(opened) === 2, '点击可见标签必须继续打开当前详情')
  } finally {
    delete document.documentElement.dataset.keyboardNavigation
    root.unmount()
  }
}

window.__tradeRowPresentationBrowserTest = run()
