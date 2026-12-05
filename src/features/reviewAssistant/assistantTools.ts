import type { QuickNote } from '@/data/quickNotes'
import { textFromQuickNoteHtml } from '@/data/quickNotes'
import type { Strategy } from '@/data/strategies'
import { MISS_REASON_META, type Conviction, type MissReason, type ReviewStatus, type Trade } from '@/data/trades'
import { formatWeeklyReviewRange, weekStartFor, type WeeklyReview } from '@/data/weeklyReviews'
import type { BacktestProject } from '@/lib/backtestProjects'
import { resolveTradeCashCurrencyFact } from '@/lib/cashCurrency'
import { fmtPrice } from '@/lib/format'
import { listHistoricalTags, previewTagRename } from '@/lib/tagLibrary'
import { getTradingDayKey } from '@/lib/periods'
import { closedTradingDayKey } from '@/lib/riskBudget'
import { isExecutedClosed, isMissed } from '@/lib/tradeStatus'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'
import { resolveTradeTruth } from '@/lib/tradeTruth'
import { getTradeSessionMeta, normalizeSession } from '@/lib/tradeView'
import type { LegacyCashCurrencyAssumption } from '@/storage/types'
import type {
  AgentToolDef, AssistantMetricBarItem, AssistantMetricChart, AssistantNoteDraftProposal, AssistantWorkbenchProposal,
} from './agentContracts'
import type { AgentActionDiffLine, AgentActionItem } from './agentActionPlan'
import { journalFacts } from './journalFacts'
import { tradePositionEvidence } from './positionEvidence'
import { tradePriceEvidence } from './priceEvidence'
import { recordedReentryTimes } from './reentryDiagnosis'
import { extractTradeAssetIds } from './tradeImageEvidence'
import { verifyRecentCommitments } from './traderMemory'

export const ASSISTANT_AGENT_TOOLS: AgentToolDef[] = [
  // —— L0 只读查库与探索 ——
  {
    type: 'function',
    function: {
      name: 'query_trades',
      description: '查询交易日志或案例库记录（突破 36 条上限），支持按当前列表勾选项、日期区间、品种、策略、时段、状态、错因、是否缺正文过滤及排序。',
      parameters: {
        type: 'object',
        properties: {
          selectedOnly: { type: 'boolean', description: '仅查用户在列表页当前勾选中的记录' },
          tradeKind: { type: 'string', enum: ['live', 'paper', 'case', 'all'], description: '记录类型，默认 live' },
          fromDay: { type: 'string', description: '起始日期 YYYY-MM-DD' },
          toDay: { type: 'string', description: '截止日期 YYYY-MM-DD' },
          symbol: { type: 'string', description: '品种代码，如 EURUSD、BTCUSDT、XAUUSD' },
          strategyName: { type: 'string', description: '策略名称关键字' },
          session: { type: 'string', description: '交易时段关键字，如 纽约、伦敦、亚盘' },
          status: { type: 'string', enum: ['win', 'loss', 'breakeven', 'missed', 'open', 'closed', 'all'] },
          mistakeTag: { type: 'string', description: '错因标签关键字' },
          missingNoteOnly: { type: 'boolean', description: '仅筛选缺少复盘文字正文的记录' },
          sortBy: { type: 'string', enum: ['date_desc', 'pnl_asc', 'pnl_desc', 'r_asc', 'r_desc'] },
          limit: { type: 'number', description: '最多返回条数，默认 20，上限 40' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compute_metrics',
      description: '使用 Atlas 规范统计口径计算胜率、USD 净盈亏、平均 R；传入 groupBy 时自动生成可视化对比图卡片。',
      parameters: {
        type: 'object',
        properties: {
          fromDay: { type: 'string' },
          toDay: { type: 'string' },
          symbol: { type: 'string' },
          strategyName: { type: 'string' },
          session: { type: 'string' },
          groupBy: { type: 'string', enum: ['none', 'strategy', 'session', 'symbol', 'week'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_trade_detail',
      description: '按编号（如 TRD-368、CAS-12）查询单笔完整执行数据、止损、滑点、佣金、笔记纯文本与截图数。',
      parameters: {
        type: 'object',
        properties: { ref: { type: 'string' } },
        required: ['ref'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_weekly_reviews',
      description: '查询最近周复盘的内容、评分、下周承诺、验收标准及次周客观执行验收数据。',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: '默认 4，最多 8' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_similar_cases',
      description: '在案例库中按品种、策略、方向或关键词检索相似正例/错题案例供对照复盘。',
      parameters: {
        type: 'object',
        properties: {
          symbol: { type: 'string' },
          strategyName: { type: 'string' },
          side: { type: 'string', enum: ['long', 'short'] },
          keyword: { type: 'string' },
          limit: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_quick_notes',
      description: '检索用户的随记（QuickNotes），支持关键词搜索标题与正文。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '可选搜索词' },
          limit: { type: 'number', description: '默认 8，最多 15' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_tags_and_backtests',
      description: '查看标签库（预置普通标签、预置错因标签、历史未纳入标签）及回测项目概览，用于标签清理或全局盘点。',
      parameters: { type: 'object', properties: {} },
    },
  },
  // —— L0 工作台导航与筛选联动 ——
  {
    type: 'function',
    function: {
      name: 'control_workspace',
      description: '生成一键跳转与筛选控制按钮，让用户一键打开交易日志/看板/案例库/周复盘/统计分析/随记并应用指定筛选条件。',
      parameters: {
        type: 'object',
        properties: {
          label: { type: 'string', description: '按钮文案，如「查看本周亏损单」' },
          target: { type: 'string', enum: ['trades', 'board', 'cases', 'weekly-review', 'dashboard', 'quick-notes'] },
          status: { type: 'string', enum: ['win', 'loss', 'breakeven', 'missed', 'open'] },
          symbol: { type: 'string' },
          strategyName: { type: 'string' },
          period: { type: 'string', enum: ['this-week', 'this-month', 'all'] },
        },
        required: ['label'],
      },
    },
  },
  // —— L1/L2 实操执行工具（统一进入「执行计划卡」，支持勾选、Diff 预览、原子执行与整批撤销）——
  {
    type: 'function',
    function: {
      name: 'plan_update_trades',
      description: '【L1 轻量可逆操作】批量修改 1~N 笔交易/案例的属性：交易时段、周期、策略、心理、信心等级、复盘状态、增删标签/错因、加星标或设重点案例。',
      parameters: {
        type: 'object',
        properties: {
          refs: { type: 'array', items: { type: 'string' }, description: '目标编号数组，如 ["TRD-368","TRD-369"]' },
          session: { type: 'string', description: '如 亚盘 / 伦敦盘 / 纽约盘 / New York / London / Asia' },
          timeframe: { type: 'string', description: '如 15M / 1H / 4H / 1D' },
          strategyName: { type: 'string', description: '已有策略名称' },
          psychology: { type: 'string', description: '如 冷静 / 犹豫 / FOMO / 报复性交易' },
          conviction: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'], description: '信心等级' },
          reviewStatus: { type: 'string', enum: ['unreviewed', 'reviewed', 'focus'] },
          addTags: { type: 'array', items: { type: 'string' } },
          removeTags: { type: 'array', items: { type: 'string' } },
          addMistakeTags: { type: 'array', items: { type: 'string' } },
          removeMistakeTags: { type: 'array', items: { type: 'string' } },
          starred: { type: 'boolean' },
          focusCase: { type: 'boolean' },
          reason: { type: 'string', description: '简述修改依据（供用户在执行计划卡核对）' },
        },
        required: ['refs'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_append_trade_note',
      description: '【L2 需确认】为指定交易或案例追加结构化复盘正文（支持语音整理、看图复盘起稿），可同时建议补充普通标签或错因标签。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          noteMarkdown: { type: 'string', description: '简洁结构化复盘正文' },
          addTags: { type: 'array', items: { type: 'string' } },
          addMistakeTags: { type: 'array', items: { type: 'string' } },
        },
        required: ['ref', 'noteMarkdown'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_create_trade',
      description: '【L2 需确认】根据用户口述新建一条「计划中交易(planned)」或「错过机会(missed)」。严禁直接创建持仓中(open)以严守开仓风控门禁。',
      parameters: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: '品种代码，如 EURUSD、XAUUSD、BTCUSDT' },
          side: { type: 'string', enum: ['long', 'short'] },
          status: { type: 'string', enum: ['planned', 'missed'] },
          strategyName: { type: 'string', description: '已有策略名称' },
          session: { type: 'string' },
          timeframe: { type: 'string' },
          missReason: { type: 'string', enum: ['hesitation', 'away', 'limit-unfilled', 'fear', 'other'], description: '仅 missed 时可用' },
          noteMarkdown: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          mistakeTags: { type: 'array', items: { type: 'string' } },
        },
        required: ['symbol', 'side', 'status'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_create_case',
      description: '【L2 需确认】从指定交易提炼一条新案例（关联原交易），写入抽离的结构条件、触发点与教训。',
      parameters: {
        type: 'object',
        properties: {
          sourceRef: { type: 'string', description: '原交易编号，如 TRD-368' },
          title: { type: 'string', description: '案例标题' },
          noteMarkdown: { type: 'string', description: '案例分析正文' },
          addTags: { type: 'array', items: { type: 'string' } },
          addMistakeTags: { type: 'array', items: { type: 'string' } },
        },
        required: ['sourceRef', 'title', 'noteMarkdown'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_fill_weekly_review',
      description: '【L2 需确认】整套填充指定周次的周复盘草稿：本周判断正文、执行/风控/情绪评分(1-5)、优势/错因标签、下周唯一行动与验收标准。',
      parameters: {
        type: 'object',
        properties: {
          weekStart: { type: 'string', description: '该周周一 YYYY-MM-DD，省略则默认本周' },
          contentMarkdown: { type: 'string', description: '本周判断与复盘总结正文' },
          executionScore: { type: 'number', description: '1-5' },
          riskScore: { type: 'number', description: '1-5' },
          emotionScore: { type: 'number', description: '1-5' },
          strengthTags: { type: 'array', items: { type: 'string' } },
          mistakeTags: { type: 'array', items: { type: 'string' } },
          commitmentText: { type: 'string', description: '下周要做的一件事' },
          commitmentCriteria: { type: 'string', description: '可逐笔核对的验收标准' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_create_quick_note',
      description: '【L1 轻量可逆操作】新建一条随记（盘面观察、纪律反思或复盘灵感）。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          contentMarkdown: { type: 'string' },
          pinned: { type: 'boolean' },
        },
        required: ['title', 'contentMarkdown'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_rename_tag',
      description: '【L2 需确认】全局重命名或合并标签库中的一个已有预置标签（会自动同步所有关联交易与历史记录）。',
      parameters: {
        type: 'object',
        properties: {
          tagKind: { type: 'string', enum: ['general', 'mistake'] },
          from: { type: 'string', description: '原预置标签名' },
          to: { type: 'string', description: '新标签名（若已存在则合并）' },
        },
        required: ['tagKind', 'from', 'to'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_delete_tag',
      description: '【L2 需确认】将某个标签从所有相关交易/案例记录中批量移除，并可同时从标签库预设中删除（执行后支持一键整批撤销）。适合「去掉某标签」「删掉无意义标签」等指令。',
      parameters: {
        type: 'object',
        properties: {
          tag: { type: 'string', description: '要移除或删除的标签名' },
          tagKind: { type: 'string', enum: ['general', 'mistake'], description: '普通标签 general 或错因标签 mistake；不确定可省略自动检测' },
          removeFromTrades: { type: 'boolean', description: '是否从全部带有该标签的记录中移除，默认 true' },
          removeFromPresets: { type: 'boolean', description: '是否同时从标签库预设候选删除，默认 true' },
          reason: { type: 'string', description: '清理说明' },
        },
        required: ['tag'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_move_to_trash',
      description: '【L2 需确认】将指定交易或案例软移入回收站（可恢复；严禁永久彻底删除）。',
      parameters: {
        type: 'object',
        properties: {
          refs: { type: 'array', items: { type: 'string' } },
          reason: { type: 'string' },
        },
        required: ['refs'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'plan_update_playbook',
      description: '【L1 轻量可逆操作】当用户要求记住某条个人交易规则/纪律偏好时，追加或更新其长期交易系统手册（Playbook）。',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['append', 'replace'], description: '默认 append 追加新规则' },
          content: { type: 'string', description: '规则内容' },
        },
        required: ['content'],
      },
    },
  },
]

export const TOOL_STEP_LABELS: Record<string, string> = {
  query_trades: '检索全库交易记录',
  compute_metrics: '核算绩效与对比统计',
  get_trade_detail: '核对单笔执行与笔记',
  get_weekly_reviews: '核对历史周复盘与承诺',
  find_similar_cases: '检索案例库对照样本',
  query_quick_notes: '检索随记内容',
  inspect_tags_and_backtests: '盘点标签库与回测项目',
  control_workspace: '准备页面跳转与筛选',
  plan_update_trades: '规划批量属性与标签修改',
  plan_append_trade_note: '规划复盘正文起稿',
  plan_create_trade: '规划新建记录草稿',
  plan_create_case: '规划提炼案例草稿',
  plan_fill_weekly_review: '规划周复盘整套草稿',
  plan_create_quick_note: '规划新建随记',
  plan_rename_tag: '规划全局标签合并重命名',
  plan_delete_tag: '规划批量移除与删除标签',
  plan_move_to_trash: '规划移入回收站',
  plan_update_playbook: '规划更新交易系统手册',
  // 兼容旧工具名
  propose_workbench_filter: '生成工作台筛选联动',
  propose_note_draft: '整理结构化复盘草稿',
}

export interface ToolExecutionEnv {
  trades: readonly Trade[]
  strategies: readonly Strategy[]
  weeklyReviews: readonly WeeklyReview[]
  quickNotes: readonly QuickNote[]
  backtestProjects: readonly BacktestProject[]
  tagPresets: readonly string[]
  mistakeTagPresets: readonly string[]
  selectedIds?: readonly string[]
  librarySession: number
  stageId: string
  readScope?: { stageId?: string; fromDay?: string; toDay?: string; symbol?: string; recordIds?: readonly string[] }
  currentTradingDayKey: string
  startHour: number
  legacyCurrency: LegacyCashCurrencyAssumption | null
}

export interface ToolExecutionSideEffects {
  charts: AssistantMetricChart[]
  workbenchProposal?: AssistantWorkbenchProposal
  noteDraft?: AssistantNoteDraftProposal
  actionItems: AgentActionItem[]
  referencedTrades: Trade[]
}

function tradeDayKey(trade: Trade): string {
  return trade.closedTradingDayKey ?? trade.closedAt?.slice(0, 10) ?? trade.openedAt.slice(0, 10)
}

function summarizeTradeRow(trade: Trade, strategyNames: Map<string, string>) {
  const truth = resolveTradeTruth(trade)
  const usdEligible = truth.isResultComplete && !truth.hasConflict && resolveTradeCashCurrencyFact(trade).isUsdEligible
  const prices = tradePriceEvidence(trade)
  const session = getTradeSessionMeta(trade)?.label ?? null
  const plainNote = stripNoteToPlainText(trade.note).trim()
  return {
    ref: trade.ref,
    kind: trade.tradeKind,
    symbol: trade.symbol,
    side: trade.side,
    status: trade.status,
    reviewStatus: trade.reviewStatus,
    day: tradeDayKey(trade),
    strategy: strategyNames.get(trade.strategyId) ?? null,
    session,
    timeframe: trade.timeframe ?? null,
    netUsd: usdEligible ? trade.pnl : null,
    r: truth.isResultComplete && !truth.hasConflict ? trade.rMultiple : null,
    actualStopPips: prices.actualStopPips,
    quoteActualStop: prices.quoteStopPoints?.actual ?? null,
    mistakeTags: trade.mistakeTags ?? [],
    tags: trade.tags ?? [],
    hasNote: Boolean(plainNote),
    imageCount: extractTradeAssetIds(trade.note).length,
  }
}

function clampScore(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const rounded = Math.round(value)
  return rounded >= 1 && rounded <= 5 ? rounded : undefined
}

function cleanStringArray(input: unknown, max = 8): string[] | undefined {
  if (!Array.isArray(input)) return undefined
  const out = [...new Set(input.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).map(x => x.trim().slice(0, 32)))].slice(0, max)
  return out.length ? out : undefined
}

export function executeAssistantTool(
  name: string,
  rawArgs: string,
  env: ToolExecutionEnv,
  sideEffects: ToolExecutionSideEffects,
): string {
  let args: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(rawArgs || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>
  } catch {
    return JSON.stringify({ error: '工具参数不是有效 JSON，请修正后重试。' })
  }

  const strategyNames = new Map(env.strategies.map(s => [s.id, s.name]))
  const activeTrades = env.trades.filter(trade => !trade.deletedAt)
  const tradeByRef = new Map(activeTrades.map(t => [t.ref.toUpperCase(), t]))
  const readScope = env.readScope
  const visibleIds = readScope?.recordIds ? new Set(readScope.recordIds) : undefined
  const stageId = readScope?.stageId ?? env.stageId
  const readTradingDay = (trade: Trade) => closedTradingDayKey(trade, env.startHour) ??
    getTradingDayKey(new Date(trade.openedAt), env.startHour)
  const inReadScope = (trade: Trade) => (
    (!visibleIds || visibleIds.has(trade.id)) &&
    (!readScope?.stageId || (trade.tradeKind === 'live' && trade.liveStageId === readScope.stageId)) &&
    (!readScope?.fromDay || readTradingDay(trade) >= readScope.fromDay) &&
    (!readScope?.toDay || readTradingDay(trade) <= readScope.toDay) &&
    (!readScope?.symbol || trade.symbol.toUpperCase() === readScope.symbol.toUpperCase())
  )

  const findStrategyByName = (keyword?: string) => {
    if (!keyword?.trim()) return undefined
    const needle = keyword.trim().toLowerCase()
    return env.strategies.find(s => s.name.toLowerCase() === needle)
      ?? env.strategies.find(s => s.name.toLowerCase().includes(needle))
  }
  const matchStrategy = (trade: Trade, keyword?: string) => {
    if (!keyword) return true
    const nameStr = (strategyNames.get(trade.strategyId) ?? '').toLowerCase()
    return nameStr.includes(keyword.trim().toLowerCase())
  }
  const matchSession = (trade: Trade, keyword?: string) => {
    if (!keyword) return true
    const label = (getTradeSessionMeta(trade)?.label ?? '').toLowerCase()
    return label.includes(keyword.trim().toLowerCase())
  }
  const matchSymbol = (trade: Trade, keyword?: string) => {
    if (!keyword) return true
    return trade.symbol.toUpperCase().includes(keyword.trim().toUpperCase())
  }

  const nextActionId = () => `act-${sideEffects.actionItems.length + 1}`

  // ===== 只读工具 =====
  if (name === 'query_trades') {
    const selectedOnly = Boolean(args.selectedOnly)
    const selectedSet = new Set(env.selectedIds ?? [])
    const kind = typeof args.tradeKind === 'string' ? args.tradeKind : (selectedOnly ? 'all' : 'live')
    const fromDay = typeof args.fromDay === 'string' ? args.fromDay : undefined
    const toDay = typeof args.toDay === 'string' ? args.toDay : undefined
    const symbol = typeof args.symbol === 'string' ? args.symbol : undefined
    const strategyName = typeof args.strategyName === 'string' ? args.strategyName : undefined
    const session = typeof args.session === 'string' ? args.session : undefined
    const status = typeof args.status === 'string' ? args.status : 'all'
    const mistakeTag = typeof args.mistakeTag === 'string' ? args.mistakeTag.trim().toLowerCase() : undefined
    const missingNoteOnly = Boolean(args.missingNoteOnly)
    const sortBy = typeof args.sortBy === 'string' ? args.sortBy : 'date_desc'
    const limit = Math.min(40, Math.max(1, typeof args.limit === 'number' ? Math.round(args.limit) : 20))

    if (selectedOnly && !selectedSet.size) {
      return JSON.stringify({ totalMatched: 0, returned: 0, trades: [], hint: '用户当前没有在列表页勾选任何记录。' })
    }

    let matched = activeTrades.filter(trade => {
      if (selectedOnly && !selectedSet.has(trade.id)) return false
      if (kind !== 'all' && trade.tradeKind !== kind) return false
      if (!visibleIds && trade.tradeKind === 'live' && kind === 'live' && trade.liveStageId !== stageId) return false
      const day = tradeDayKey(trade)
      if (!inReadScope(trade)) return false
      if (fromDay && day < fromDay) return false
      if (toDay && day > toDay) return false
      if (!matchSymbol(trade, symbol)) return false
      if (!matchStrategy(trade, strategyName)) return false
      if (!matchSession(trade, session)) return false
      if (status === 'closed' && !isExecutedClosed(trade.status)) return false
      else if (status !== 'all' && status !== 'closed' && trade.status !== status) return false
      if (mistakeTag && !(trade.mistakeTags ?? []).some(t => t.toLowerCase().includes(mistakeTag))) return false
      if (missingNoteOnly && stripNoteToPlainText(trade.note).trim().length > 0) return false
      return true
    })

    matched = [...matched].sort((a, b) => {
      if (sortBy === 'pnl_asc') return (a.pnl ?? 0) - (b.pnl ?? 0)
      if (sortBy === 'pnl_desc') return (b.pnl ?? 0) - (a.pnl ?? 0)
      if (sortBy === 'r_asc') return (a.rMultiple ?? 0) - (b.rMultiple ?? 0)
      if (sortBy === 'r_desc') return (b.rMultiple ?? 0) - (a.rMultiple ?? 0)
      return tradeDayKey(b).localeCompare(tradeDayKey(a))
    })

    const sliced = matched.slice(0, limit)
    for (const item of sliced) sideEffects.referencedTrades.push(item)
    return JSON.stringify({
      totalMatched: matched.length,
      returned: sliced.length,
      trades: sliced.map(item => summarizeTradeRow(item, strategyNames)),
    })
  }

  if (name === 'compute_metrics') {
    const fromDay = typeof args.fromDay === 'string' ? args.fromDay : undefined
    const toDay = typeof args.toDay === 'string' ? args.toDay : undefined
    const symbol = typeof args.symbol === 'string' ? args.symbol : undefined
    const strategyName = typeof args.strategyName === 'string' ? args.strategyName : undefined
    const session = typeof args.session === 'string' ? args.session : undefined
    const groupBy = typeof args.groupBy === 'string' ? args.groupBy : 'none'

    const pool = activeTrades.filter(trade => {
      if (visibleIds ? (trade.tradeKind !== 'live' && trade.tradeKind !== 'paper')
        : trade.tradeKind !== 'live' || trade.liveStageId !== stageId) return false
      const day = tradeDayKey(trade)
      if (!inReadScope(trade)) return false
      if (fromDay && day < fromDay) return false
      if (toDay && day > toDay) return false
      if (!matchSymbol(trade, symbol)) return false
      if (!matchStrategy(trade, strategyName)) return false
      if (!matchSession(trade, session)) return false
      return true
    })

    const calc = (rows: Trade[]) => {
      const closed = rows.filter(t => isExecutedClosed(t.status))
      const missed = rows.filter(t => isMissed(t.status)).length
      let wins = 0; let losses = 0; let breakeven = 0
      let usdSum = 0; let usdCount = 0
      let rSum = 0; let rCount = 0
      let best: { ref: string; pnl: number } | null = null
      let worst: { ref: string; pnl: number } | null = null
      for (const trade of closed) {
        if (trade.status === 'win') wins++
        else if (trade.status === 'loss') losses++
        else if (trade.status === 'breakeven') breakeven++
        const truth = resolveTradeTruth(trade)
        if (truth.isResultComplete && !truth.hasConflict) {
          if (typeof trade.rMultiple === 'number' && Number.isFinite(trade.rMultiple)) {
            rSum += trade.rMultiple
            rCount++
          }
          if (resolveTradeCashCurrencyFact(trade).isUsdEligible && typeof trade.pnl === 'number' && Number.isFinite(trade.pnl)) {
            usdSum += trade.pnl
            usdCount++
            if (!best || trade.pnl > best.pnl) best = { ref: trade.ref, pnl: trade.pnl }
            if (!worst || trade.pnl < worst.pnl) worst = { ref: trade.ref, pnl: trade.pnl }
          }
        }
      }
      const outcomeCount = wins + losses + breakeven
      const winRate = outcomeCount ? Number(((wins / outcomeCount) * 100).toFixed(2)) : null
      const netUsd = usdCount ? Number(usdSum.toFixed(2)) : null
      const averageR = rCount ? Number((rSum / rCount).toFixed(2)) : null
      return { total: rows.length, closed: closed.length, missed, wins, losses, breakeven, winRate, netUsd, usdCount, averageR, rCount, best, worst }
    }

    const overall = calc(pool)
    if (groupBy === 'strategy' || groupBy === 'session' || groupBy === 'symbol' || groupBy === 'week') {
      const buckets = new Map<string, Trade[]>()
      for (const trade of pool) {
        const key = groupBy === 'strategy'
          ? (strategyNames.get(trade.strategyId) ?? '未分类')
          : groupBy === 'session'
            ? (getTradeSessionMeta(trade)?.label ?? '未登记时段')
            : groupBy === 'symbol'
              ? (trade.symbol || '未标记品种')
              : formatWeeklyReviewRange(weekStartFor(tradeDayKey(trade)))
        const arr = buckets.get(key) ?? []
        arr.push(trade)
        buckets.set(key, arr)
      }
      const groups = [...buckets.entries()]
        .map(([label, rows]) => ({ label, ...calc(rows) }))
        .filter(g => g.closed > 0)
        .sort((a, b) => (b.netUsd ?? -Infinity) - (a.netUsd ?? -Infinity) || b.closed - a.closed)
        .slice(0, 10)

      if (groups.length >= 2) {
        const dimTitles = { strategy: '按策略绩效对比', session: '按交易时段绩效对比', symbol: '按品种绩效对比', week: '按周次绩效对比' }
        const items: AssistantMetricBarItem[] = groups.map(g => ({
          label: g.label, winRate: g.winRate, netUsd: g.netUsd, averageR: g.averageR, count: g.closed,
        }))
        sideEffects.charts.push({ title: dimTitles[groupBy], dimension: groupBy, items })
      }
      return JSON.stringify({ overall, groupBy, groups })
    }
    return JSON.stringify({ overall })
  }

  if (name === 'get_trade_detail') {
    const ref = typeof args.ref === 'string' ? args.ref.trim().toUpperCase() : ''
    const trade = tradeByRef.get(ref)
    if (!trade) {
      return JSON.stringify({ error: `未找到编号 ${ref}`, hint: '请先调用 query_trades 获取准确编号。' })
    }
    sideEffects.referencedTrades.push(trade)
    const original = trade.tradeKind === 'case' && activeTrades.find(item => item.id === trade.sourceTradeId && item.tradeKind !== 'case')
    const execution = original || trade
    const prices = tradePriceEvidence(execution)
    const position = tradePositionEvidence(trade, original || undefined)
    const times = recordedReentryTimes(execution)
    const truth = resolveTradeTruth(execution)
    const verifiedResult = (trade.tradeKind !== 'case' || Boolean(original)) && truth.isResultComplete && !truth.hasConflict
    const usdEligible = resolveTradeCashCurrencyFact(execution).isUsdEligible
    const plainNote = stripNoteToPlainText(trade.note).trim().slice(0, 1200)
    const imageIds = extractTradeAssetIds(trade.note)
    return JSON.stringify({
      ref: trade.ref,
      kind: trade.tradeKind,
      symbol: trade.symbol,
      side: trade.side,
      status: trade.status,
      reviewStatus: trade.reviewStatus,
      strategy: strategyNames.get(trade.strategyId) ?? null,
      session: getTradeSessionMeta(trade)?.label ?? null,
      openedAt: times.openedAt,
      closedAt: times.closedAt,
      netUsd: verifiedResult && usdEligible ? execution.pnl : null,
      rMultiple: verifiedResult ? execution.rMultiple : null,
      commissionUsd: verifiedResult && execution.settlement?.currency === 'USD' ? execution.settlement.commission ?? null : null,
      plannedRiskUsd: execution.openingRisk?.amountUsd ?? null,
      position,
      prices: {
        brokerEntry: prices.brokerEntry !== null ? fmtPrice(prices.brokerEntry) : null,
        brokerStopExit: prices.brokerStopExit !== null ? fmtPrice(prices.brokerStopExit) : null,
        initialStop: prices.initialStop !== null ? fmtPrice(prices.initialStop) : null,
        recordedStop: prices.recordedStop !== null ? fmtPrice(prices.recordedStop) : null,
        plannedStopPips: prices.plannedStopPips ?? null,
        actualStopPips: prices.actualStopPips,
        quoteStopPoints: prices.quoteStopPoints ?? null,
      },
      journal: journalFacts(trade, original || undefined),
      noteText: plainNote || null,
      imageCount: imageIds.length,
    })
  }

  if (name === 'get_weekly_reviews') {
    const limit = Math.min(8, Math.max(1, typeof args.limit === 'number' ? Math.round(args.limit) : 4))
    const reviews = env.weeklyReviews
      .filter(r => r.liveStageId === stageId && !r.legacyPeriodQuarantine)
      .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
      .slice(0, limit)
    const verifications = verifyRecentCommitments({
      trades: env.trades,
      weeklyReviews: env.weeklyReviews,
      stageId,
      currentTradingDayKey: env.currentTradingDayKey,
      startHour: env.startHour,
      limit,
    })
    const verifyMap = new Map(verifications.map(v => [v.weekStart, v.followUpStats]))
    return JSON.stringify({
      reviews: reviews.map(r => ({
        weekStart: r.weekStart,
        range: formatWeeklyReviewRange(r.weekStart),
        status: r.status,
        scores: { execution: r.executionScore, risk: r.riskScore, emotion: r.emotionScore },
        commitmentText: r.commitmentText?.trim() || null,
        commitmentCriteria: r.commitmentCriteria?.trim() || null,
        nextWeekVerification: verifyMap.get(r.weekStart) ?? null,
        summaryExcerpt: stripNoteToPlainText(r.contentHtml || '').trim().slice(0, 400) || null,
      })),
    })
  }

  if (name === 'find_similar_cases') {
    const symbol = typeof args.symbol === 'string' ? args.symbol : undefined
    const strategyName = typeof args.strategyName === 'string' ? args.strategyName : undefined
    const side = typeof args.side === 'string' ? args.side : undefined
    const keyword = typeof args.keyword === 'string' ? args.keyword.trim().toLowerCase() : undefined
    const limit = Math.min(8, Math.max(1, typeof args.limit === 'number' ? Math.round(args.limit) : 5))

    const cases = activeTrades.filter(t => t.tradeKind === 'case')
    const scored = cases.map(item => {
      let score = 0
      if (symbol && matchSymbol(item, symbol)) score += 3
      if (strategyName && matchStrategy(item, strategyName)) score += 3
      if (side && item.side === side) score += 1
      const plain = stripNoteToPlainText(item.note).toLowerCase()
      const original = stripNoteToPlainText(item.sourceNoteHtml ?? '').toLowerCase()
      const allTags = [...(item.tags ?? []), ...(item.mistakeTags ?? [])].join(' ').toLowerCase()
      if (keyword && (plain.includes(keyword) || original.includes(keyword) || allTags.includes(keyword))) score += 4
      return { item, score }
    })
      .filter(entry => entry.score > 0 || (!symbol && !strategyName && !keyword))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)

    for (const entry of scored) sideEffects.referencedTrades.push(entry.item)
    return JSON.stringify({
      matchedCases: scored.map(({ item }) => ({
        ref: item.ref,
        symbol: item.symbol,
        side: item.side,
        strategy: strategyNames.get(item.strategyId) ?? null,
        tags: item.tags ?? [],
        mistakeTags: item.mistakeTags ?? [],
        noteExcerpt: stripNoteToPlainText(item.note).trim().slice(0, 320),
        sourceExcerpt: stripNoteToPlainText(item.sourceNoteHtml ?? '').trim().slice(0, 320) || null,
        imageCount: extractTradeAssetIds(item.note).length,
      })),
    })
  }

  if (name === 'query_quick_notes') {
    const keyword = typeof args.keyword === 'string' ? args.keyword.trim().toLowerCase() : ''
    const limit = Math.min(15, Math.max(1, typeof args.limit === 'number' ? Math.round(args.limit) : 8))
    const notes = [...env.quickNotes]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
      .filter(n => {
        if (!keyword) return true
        return n.title.toLowerCase().includes(keyword) || textFromQuickNoteHtml(n.contentHtml).toLowerCase().includes(keyword)
      })
      .slice(0, limit)
    return JSON.stringify({
      total: env.quickNotes.length,
      notes: notes.map(n => ({
        title: n.title,
        pinned: n.pinned,
        updatedAt: n.updatedAt.slice(0, 10),
        excerpt: textFromQuickNoteHtml(n.contentHtml).trim().slice(0, 260),
      })),
    })
  }

  if (name === 'inspect_tags_and_backtests') {
    const tagState = {
      trades: env.trades as Trade[],
      weeklyReviews: env.weeklyReviews as WeeklyReview[],
      tagPresets: [...env.tagPresets],
      mistakeTagPresets: [...env.mistakeTagPresets],
    }
    const historicalGeneral = listHistoricalTags(tagState, 'normal').slice(0, 20)
    const historicalMistake = listHistoricalTags(tagState, 'mistake').slice(0, 20)
    return JSON.stringify({
      tagPresets: env.tagPresets,
      mistakeTagPresets: env.mistakeTagPresets,
      historicalGeneralTags: historicalGeneral,
      historicalMistakeTags: historicalMistake,
      backtestProjects: env.backtestProjects.map(p => ({
        name: p.name,
        archived: Boolean(p.archivedAt),
        defaultStrategy: p.defaultStrategyId ? (strategyNames.get(p.defaultStrategyId) ?? null) : null,
      })),
    })
  }

  // ===== 工作台导航与筛选联动 =====
  if (name === 'control_workspace' || name === 'propose_workbench_filter') {
    const label = typeof args.label === 'string' && args.label.trim() ? args.label.trim().slice(0, 48) : '在工作台查看'
    const target = typeof args.target === 'string' ? args.target : 'trades'
    const routeMap: Record<string, string> = {
      trades: '/list',
      board: '/board',
      cases: '/review-cases',
      'weekly-review': '/weekly-review',
      dashboard: '/dashboard',
      'quick-notes': '/quick-notes',
    }
    const basePath = routeMap[target] ?? '/list'
    const params = new URLSearchParams()
    if (typeof args.status === 'string' && args.status) params.set('status', args.status)
    if (typeof args.symbol === 'string' && args.symbol) params.set('symbol', args.symbol.trim().toUpperCase())
    if (typeof args.period === 'string' && args.period && args.period !== 'all') params.set('period', args.period)
    if (typeof args.strategyName === 'string' && args.strategyName) {
      const matchedStrategy = findStrategyByName(args.strategyName)
      if (matchedStrategy) params.set('strategy', matchedStrategy.id)
    }
    const matchedCount = target === 'trades' || target === 'board' || target === 'cases'
      ? activeTrades.filter(t => {
          if (target === 'cases' ? t.tradeKind !== 'case' : t.tradeKind !== 'live') return false
          if (t.tradeKind === 'live' && t.liveStageId !== env.stageId) return false
          if (params.get('status') && t.status !== params.get('status')) return false
          if (params.get('symbol') && t.symbol.toUpperCase() !== params.get('symbol')) return false
          if (params.get('strategy') && t.strategyId !== params.get('strategy')) return false
          return true
        }).length
      : 0
    const search = params.toString() ? `?${params.toString()}` : ''
    sideEffects.workbenchProposal = { label, path: basePath, search, matchedCount }
    return JSON.stringify({ ok: true, label, path: basePath + search, matchedCount })
  }

  // ===== 实操执行工具（聚合进统一 Action Plan）=====
  if (name === 'plan_update_trades') {
    const rawRefs = cleanStringArray(args.refs, 25)?.map(r => r.toUpperCase()) ?? []
    const matchedTrades = rawRefs.flatMap(ref => tradeByRef.has(ref) ? [tradeByRef.get(ref)!] : [])
    if (!matchedTrades.length) {
      return JSON.stringify({ error: '未找到任何有效目标记录', hint: '请先调用 query_trades 获取准确的 TRD/CAS 编号。' })
    }
    let strategyId: string | undefined
    if (typeof args.strategyName === 'string' && args.strategyName.trim()) {
      const matchedStrategy = findStrategyByName(args.strategyName)
      if (!matchedStrategy) {
        return JSON.stringify({
          error: `未找到名为「${args.strategyName}」的策略`,
          availableStrategies: env.strategies.map(s => s.name),
          hint: '请从 availableStrategies 中挑选准确策略名重试。',
        })
      }
      strategyId = matchedStrategy.id
    }
    const session = typeof args.session === 'string' && args.session.trim()
      ? (normalizeSession(args.session.trim()) ?? args.session.trim()) : undefined
    const timeframe = typeof args.timeframe === 'string' && args.timeframe.trim() ? args.timeframe.trim().toUpperCase().slice(0, 16) : undefined
    const psychology = typeof args.psychology === 'string' && args.psychology.trim() ? args.psychology.trim().slice(0, 32) : undefined
    const conviction: Conviction | undefined =
      args.conviction === 'low' || args.conviction === 'medium' || args.conviction === 'high' || args.conviction === 'urgent'
        ? args.conviction
        : undefined
    const reviewStatus: ReviewStatus | undefined =
      args.reviewStatus === 'reviewed' || args.reviewStatus === 'unreviewed' || args.reviewStatus === 'focus'
        ? args.reviewStatus
        : undefined
    const addTags = cleanStringArray(args.addTags)
    const removeTags = cleanStringArray(args.removeTags)
    const addMistakeTags = cleanStringArray(args.addMistakeTags)
    const removeMistakeTags = cleanStringArray(args.removeMistakeTags)
    const starred = typeof args.starred === 'boolean' ? args.starred : undefined
    const focusCase = typeof args.focusCase === 'boolean' ? args.focusCase : undefined

    const diffs: AgentActionDiffLine[] = []
    if (session) diffs.push({ label: '交易时段', after: session })
    if (timeframe) diffs.push({ label: '交易周期', after: timeframe })
    if (strategyId) diffs.push({ label: '策略', after: strategyNames.get(strategyId) ?? strategyId })
    if (psychology) diffs.push({ label: '心理状态', after: psychology })
    if (conviction !== undefined) diffs.push({ label: '信心等级', after: conviction })
    if (reviewStatus) diffs.push({ label: '复盘状态', after: reviewStatus === 'reviewed' ? '已复盘' : reviewStatus === 'focus' ? '重点复盘' : '待复盘' })
    if (addTags?.length) diffs.push({ label: '添加普通标签', after: addTags.join('、') })
    if (removeTags?.length) diffs.push({ label: '移除普通标签', after: removeTags.join('、') })
    if (addMistakeTags?.length) diffs.push({ label: '添加错因标签', after: addMistakeTags.join('、') })
    if (removeMistakeTags?.length) diffs.push({ label: '移除错因标签', after: removeMistakeTags.join('、') })
    if (starred !== undefined) diffs.push({ label: '星标', after: starred ? '加入星标' : '取消星标' })
    if (focusCase !== undefined) diffs.push({ label: '重点案例', after: focusCase ? '设为重点' : '取消重点' })

    if (!diffs.length) return JSON.stringify({ error: '未指定任何可修改字段。' })

    for (const t of matchedTrades) sideEffects.referencedTrades.push(t)
    const refsList = matchedTrades.map(t => t.ref)
    const refPreview = refsList.slice(0, 3).join('、') + (refsList.length > 3 ? ` 等 ${refsList.length} 条` : '')
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L1',
      title: `更新 ${refPreview} 的属性与标签`,
      summary: typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim().slice(0, 120) : diffs.map(d => `${d.label}：${d.after}`).join(' · '),
      diffs,
      payload: {
        kind: 'update_trades',
        tradeIds: matchedTrades.map(t => t.id),
        tradeRefs: refsList,
        patch: {
          ...(session ? { session } : {}),
          ...(timeframe ? { timeframe } : {}),
          ...(strategyId ? { strategyId } : {}),
          ...(psychology ? { psychology } : {}),
          ...(conviction !== undefined ? { conviction } : {}),
          ...(reviewStatus ? { reviewStatus } : {}),
          ...(addTags ? { addTags } : {}),
          ...(removeTags ? { removeTags } : {}),
          ...(addMistakeTags ? { addMistakeTags } : {}),
          ...(removeMistakeTags ? { removeMistakeTags } : {}),
          ...(starred !== undefined ? { starred } : {}),
          ...(focusCase !== undefined ? { focusCase } : {}),
        },
      },
    })
    return JSON.stringify({ ok: true, queuedCount: matchedTrades.length, refs: refsList })
  }

  if (name === 'plan_append_trade_note' || name === 'propose_note_draft') {
    const kind = name === 'propose_note_draft' && args.kind === 'review-case' ? 'review-case' : 'trade-note'
    const ref = typeof args.ref === 'string' ? args.ref.trim().toUpperCase() : ''
    const trade = tradeByRef.get(ref)
    if (!trade) return JSON.stringify({ error: `未找到编号 ${ref}`, hint: '请核对准确编号。' })
    const noteMarkdown = typeof args.noteMarkdown === 'string' ? args.noteMarkdown.trim().slice(0, 3200) : ''
    if (!noteMarkdown) return JSON.stringify({ error: '正文不能为空。' })
    const addTags = cleanStringArray(args.addTags ?? args.suggestedTags)
    const addMistakeTags = cleanStringArray(args.addMistakeTags ?? args.suggestedMistakeTags)
    sideEffects.referencedTrades.push(trade)

    if (kind === 'review-case') {
      const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 80) : `${trade.ref} 案例提炼`
      sideEffects.noteDraft = {
        kind: 'review-case', tradeId: trade.id, tradeRef: trade.ref, title, noteMarkdown,
        ...(addTags ? { suggestedTags: addTags } : {}),
        ...(addMistakeTags ? { suggestedMistakeTags: addMistakeTags } : {}),
      }
      sideEffects.actionItems.push({
        id: nextActionId(),
        risk: 'L2',
        title: `从 ${trade.ref} 提炼新案例：${title}`,
        summary: noteMarkdown.replace(/\s+/g, ' ').slice(0, 120),
        diffs: [
          { label: '来源记录', after: `${trade.ref} · ${trade.symbol}` },
          { label: '案例正文预览', after: noteMarkdown.slice(0, 260) },
          ...(addTags ? [{ label: '补充标签', after: addTags.join('、') }] : []),
        ],
        payload: { kind: 'create_case', sourceTradeId: trade.id, sourceRef: trade.ref, title, noteMarkdown, addTags, addMistakeTags },
      })
      return JSON.stringify({ ok: true, queued: 'create_case', sourceRef: trade.ref })
    }

    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `为 ${trade.ref} 追加复盘正文`,
      summary: noteMarkdown.replace(/\s+/g, ' ').slice(0, 120),
      diffs: [
        { label: '追加正文', after: noteMarkdown.slice(0, 300) + (noteMarkdown.length > 300 ? '…' : '') },
        ...(addTags ? [{ label: '补充标签', after: addTags.join('、') }] : []),
        ...(addMistakeTags ? [{ label: '补充错因', after: addMistakeTags.join('、') }] : []),
      ],
      payload: { kind: 'append_trade_note', tradeId: trade.id, tradeRef: trade.ref, noteMarkdown, addTags, addMistakeTags },
    })
    return JSON.stringify({ ok: true, queued: 'append_trade_note', ref: trade.ref })
  }

  if (name === 'plan_create_trade') {
    const symbol = typeof args.symbol === 'string' && args.symbol.trim() ? args.symbol.trim().toUpperCase().slice(0, 24) : ''
    const side = args.side === 'short' ? 'short' : args.side === 'long' ? 'long' : null
    const status = args.status === 'missed' ? 'missed' : args.status === 'planned' ? 'planned' : null
    if (!symbol || !side || !status) {
      return JSON.stringify({ error: '缺少必填字段 symbol / side(long|short) / status(planned|missed)。' })
    }
    const matchedStrategy = typeof args.strategyName === 'string' ? findStrategyByName(args.strategyName) : undefined
    const strategyId = matchedStrategy?.id ?? env.strategies[0]?.id ?? 'uncategorized'
    const session = typeof args.session === 'string' && args.session.trim()
      ? (normalizeSession(args.session.trim()) ?? args.session.trim()) : undefined
    const timeframe = typeof args.timeframe === 'string' && args.timeframe.trim() ? args.timeframe.trim().toUpperCase().slice(0, 16) : undefined
    const missReason = status === 'missed' && typeof args.missReason === 'string' && args.missReason in MISS_REASON_META
      ? args.missReason as MissReason : undefined
    const noteMarkdown = typeof args.noteMarkdown === 'string' && args.noteMarkdown.trim() ? args.noteMarkdown.trim().slice(0, 2400) : undefined
    const tags = cleanStringArray(args.tags)
    const mistakeTags = cleanStringArray(args.mistakeTags)

    const statusLabel = status === 'missed' ? '错过机会' : '计划中交易'
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `新建${statusLabel} · ${symbol}（${side === 'short' ? '做空' : '做多'}）`,
      summary: [strategyNames.get(strategyId), session, timeframe].filter(Boolean).join(' · ') || '新建实盘记录',
      diffs: [
        { label: '品种与方向', after: `${symbol} · ${side === 'short' ? '做空' : '做多'} · ${statusLabel}` },
        { label: '策略', after: strategyNames.get(strategyId) ?? '未分类' },
        ...(session ? [{ label: '交易时段', after: session }] : []),
        ...(missReason ? [{ label: '错过原因', after: MISS_REASON_META[missReason].label }] : []),
        ...(noteMarkdown ? [{ label: '复盘正文', after: noteMarkdown.slice(0, 200) }] : []),
      ],
      payload: { kind: 'create_trade', symbol, side, status, strategyId, session, timeframe, missReason, noteMarkdown, tags, mistakeTags },
    })
    return JSON.stringify({ ok: true, queued: 'create_trade', symbol, status })
  }

  if (name === 'plan_create_case') {
    const sourceRef = typeof args.sourceRef === 'string' ? args.sourceRef.trim().toUpperCase() : ''
    const source = tradeByRef.get(sourceRef)
    if (!source || source.tradeKind === 'case') {
      return JSON.stringify({ error: `未找到可提炼的原交易 ${sourceRef}`, hint: '案例只能从交易记录提炼。' })
    }
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 80) : `${source.ref} 复盘案例`
    const noteMarkdown = typeof args.noteMarkdown === 'string' ? args.noteMarkdown.trim().slice(0, 3200) : ''
    if (!noteMarkdown) return JSON.stringify({ error: '案例正文不能为空。' })
    const addTags = cleanStringArray(args.addTags)
    const addMistakeTags = cleanStringArray(args.addMistakeTags)
    sideEffects.referencedTrades.push(source)
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `提炼案例 · ${title}`,
      summary: `源自 ${source.ref}（${source.symbol}）`,
      diffs: [
        { label: '原交易', after: `${source.ref} · ${source.symbol}` },
        { label: '案例正文', after: noteMarkdown.slice(0, 260) },
      ],
      payload: { kind: 'create_case', sourceTradeId: source.id, sourceRef: source.ref, title, noteMarkdown, addTags, addMistakeTags },
    })
    return JSON.stringify({ ok: true, queued: 'create_case', sourceRef: source.ref })
  }

  if (name === 'plan_fill_weekly_review') {
    const weekStart = typeof args.weekStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.weekStart)
      ? weekStartFor(args.weekStart)
      : weekStartFor(env.currentTradingDayKey)
    const contentMarkdown = typeof args.contentMarkdown === 'string' && args.contentMarkdown.trim() ? args.contentMarkdown.trim().slice(0, 3200) : undefined
    const executionScore = clampScore(args.executionScore)
    const riskScore = clampScore(args.riskScore)
    const emotionScore = clampScore(args.emotionScore)
    const strengthTags = cleanStringArray(args.strengthTags)
    const mistakeTags = cleanStringArray(args.mistakeTags)
    const commitmentText = typeof args.commitmentText === 'string' && args.commitmentText.trim() ? args.commitmentText.trim().slice(0, 500) : undefined
    const commitmentCriteria = typeof args.commitmentCriteria === 'string' && args.commitmentCriteria.trim() ? args.commitmentCriteria.trim().slice(0, 500) : undefined

    const diffs: AgentActionDiffLine[] = []
    if (contentMarkdown) diffs.push({ label: '本周判断正文', after: contentMarkdown.slice(0, 240) + (contentMarkdown.length > 240 ? '…' : '') })
    if (executionScore || riskScore || emotionScore) {
      diffs.push({ label: '本周自评', after: `执行 ${executionScore ?? '-'} · 风控 ${riskScore ?? '-'} · 情绪 ${emotionScore ?? '-'}` })
    }
    if (commitmentText) diffs.push({ label: '下周要做的一件事', after: commitmentText })
    if (commitmentCriteria) diffs.push({ label: '验收标准', after: commitmentCriteria })
    if (!diffs.length) return JSON.stringify({ error: '至少提供一项周复盘填充内容。' })

    const range = formatWeeklyReviewRange(weekStart)
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `填充 ${range} 周复盘草稿`,
      summary: diffs.map(d => d.label).join(' · '),
      diffs,
      payload: {
        kind: 'fill_weekly_review',
        weekStart,
        stageId: env.stageId,
        contentMarkdown,
        executionScore,
        riskScore,
        emotionScore,
        strengthTags,
        mistakeTags,
        commitmentText,
        commitmentCriteria,
      },
    })
    return JSON.stringify({ ok: true, queued: 'fill_weekly_review', weekStart, range })
  }

  if (name === 'plan_create_quick_note') {
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 80) : '盘后随记'
    const contentMarkdown = typeof args.contentMarkdown === 'string' ? args.contentMarkdown.trim().slice(0, 3200) : ''
    if (!contentMarkdown) return JSON.stringify({ error: '随记正文不能为空。' })
    const pinned = Boolean(args.pinned)
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L1',
      title: `新建随记「${title}」`,
      summary: contentMarkdown.replace(/\s+/g, ' ').slice(0, 100),
      diffs: [
        { label: '标题', after: pinned ? `${title}（置顶）` : title },
        { label: '正文', after: contentMarkdown.slice(0, 240) },
      ],
      payload: { kind: 'create_quick_note', title, contentMarkdown, pinned },
    })
    return JSON.stringify({ ok: true, queued: 'create_quick_note', title })
  }

  if (name === 'plan_rename_tag') {
    const tagKind = args.tagKind === 'mistake' ? 'mistake' as const : 'normal' as const
    const from = typeof args.from === 'string' ? args.from.trim() : ''
    const to = typeof args.to === 'string' ? args.to.trim() : ''
    if (!from || !to || from === to) return JSON.stringify({ error: '请提供不同的原标签名与目标标签名。' })
    const presets = tagKind === 'mistake' ? env.mistakeTagPresets : env.tagPresets
    if (!presets.includes(from)) {
      return JSON.stringify({
        error: `预设标签库中不存在「${from}」`,
        availablePresets: presets,
        hint: '只能重命名已纳入预设的标签，请从 availablePresets 中选择。',
      })
    }
    const preview = previewTagRename({
      trades: env.trades as Trade[],
      tagPresets: [...env.tagPresets],
      mistakeTagPresets: [...env.mistakeTagPresets],
      savedTradeViews: [],
      reviewPoolPresets: [],
      display: {} as never,
    }, tagKind, from, to)
    const affectedCount = preview.records.length
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `全局合并/改名${tagKind === 'mistake' ? '错因' : '普通'}标签「${from} → ${to}」`,
      summary: `影响 ${affectedCount} 条记录`,
      diffs: [
        { label: '标签变更', before: from, after: to },
        { label: '影响范围', after: `${affectedCount} 条交易/案例` },
      ],
      payload: { kind: 'rename_tag', tagKind, from, to },
    })
    return JSON.stringify({ ok: true, queued: 'rename_tag', affectedTrades: affectedCount })
  }

  if (name === 'plan_delete_tag') {
    const tag = typeof args.tag === 'string' ? args.tag.trim() : ''
    if (!tag) return JSON.stringify({ error: '请提供要移除或删除的标签名 tag。' })
    const removeFromTrades = args.removeFromTrades !== false
    const removeFromPresets = args.removeFromPresets !== false
    if (!removeFromTrades && !removeFromPresets) {
      return JSON.stringify({ error: 'removeFromTrades 与 removeFromPresets 至少需要一项为 true。' })
    }

    const normalTrades = activeTrades.filter(t => (t.tags ?? []).some(x => x.trim() === tag))
    const mistakeTrades = activeTrades.filter(t => (t.mistakeTags ?? []).some(x => x.trim() === tag))
    const inNormalPreset = env.tagPresets.includes(tag)
    const inMistakePreset = env.mistakeTagPresets.includes(tag)

    let resolvedKind: 'normal' | 'mistake'
    if (args.tagKind === 'mistake') {
      resolvedKind = (mistakeTrades.length || inMistakePreset) ? 'mistake' : (normalTrades.length || inNormalPreset) ? 'normal' : 'mistake'
    } else if (args.tagKind === 'general' || args.tagKind === 'normal') {
      resolvedKind = (normalTrades.length || inNormalPreset) ? 'normal' : (mistakeTrades.length || inMistakePreset) ? 'mistake' : 'normal'
    } else {
      resolvedKind = (mistakeTrades.length > normalTrades.length || (inMistakePreset && !inNormalPreset && !normalTrades.length))
        ? 'mistake'
        : 'normal'
    }

    const affected = resolvedKind === 'mistake' ? mistakeTrades : normalTrades
    const inPreset = resolvedKind === 'mistake' ? inMistakePreset : inNormalPreset
    if (!affected.length && !inPreset) {
      const usedNormal = [...new Set(activeTrades.flatMap(t => t.tags ?? []))].slice(0, 20)
      const usedMistake = [...new Set(activeTrades.flatMap(t => t.mistakeTags ?? []))].slice(0, 20)
      return JSON.stringify({
        error: `未在任何记录或标签预设中找到「${tag}」`,
        availableTags: [...new Set([...env.tagPresets, ...usedNormal])].slice(0, 25),
        availableMistakeTags: [...new Set([...env.mistakeTagPresets, ...usedMistake])].slice(0, 25),
        hint: '请核对准确标签名后重试。',
      })
    }

    for (const t of affected.slice(0, 12)) sideEffects.referencedTrades.push(t)
    const refsPreview = affected.slice(0, 4).map(t => t.ref).join('、') + (affected.length > 4 ? ` 等 ${affected.length} 条` : '')
    const diffs: AgentActionDiffLine[] = []
    if (removeFromTrades && affected.length > 0) {
      diffs.push({ label: '移除记录标签', before: tag, after: `清空（${refsPreview}）` })
    }
    if (removeFromPresets && inPreset) {
      diffs.push({ label: resolvedKind === 'mistake' ? '错因标签预设' : '普通标签预设', before: tag, after: '从候选库移除' })
    }
    const summaryParts: string[] = []
    if (removeFromTrades && affected.length > 0) summaryParts.push(`从 ${affected.length} 条记录移除`)
    if (removeFromPresets && inPreset) summaryParts.push('从标签库预设删除')
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `移除${resolvedKind === 'mistake' ? '错因' : ''}标签「${tag}」`,
      summary: typeof args.reason === 'string' && args.reason.trim()
        ? `${summaryParts.join('并')} · ${args.reason.trim().slice(0, 80)}`
        : summaryParts.join('并'),
      diffs,
      payload: {
        kind: 'delete_tag',
        tagKind: resolvedKind,
        tag,
        removeFromTrades: removeFromTrades && affected.length > 0,
        removeFromPresets: removeFromPresets && inPreset,
        affectedTradeIds: affected.map(t => t.id),
      },
    })
    return JSON.stringify({
      ok: true,
      queued: 'delete_tag',
      tagKind: resolvedKind,
      affectedTrades: affected.length,
      inPreset,
    })
  }

  if (name === 'plan_move_to_trash') {
    const rawRefs = cleanStringArray(args.refs, 15)?.map(r => r.toUpperCase()) ?? []
    const matchedTrades = rawRefs.flatMap(ref => tradeByRef.has(ref) ? [tradeByRef.get(ref)!] : [])
    if (!matchedTrades.length) return JSON.stringify({ error: '未找到要移入回收站的记录。' })
    for (const t of matchedTrades) sideEffects.referencedTrades.push(t)
    const refsList = matchedTrades.map(t => t.ref)
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `将 ${refsList.join('、')} 移入回收站`,
      summary: typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : '软删除，可在回收站或撤销栏恢复',
      diffs: [{ label: '移入回收站', after: refsList.join('、') }],
      payload: { kind: 'move_to_trash', tradeIds: matchedTrades.map(t => t.id), tradeRefs: refsList },
    })
    return JSON.stringify({ ok: true, queued: 'move_to_trash', refs: refsList })
  }

  if (name === 'plan_update_playbook') {
    const mode = args.mode === 'replace' ? 'replace' : 'append'
    const content = typeof args.content === 'string' ? args.content.trim().slice(0, 2200) : ''
    if (!content) return JSON.stringify({ error: '手册内容不能为空。' })
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L1',
      title: mode === 'replace' ? '更新个人交易系统手册（Playbook）' : '将新规则记入交易系统手册（Playbook）',
      summary: content.replace(/\s+/g, ' ').slice(0, 100),
      diffs: [{ label: mode === 'replace' ? '替换为' : '追加规则', after: content.slice(0, 240) }],
      payload: { kind: 'update_playbook', mode, content },
    })
    return JSON.stringify({ ok: true, queued: 'update_playbook', mode })
  }

  return JSON.stringify({ error: `未知工具：${name}` })
}
