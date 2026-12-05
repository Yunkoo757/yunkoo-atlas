import { nextFrame as waitForFrame, waitFor } from '../test/browserTiming'
import { MemoryAppRouter } from '@/test/fixtures/MemoryAppRouter'
import { createRoot } from 'react-dom/client'
import { Route, Routes } from 'react-router-dom'
import type { Trade } from '@/data/trades'
import {
  buildWeeklyReviewMetrics,
  createWeeklyReview,
} from '@/data/weeklyReviews'
import { useStore } from '@/store/useStore'
import { WeeklyReviewView } from '@/views/WeeklyReviewView'
import '@/styles/tokens.css'
import '@/styles/global.css'

declare global {
  interface Window {
    __weeklyReviewPresentationTest?: Promise<void>
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function makeTrade(weekStart: string): Trade {
  return {
    id: 'custom-label-trade',
    ref: 'TRD-CUSTOM',
    symbol: 'BTCUSDT',
    side: 'long',
    status: 'loss',
    conviction: 'medium',
    strategyId: 'strategy',
    tags: [],
    mistakeTags: ['追价', 'FOMO'],
    reviewStatus: 'reviewed',
    reviewCategory: 'mistake',
    tradeKind: 'live',
    liveStageId: useStore.getState().currentLiveStageId,
    entry: 100,
    exit: 90,
    size: 1,
    pnl: -100,
    cashCurrency: 'USD',
    rMultiple: -1,
    resultSource: 'pnl',
    openedAt: `${weekStart}T08:00:00.000Z`,
    closedAt: `${weekStart}T09:00:00.000Z`,
    note: '',
  }
}

async function run(): Promise<void> {
  const rootElement = document.getElementById('root')
  assert(rootElement, '缺少测试挂载节点')
  const previous = useStore.getState()
  const root = createRoot(rootElement)
  try {
    // 这两周都属于 ISO 2025 年，覆盖摘要、折线与周格的共同边界。
    const weekStart = '2025-01-06'
    const priorWeekStart = '2024-12-30'
    const trade = makeTrade(weekStart)
    const review = {
      ...createWeeklyReview(weekStart, previous.currentLiveStageId),
      status: 'completed' as const,
      executionScore: 2,
      riskScore: 2,
      emotionScore: 4,
      mistakeTags: ['情绪化', 'FOMO'],
      metricsSnapshot: buildWeeklyReviewMetrics([trade]),
      completedAt: new Date().toISOString(),
    }
    useStore.setState({
      trades: [trade],
      weeklyReviews: [review],
      liveStages: previous.liveStages.map((stage) => stage.id === previous.currentLiveStageId
        ? { ...stage, startsOn: priorWeekStart }
        : stage),
      display: { ...previous.display, privacyMode: true },
    })
    root.render(
      <MemoryAppRouter initialEntries={[`/weekly-review?week=${weekStart}&review=${encodeURIComponent(review.id)}`]}>
        <Routes><Route path="/weekly-review" element={<WeeklyReviewView />} /></Routes>
      </MemoryAppRouter>,
    )

    await waitFor(() => document.body.textContent?.includes('本周交易标签') ?? false, '自定义交易标签证据区未显示')
    const pageHead = document.querySelector<HTMLElement>('.wr-page-head')
    const content = document.querySelector<HTMLElement>('.wr-content')
    assert(pageHead && content, '周复盘缺少页头或正文轨道')
    const pageHeadRect = pageHead.getBoundingClientRect()
    const contentRect = content.getBoundingClientRect()
    assert(Math.abs(pageHeadRect.left - contentRect.left) < 1, '页头与正文左轨没有对齐')
    assert(Math.abs(pageHeadRect.width - contentRect.width) < 1, '页头与正文宽度没有对齐')
    assert(content.scrollWidth <= content.clientWidth + 1, '完成态正文不得越出阅读轨道')
    const elevatedSections = [...document.querySelectorAll<HTMLElement>('.wr-section')].filter((section) => {
      const style = getComputedStyle(section)
      return style.borderTopWidth !== '0px' && style.borderRadius !== '0px'
    })
    assert(elevatedSections.length <= 3, '周复盘保留了超过三块抬升章节')
    assert(!document.querySelector('.wr-progress-summary'), '完成态不应重复呈现进度摘要')
    assert(document.querySelector('.wr-document-status:has(svg)'), '完成状态与日期必须保留')
    assert(document.querySelector('.wr-toolbar button.ui-btn-ghost') && !document.querySelector('.wr-footer-action'), '操作必须集中在顶部，正文不得再有厚重吸底操作栏')
    assert(![...document.querySelectorAll<HTMLButtonElement>('.wr-tag-group button')].some((button) => button.textContent?.startsWith('FOMO')), '自定义交易标签不应成为统计选项')
    assert(document.querySelector('.wr-evidence-tags')?.textContent?.includes('FOMO×1'), '自定义标签及次数没有作为证据显示')
    const frozenPnl = [...document.querySelectorAll<HTMLElement>('.wr-metric')]
      .find((metric) => metric.textContent?.includes('净盈亏'))
    assert(frozenPnl?.textContent?.includes('****'), '隐私模式必须遮蔽周复盘冻结净盈亏')
    assert(!frozenPnl?.textContent?.includes('$100'), '隐私模式不得泄露周复盘冻结净盈亏')

    if (new URLSearchParams(location.search).get('visual') === 'review') await new Promise<void>(() => {})

    const yearButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '年度趋势')
    assert(yearButton, '年度趋势入口不存在')
    yearButton.click()
    await waitFor(() => document.body.textContent?.includes('再完成 1 次周复盘') ?? false, '单周数据没有说明形成趋势所需条件')
    assert(document.querySelector('.wr-page-head h1')?.textContent === '年度趋势', '年度页不得继续使用当前周日期作为主标题')
    const yearRail = document.querySelector<HTMLElement>('.wr-year')
    const trendScopeRow = document.querySelector<HTMLElement>('.wr-trend-scope')
    const yearSummary = document.querySelector<HTMLElement>('.wr-year-summary')
    assert(yearRail && trendScopeRow && yearSummary, '年度页缺少统一内容轨道')
    const yearRailRect = yearRail.getBoundingClientRect()
    assert(Math.abs(trendScopeRow.getBoundingClientRect().right - yearRailRect.right) < 1, '阶段范围没有对齐年度内容轨道右缘')
    assert(Math.abs(yearSummary.getBoundingClientRect().left - yearRailRect.left) < 1, '年度摘要没有对齐年度内容轨道')
    assert(document.body.textContent?.includes('2.7'), '趋势起点评分没有保留一位小数')
    assert(!document.querySelector('.wr-chart'), '只有一周数据时不应绘制折线图')
    assert(document.querySelector('.wr-year-summary')?.textContent?.includes('情绪化'), '年度最常见错误没有使用固定分类')
    assert(!document.querySelector('.wr-year-summary')?.textContent?.includes('FOMO'), '自定义标签污染了年度最常见错误')

    const otherStageReview = {
      ...createWeeklyReview(weekStart, 'stage-other'),
      status: 'completed' as const,
      executionScore: 4,
      riskScore: 4,
      emotionScore: 4,
    }
    useStore.setState((state) => ({ weeklyReviews: [...state.weeklyReviews, otherStageReview] }))
    await waitFor(() => !document.querySelector('.wr-chart'), '默认当前阶段趋势混入了其他阶段')
    const trendScope = document.querySelector<HTMLButtonElement>('[aria-label="年度趋势阶段范围"]')
    assert(trendScope, '年度趋势缺少阶段范围选择器')
    const reviewsBeforeScopeChange = JSON.stringify(useStore.getState().weeklyReviews)
    trendScope.click()
    await waitFor(() => document.querySelector('.ui-select-menu') !== null, '趋势范围菜单没有打开')
    const allStagesOption = [...document.querySelectorAll<HTMLButtonElement>('.ui-select-option')]
      .find((option) => option.textContent?.trim() === '全部阶段')
    assert(allStagesOption, '趋势范围菜单缺少全部阶段')
    allStagesOption.click()
    await waitFor(
      () => document.querySelector('.wr-year-summary')?.textContent?.includes('3.3') ?? false,
      '全部阶段同周数据必须聚合为一个带 stage 维度的趋势点',
    )
    assert(!document.querySelector('.wr-chart'), '同周多 stage 聚合后仍只能产生一个周趋势点')
    assert(document.querySelector('.wr-year-summary')?.textContent?.includes('2周'), '全部阶段摘要必须保留两个阶段的完成记录')
    assert(JSON.stringify(useStore.getState().weeklyReviews) === reviewsBeforeScopeChange, '切换趋势范围不得修改复盘实体')
    trendScope.click()
    await waitFor(() => document.querySelector('.ui-select-menu') !== null, '趋势范围菜单没有重新打开')
    const currentStageName = previous.liveStages.find((stage) => stage.id === previous.currentLiveStageId)?.name
    assert(currentStageName, '测试资料缺少当前阶段名称')
    const currentStageOption = [...document.querySelectorAll<HTMLButtonElement>('.ui-select-option')]
      .find((option) => option.textContent?.trim() === currentStageName)
    assert(currentStageOption, '趋势范围菜单缺少当前阶段')
    currentStageOption.click()
    await waitFor(() => !document.querySelector('.wr-chart'), '切回当前阶段后趋势仍混入其他阶段')
    useStore.setState((state) => ({
      weeklyReviews: state.weeklyReviews.filter((item) => item.id !== otherStageReview.id),
    }))

    useStore.getState().upsertWeeklyReview({
      ...createWeeklyReview(priorWeekStart, previous.currentLiveStageId),
      status: 'completed',
      executionScore: 3,
      riskScore: 3,
      emotionScore: 3,
      completedAt: '2025-01-06T12:00:00.000Z',
    })
    await waitFor(
      () => Boolean(document.querySelector('.wr-chart svg')),
      '第二个完成周出现后应按需载入年度评分折线图',
    )
    const annualRail = document.querySelector<HTMLElement>('.wr-year')
    const heatmap = document.querySelector<HTMLElement>('.wr-heatmap')
    assert(annualRail && heatmap, '年度评分趋势必须保留全年周格')
    assert(document.querySelector('#weekly-trend-title')?.textContent?.includes('2025'), '跨年折线应使用同一 ISO 周年')
    const annualCells = [...heatmap.querySelectorAll('i')]
    assert(annualCells.length === 52 && annualCells[0].classList.contains('is-filled') &&
      annualCells[1].classList.contains('is-filled') && heatmap.querySelectorAll('i.is-filled').length === 2,
      '年度节奏必须在 2025 年的前两格展示 12 月 30 日和 1 月 6 日')
    assert(yearSummary.textContent?.includes('2周'), '年度摘要必须纳入周格中的同两周')
    const savedRailWidth = annualRail.style.width
    try {
      // Reproduce the actual content widths around the desktop shell's breakpoint.
      // The outer scroller is wider than this rail because of its insets and scrollbar.
      for (const width of [481, 564, 569, 574, 580, 621]) {
        annualRail.style.width = `${width}px`
        await waitForFrame()
        await waitForFrame()
        const cells = [...heatmap.querySelectorAll<HTMLElement>('i')]
        const bounds = heatmap.getBoundingClientRect()
        assert(cells.length >= 52 && cells.length <= 53, '年度节奏必须保留完整的 52 或 53 周')
        assert(heatmap.scrollWidth <= heatmap.clientWidth + 1, `${width}px 年度周格不得横向溢出`)
        assert(annualRail.scrollWidth <= annualRail.clientWidth + 1, `${width}px 年度内容轨道不得横向溢出`)
        for (const cell of cells) {
          const rect = cell.getBoundingClientRect()
          assert(rect.width >= 8 && Math.abs(rect.width - rect.height) < 1, `${width}px 周格必须保持可见方格`)
          assert(rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1, `${width}px 全部周格必须位于内容轨道内`)
        }
      }
    } finally {
      annualRail.style.width = savedRailWidth
    }
    const reviewTab = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '本周复盘')
    assert(reviewTab, '本周复盘入口不存在')
    reviewTab.click()
    await waitFor(() => Boolean(document.querySelector('.wr-document-status:has(svg)')), '本周复盘页缺少完成状态')
    await waitFor(() => Boolean(document.querySelector('.wr-history')), '有两条以上记录时必须显示左栏')
    document.querySelector<HTMLDetailsElement>('.wr-record-picker')!.open = true
    await waitForFrame()
    const rail = document.querySelector<HTMLElement>('.wr-history')
    const week = document.querySelector<HTMLElement>('.wr-history-week')
    const stage = document.querySelector<HTMLElement>('.wr-history-stage')
    assert(rail && week && stage, '左栏缺少周标识或阶段名结构')
    assert(rail.getBoundingClientRect().width >= 168, '左栏在常用桌面宽度下必须可读')
    assert(getComputedStyle(week).whiteSpace === 'nowrap', '周标识不得逐字换行')
    const progress = document.querySelector<HTMLElement>('.wr-document-status:has(svg)')
    const sectionHead = document.querySelector<HTMLElement>('#weekly-action-title')
    const alignedPageHead = document.querySelector<HTMLElement>('.wr-page-head')
    assert(alignedPageHead && progress && sectionHead, '页头、进度或章节标题缺失')
    assert(
      Math.abs(alignedPageHead.getBoundingClientRect().left - sectionHead.getBoundingClientRect().left) < 1,
      '主内容标题与章节标题必须对齐到同一阅读轨道',
    )
  } finally {
    if (!new URLSearchParams(location.search).has('visual')) {
      root.unmount()
      useStore.setState({
        trades: previous.trades,
        weeklyReviews: previous.weeklyReviews,
        liveStages: previous.liveStages,
        display: previous.display,
      })
    }
  }
}

window.__weeklyReviewPresentationTest = run()
