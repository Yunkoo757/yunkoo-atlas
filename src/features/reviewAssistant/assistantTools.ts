import type { QuickNote } from '@/data/quickNotes'
import { reviewNoteContent } from '@/lib/reviewCompletion'
import { textFromQuickNoteHtml } from '@/data/quickNotes'
import { quickNoteMatches } from '@/lib/quickNoteSearch'
import type { Strategy } from '@/data/strategies'
import { MISS_REASON_META, type Conviction, type MissReason, type Trade } from '@/data/trades'
import { buildWeeklyReviewMetrics, formatWeeklyReviewRange, weekStartFor, type WeeklyReview } from '@/data/weeklyReviews'
import type { BacktestProject } from '@/lib/backtestProjects'
import { resolveTradeCashCurrencyFact } from '@/lib/cashCurrency'
import { fmtMoney, fmtPrice, fmtR } from '@/lib/format'
import { isCalendarDay } from '@/lib/calendarDay'
import { buildPerformanceSelection } from '@/lib/performanceSelection'
import type { ReviewAnswerBlock } from './contracts'
import { listHistoricalTags, previewTagRename } from '@/lib/tagLibrary'
import { getTradingDayKey, parseLocalDate } from '@/lib/periods'
import { closedTradingDayKey } from '@/lib/riskBudget'
import { isExecutedClosed, isMissed } from '@/lib/tradeStatus'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'
import { resolveTradeTruth } from '@/lib/tradeTruth'
import { getTradeSessionMeta, normalizeSession } from '@/lib/tradeView'
import type { LegacyCashCurrencyAssumption } from '@/storage/types'
import type {
  AgentToolDef, AssistantMetricBarItem, AssistantMetricChart,
} from './agentContracts'
import { MANUAL_REVIEW_MESSAGE, type AgentActionDiffLine, type AgentActionItem } from './agentActionPlan'
import { assistantSession, matchesAssistantFacets, readAssistantFacets, type AssistantFacets } from './assistantFacets'
import { journalFacts } from './journalFacts'
import { tradePositionEvidence } from './positionEvidence'
import { tradePriceEvidence } from './priceEvidence'
import { recordedReentryTimes } from './reentryDiagnosis'
import { extractTradeAssetIds } from './tradeImageEvidence'
import { verifyRecentCommitments } from './traderMemory'
import {
  ASSISTANT_MODULES, assistantModule, moduleTitle, registerAssistantReference, weeklyReferenceLabel,
  type AssistantDestination, type AssistantNavigationReference,
} from './assistantNavigation'

export const ASSISTANT_AGENT_TOOLS: AgentToolDef[] = [
  // —— L0 只读查库与探索 ——
  {
    type: 'function',
    function: {
      name: 'query_trades',
      description: '查询当前范围的交易、模拟或案例。返回 totalMatched、分页样本、nextOffset 和完整 resultSet。筛选后批量执行用 resultSet；勾选记录用 selectedOnly。',
      parameters: {
        type: 'object',
        properties: {
          selectedOnly: { type: 'boolean', description: '仅查用户在列表页当前勾选中的记录' },
          tradeKind: { type: 'string', enum: ['live', 'paper', 'case', 'all'], description: '记录类型，列表或单笔范围内默认 all，其他范围默认 live' },
          fromDay: { type: 'string', description: '起始日期 YYYY-MM-DD' },
          toDay: { type: 'string', description: '截止日期 YYYY-MM-DD' },
          symbol: { type: 'string', description: '品种代码，如 EURUSD、BTCUSDT、XAUUSD' },
          strategyName: { type: 'string', description: '策略名称关键字' },
          session: { type: 'string', description: '交易时段关键字，如 纽约、伦敦、亚盘' },
          status: { type: 'string', enum: ['win', 'loss', 'breakeven', 'missed', 'open', 'closed', 'all'] },
          mistakeTag: { type: 'string', description: '错因标签关键字' },
          missingScreenshotOnly: { type: 'boolean', description: '仅筛选没有截图的记录' },
          missingNoteOnly: { type: 'boolean', description: '仅筛选缺少复盘文字正文的记录' },
          sortBy: { type: 'string', enum: ['date_desc', 'pnl_asc', 'pnl_desc', 'r_asc', 'r_desc'] },
          limit: { type: 'number', description: '最多返回条数，默认 20，上限 40' },
          offset: { type: 'number', description: '查看下一页时使用上一页的 nextOffset。批量操作用 resultSet，无需逐页读。' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compute_metrics',
      description: '核算当前范围内的胜率、USD 净盈亏和平均 R。筛选或勾选后用 resultSet 核算完整集合，禁止用分页样本估算。日期按平仓交易日，未核实结果及未来日期不计入。无必填参数。返回 overall 与可选 groups；指标为 null 表示无可核实数据。查单笔成交用 get_trade_detail。',
      parameters: {
        type: 'object',
        properties: {
          resultSet: { type: 'string', description: '本轮 query_trades 返回的完整筛选集合编号' },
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
      description: '在本资料库案例中查询历史对照。给出的品种、策略、方向、关键词须同时匹配；关键词匹配正文、原文或标签。若无结果可明确放宽条件。',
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
      description: '准备 Atlas 正文引用。已有随记、周复盘、回测项目或策略优先传工具返回的 reference；模块传 target。用返回的 [[REF编号]] 嵌入正文。',
      parameters: {
        type: 'object',
        properties: {
          label: { type: 'string', description: '筛选目标的简短名称，如「本周亏损单」' },
          target: { type: 'string', enum: ASSISTANT_MODULES },
          page: { type: 'string', description: '兼容旧导航目标；优先使用 target' },
          reference: { type: 'string', description: '本轮工具结果提供的引用编号，如 REF1' },
          keyword: { type: 'string', description: '在随记中筛选的关键词；单条匹配时直达原文' },
          status: { type: 'string', enum: ['win', 'loss', 'breakeven', 'missed', 'open'] },
          symbol: { type: 'string' },
          strategyName: { type: 'string' },
          period: { type: 'string', enum: ['this-week', 'this-month', 'all'] },
        },
      },
    },
  },
  // —— L1/L2 实操执行工具（统一进入「执行计划卡」，支持勾选、Diff 预览、原子执行与整批撤销）——
  {
    type: 'function',
    function: {
      name: 'plan_update_trades',
      description: '【L1】修改指定记录的属性或标签。用 refs 或 query_trades 的 resultSet 二选一。返回排入计划的条数；无效编号或歧义应核对后重试。',
      parameters: {
        type: 'object',
        properties: {
          refs: { type: 'array', items: { type: 'string' }, description: '用户明确点名的目标编号' },
          resultSet: { type: 'string', description: '用 query_trades 返回的 resultSet 操作全体匹配记录。与 refs 二选一。' },
          session: { type: 'string', description: '如 亚盘 / 伦敦盘 / 纽约盘 / New York / London / Asia' },
          timeframe: { type: 'string', description: '如 15M / 1H / 4H / 1D' },
          strategyName: { type: 'string', description: '已有策略名称' },
          psychology: { type: 'string', description: '如 冷静 / 犹豫 / FOMO / 报复性交易' },
          conviction: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'], description: '信心等级' },
          addTags: { type: 'array', items: { type: 'string' } },
          removeTags: { type: 'array', items: { type: 'string' } },
          addMistakeTags: { type: 'array', items: { type: 'string' } },
          removeMistakeTags: { type: 'array', items: { type: 'string' } },
          starred: { type: 'boolean' },
          focusCase: { type: 'boolean' },
          reason: { type: 'string', description: '简述修改依据（供用户在执行计划卡核对）' },
        },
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
      name: 'plan_fill_weekly_review',
      description: '【L2 需确认】提出指定周次的下周行动和验收标准，由用户确认。',
      parameters: {
        type: 'object',
        properties: {
          weekStart: { type: 'string', description: '该周周一 YYYY-MM-DD，省略则默认本周' },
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
      description: '【L2】用户明确指定标签库或全库时使用。按 tag 及标签类型预览全库影响，确认后移除。仅从勾选记录移除请用 plan_update_trades。',
      parameters: {
        type: 'object',
        properties: {
          tag: { type: 'string', description: '要移除或删除的标签名' },
          tagKind: { type: 'string', enum: ['general', 'normal', 'mistake'], description: '普通标签 general 或错因标签 mistake。两者同名时须请用户指定' },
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
          resultSet: { type: 'string', description: '本轮查询返回的完整结果集，和 refs 二选一。' },
          refs: { type: 'array', items: { type: 'string' } },
          reason: { type: 'string' },
        },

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
  plan_create_trade: '规划新建记录草稿',
  plan_fill_weekly_review: '整理下周行动建议',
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
  writePolicy?: { readOnly: boolean; globalTagChanges: boolean; selectedOnly?: boolean; requiresResultSet?: boolean }
  librarySession: number
  stageId: string
  readScope?: { stageId?: string; fromDay?: string; toDay?: string; symbol?: string; symbols?: readonly string[]; facets?: AssistantFacets; recordIds?: readonly string[] }
  currentTradingDayKey: string
  startHour: number
  legacyCurrency: LegacyCashCurrencyAssumption | null
}

export interface ToolExecutionSideEffects {
  charts: AssistantMetricChart[]
  metricBlocks?: ReviewAnswerBlock[]
  navigation?: AssistantNavigationReference[]
  actionItems: AgentActionItem[]
  referencedTrades: Trade[]
  resultSets?: Map<string, Trade[]>
}

// The immutable store arrays can be shared across tools. Build indexes only when a caller actually needs them.
const recordsBySnapshot = new WeakMap<readonly Trade[], Trade[]>()
const refsByRecords = new WeakMap<Trade[], Map<string, Trade>>()
const idsByRecords = new WeakMap<Trade[], Map<string, Trade>>()

function activeRecords(trades: readonly Trade[]) {
  let records = recordsBySnapshot.get(trades)
  if (!records) {
    records = trades.filter(trade => !trade.deletedAt)
    recordsBySnapshot.set(trades, records)
  }
  return records
}

function indexedTrade(trades: readonly Trade[], key: string, byId = false) {
  const records = activeRecords(trades)
  const cache = byId ? idsByRecords : refsByRecords
  let index = cache.get(records)
  if (!index) {
    index = new Map(records.map(trade => [byId ? trade.id : trade.ref.toUpperCase(), trade]))
    cache.set(records, index)
  }
  return index.get(key)
}

function executionRecord(trade: Trade, trades: readonly Trade[]) {
  if (trade.tradeKind !== 'case') return trade
  const source = trade.sourceTradeId && indexedTrade(trades, trade.sourceTradeId, true)
  return source && source.tradeKind !== 'case' ? source : undefined
}

function summarizeTradeRow(trade: Trade, strategyNames: Map<string, string>, day: string | null, execution: Trade | undefined) {
  const truth = resolveTradeTruth(execution ?? trade)
  const usdEligible = execution && truth.isResultComplete && !truth.hasConflict && resolveTradeCashCurrencyFact(execution).isUsdEligible
  const prices = tradePriceEvidence(execution ?? trade)
  const session = getTradeSessionMeta(trade)?.label ?? null
  const plainNote = stripNoteToPlainText(trade.note).trim()
  return {
    ref: trade.ref,
    kind: trade.tradeKind,
    symbol: trade.symbol,
    side: trade.side,
    status: trade.status,
    reviewStatus: trade.reviewStatus,
    day,
    strategy: strategyNames.get(trade.strategyId) ?? null,
    session,
    timeframe: trade.timeframe ?? null,
    netUsd: usdEligible ? execution.pnl : null,
    r: execution && truth.isResultComplete && !truth.hasConflict ? execution.rMultiple : null,
    actualStopPips: prices.actualStopPips,
    ...(prices.stopNeedsReview ? { stopNeedsReview: true } : {}),
    quoteActualStop: prices.quoteStopPoints?.actual ?? null,
    mistakeTags: trade.mistakeTags ?? [],
    tags: trade.tags ?? [],
    hasNote: Boolean(plainNote),
    imageCount: extractTradeAssetIds(trade.note).length,
  }
}

function cleanStringArray(input: unknown, max = 8): string[] | undefined {
  if (!Array.isArray(input)) return undefined
  const out = [...new Set(input.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).map(x => x.trim().slice(0, 32)))].slice(0, max)
  return out.length ? out : undefined
}

type ToolProperty = { type: string; enum?: readonly string[]; items?: { type: string } }

function toolArgumentError(name: string, args: Record<string, unknown>): string | undefined {
  const params = ASSISTANT_AGENT_TOOLS.find(tool => tool.function.name === name)?.function.parameters
  if (!params) return undefined
  const fields = params.properties as Record<string, ToolProperty>
  for (const field of (params.required as string[] | undefined) ?? []) {
    if (!Object.prototype.hasOwnProperty.call(args, field)) return `缺少必填参数 ${field}。`
  }
  for (const [key, value] of Object.entries(args)) {
    const field = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : undefined
    if (!field) return `未识别的参数 ${key}。请核对工具字段名和筛选条件。`
    const valid = field.type === 'array'
      ? Array.isArray(value) && value.every(item => typeof item === field.items?.type)
      : typeof value === field.type && (field.type !== 'number' || Number.isFinite(value))
    if (!valid) return `参数 ${key} 的类型应为 ${field.type}。`
    if (field.enum && !field.enum.includes(value as string)) {
      return `参数 ${key} 请使用以下候选之一：${field.enum.join('、')}。`
    }
    if (['fromDay', 'toDay', 'weekStart'].includes(key) && (typeof value !== 'string' || !isCalendarDay(value))) {
      return `参数 ${key} 请使用有效日期 YYYY-MM-DD。`
    }
  }
  if (typeof args.fromDay === 'string' && typeof args.toDay === 'string' && args.fromDay > args.toDay) {
    return '查询起始日期晚于截止日期。'
  }
  return undefined
}

export function executeAssistantTool(
  name: string,
  rawArgs: string,
  env: ToolExecutionEnv,
  sideEffects: ToolExecutionSideEffects,
): string {
  let args: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawArgs || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return JSON.stringify({ error: '工具参数应为 JSON 对象。' })
    }
    args = parsed as Record<string, unknown>
  } catch {
    return JSON.stringify({ error: '工具参数不是有效 JSON，请修正后重试。' })
  }

  if (name.startsWith('plan_') && env.writePolicy?.readOnly) return JSON.stringify({ error: '本次请求只核对资料。' })
  if (['plan_rename_tag', 'plan_delete_tag'].includes(name) && env.writePolicy && !env.writePolicy.globalTagChanges) {
    return JSON.stringify({ error: '修改记录上的标签请用 plan_update_trades。全库操作需要用户明确指定标签库或全库范围。' })
  }
  if (['plan_append_trade_note', 'propose_note_draft', 'plan_create_case'].includes(name) ||
      (name === 'plan_update_trades' && 'reviewStatus' in args) ||
      (name === 'plan_create_trade' && 'noteMarkdown' in args) ||
      (name === 'plan_fill_weekly_review' && ['contentMarkdown', 'executionScore', 'riskScore', 'emotionScore',
        'strengthTags', 'mistakeTags'].some(field => field in args))) {
    return JSON.stringify({ error: MANUAL_REVIEW_MESSAGE })
  }

  const validationError = toolArgumentError(name, args)
  if (validationError) return JSON.stringify({ error: validationError })
  const registerReference = (destination: AssistantDestination, label: string, requested = false) =>
    registerAssistantReference(sideEffects.navigation ??= [], destination, label, requested)
  const strategyNames = new Map(env.strategies.map(s => [s.id, s.name]))
  const readScope = env.readScope
  const visibleIds = readScope?.recordIds ? new Set(readScope.recordIds) : undefined
  const stageId = readScope?.stageId ?? env.stageId
  const readTradingDay = (trade: Trade) => {
    if (isExecutedClosed(trade.status)) return closedTradingDayKey(trade, env.startHour)
    if (isCalendarDay(trade.openedAt)) return trade.openedAt
    const opened = new Date(trade.openedAt)
    return Number.isFinite(opened.getTime()) ? getTradingDayKey(opened, env.startHour) : null
  }
  const dayInBounds = (day: string | null, start?: string, end?: string) =>
    (!start && !end) || (day !== null && (!start || day >= start) && (!end || day <= end))
  const inReadScope = (trade: Trade) => (
    (!visibleIds || visibleIds.has(trade.id)) &&
    (!readScope?.stageId || (trade.tradeKind === 'live' && trade.liveStageId === readScope.stageId)) &&
    dayInBounds(readTradingDay(trade), readScope?.fromDay, readScope?.toDay) &&
    (!readScope?.symbol || trade.symbol.toUpperCase() === readScope.symbol.toUpperCase()) &&
    (!readScope?.symbols?.length || readScope.symbols.includes(trade.symbol)) &&
    (!readScope?.facets || matchesAssistantFacets(trade, readScope.facets))
  )

  const findStrategyByName = (keyword?: string) => {
    if (!keyword?.trim()) return undefined
    const needle = keyword.trim().toLowerCase()
    const exact = env.strategies.filter(s => s.name.toLowerCase() === needle)
    if (exact.length === 1) return exact[0]
    const matches = env.strategies.filter(s => s.name.toLowerCase().includes(needle))
    return matches.length === 1 ? matches[0] : undefined
  }
  const matchStrategy = (trade: Trade, keyword?: string) => {
    if (!keyword) return true
    const nameStr = (strategyNames.get(trade.strategyId) ?? '').toLowerCase()
    return nameStr.includes(keyword.trim().toLowerCase())
  }
  const matchSession = (trade: Trade, keyword?: string) => {
    if (!keyword) return true
    const recognized = readAssistantFacets(keyword, []).sessions
    if (recognized.length) return matchesAssistantFacets(trade, { strategyIds: [], sessions: recognized })
    const session = assistantSession(trade)
    return [session?.specific, session?.broad].some(label => label?.toLowerCase().includes(keyword.trim().toLowerCase()))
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
    const kind = typeof args.tradeKind === 'string' ? args.tradeKind : (selectedOnly || visibleIds ? 'all' : 'live')
    const fromDay = typeof args.fromDay === 'string' ? args.fromDay : undefined
    const toDay = typeof args.toDay === 'string' ? args.toDay : undefined
    const symbol = typeof args.symbol === 'string' ? args.symbol : undefined
    const strategyName = typeof args.strategyName === 'string' ? args.strategyName : undefined
    const session = typeof args.session === 'string' ? args.session : undefined
    const status = typeof args.status === 'string' ? args.status : 'all'
    const mistakeTag = typeof args.mistakeTag === 'string' ? args.mistakeTag.trim().toLowerCase() : undefined
    const missingNoteOnly = args.missingNoteOnly === true
    const missingScreenshotOnly = args.missingScreenshotOnly === true
    const offset = typeof args.offset === 'number' ? Math.max(0, Math.floor(args.offset)) : 0
    const sortBy = typeof args.sortBy === 'string' ? args.sortBy : 'date_desc'
    const limit = Math.min(40, Math.max(1, typeof args.limit === 'number' ? Math.round(args.limit) : 20))

    if (selectedOnly && !selectedSet.size) {
      return JSON.stringify({ totalMatched: 0, returned: 0, trades: [], hint: '用户当前没有在列表页勾选任何记录。' })
    }

    const filtered = activeRecords(env.trades).filter(trade => {
      if (selectedOnly && !selectedSet.has(trade.id)) return false
      if (kind !== 'all' && trade.tradeKind !== kind) return false
      if (!visibleIds && trade.tradeKind === 'live' && kind === 'live' && trade.liveStageId !== stageId) return false
      const day = readTradingDay(trade)
      if (!inReadScope(trade)) return false
      if (!dayInBounds(day, fromDay, toDay)) return false
      if (!matchSymbol(trade, symbol)) return false
      if (!matchStrategy(trade, strategyName)) return false
      if (!matchSession(trade, session)) return false
      if (status === 'closed' && !isExecutedClosed(trade.status)) return false
      else if (status !== 'all' && status !== 'closed' && trade.status !== status) return false
      if (mistakeTag && !(trade.mistakeTags ?? []).some(t => t.toLowerCase().includes(mistakeTag))) return false
      if (missingNoteOnly && reviewNoteContent(trade.note).hasText) return false
      if (missingScreenshotOnly && extractTradeAssetIds(trade.note).length) return false
      return true
    })

    const byDate = sortBy === 'date_desc'
    const ascending = sortBy.endsWith('_asc')
    const ranked = filtered.map(trade => {
      const day = readTradingDay(trade) ?? ''
      if (byDate) return { trade, day, value: null }
      const execution = executionRecord(trade, env.trades)
      if (!execution) return { trade, day, value: null }
      const truth = resolveTradeTruth(execution)
      const value = !truth.isResultComplete || truth.hasConflict ? null :
        sortBy.startsWith('r_') ? execution.rMultiple :
          resolveTradeCashCurrencyFact(execution).isUsdEligible ? execution.pnl : null
      return { trade, day, value }
    })
    ranked.sort((a, b) => {
      if (a.value != null && b.value != null && a.value !== b.value) return ascending ? a.value - b.value : b.value - a.value
      return Number(a.value == null) - Number(b.value == null) || b.day.localeCompare(a.day) || a.trade.id.localeCompare(b.trade.id)
    })
    const matched = ranked.map(row => row.trade)

    const resultSets = sideEffects.resultSets ??= new Map()
    const resultSet = 'SET-' + (resultSets.size + 1)
    resultSets.set(resultSet, matched)
    // 从记录边界控制大小，IPC 不会把 JSON 截成半句。
    const rows: ReturnType<typeof summarizeTradeRow>[] = []
    const sliced: Trade[] = []
    let size = 0
    for (const trade of matched.slice(offset, offset + limit)) {
      const row = summarizeTradeRow(trade, strategyNames, readTradingDay(trade), executionRecord(trade, env.trades))
      size += JSON.stringify(row).length + 1
      if (size > 22_000) break
      rows.push(row)
      sliced.push(trade)
    }
    for (const item of sliced) sideEffects.referencedTrades.push(item)
    return JSON.stringify({
      totalMatched: matched.length,
      returned: rows.length,
      resultSet,
      nextOffset: rows.length && offset + rows.length < matched.length ? offset + rows.length : null,
      trades: rows,
    })
  }

  if (name === 'compute_metrics') {
    const fromDay = typeof args.fromDay === 'string' ? args.fromDay : undefined
    const toDay = typeof args.toDay === 'string' ? args.toDay : undefined
    const symbol = typeof args.symbol === 'string' ? args.symbol : undefined
    const strategyName = typeof args.strategyName === 'string' ? args.strategyName : undefined
    const session = typeof args.session === 'string' ? args.session : undefined
    const groupBy = typeof args.groupBy === 'string' ? args.groupBy : 'none'

    const resultSet = typeof args.resultSet === 'string' ? sideEffects.resultSets?.get(args.resultSet) : undefined
    if (args.resultSet !== undefined && !resultSet) return JSON.stringify({ error: '结果集已失效，请重新查询要核算的交易。' })
    const selected = env.writePolicy?.selectedOnly ? new Set(env.selectedIds ?? []) : undefined
    const pool = (resultSet ?? activeRecords(env.trades)).filter(trade => {
      if (selected && !selected.has(trade.id)) return false
      if (visibleIds ? (trade.tradeKind !== 'live' && trade.tradeKind !== 'paper')
        : trade.tradeKind !== 'live' || trade.liveStageId !== stageId) return false
      const day = readTradingDay(trade)
      if (!inReadScope(trade)) return false
      if (!dayInBounds(day, fromDay, toDay)) return false
      if (!matchSymbol(trade, symbol)) return false
      if (!matchStrategy(trade, strategyName)) return false
      if (!matchSession(trade, session)) return false
      return true
    })

    const anchor = { now: parseLocalDate(env.currentTradingDayKey), currentTradingDayKey: env.currentTradingDayKey, tradingDayStartHour: env.startHour }
    const calc = (rows: Trade[]) => {
      const selection = buildPerformanceSelection(rows, {
        scope: { kind: 'all', range: 'all' }, anchor, legacyCashCurrencyAssumption: env.legacyCurrency,
      })
      const metrics = buildWeeklyReviewMetrics(rows, rows.filter(trade => isMissed(trade.status)), selection.pnlIds, selection)
      const usdIds = new Set(selection.pnlIds)
      let best: { ref: string; pnl: number } | null = null
      let worst: { ref: string; pnl: number } | null = null
      for (const trade of rows) {
        if (!usdIds.has(trade.id) || trade.pnl === null) continue
        if (!best || trade.pnl > best.pnl) best = { ref: trade.ref, pnl: trade.pnl }
        if (!worst || trade.pnl < worst.pnl) worst = { ref: trade.ref, pnl: trade.pnl }
      }
      const pending = metrics.pendingResultCount + metrics.conflictCount
      return {
        total: rows.length, closed: metrics.tradeCount + pending, missed: metrics.missedCount,
        wins: metrics.winCount, losses: metrics.lossCount, breakeven: metrics.breakevenCount,
        winRate: metrics.winRate === null ? null : Number(metrics.winRate.toFixed(2)),
        netUsd: metrics.pnlCount ? Number(metrics.totalPnl.toFixed(2)) : null,
        usdCount: metrics.pnlCount, averageR: metrics.averageR, rCount: metrics.rCount, best, worst,
        evaluated: metrics.evaluatedCount, pending,
        missingOrInvalidDay: selection.missingCloseDayIds.length + selection.invalidCloseDayIds.length,
        future: selection.futureCloseDayIds.length,
      }
    }

    const overall = calc(pool)
    const qualifier = [
      selected ? '已勾选交易' : resultSet ? '查询结果集' : '',
      fromDay || toDay ? `${fromDay ?? '不限起日'} 至 ${toDay ?? '不限止日'}` : '',
      symbol, strategyName, session,
    ].filter(Boolean).join(' · ')
    const exclusions = [
      overall.pending ? `${overall.pending} 笔结果待核实` : '',
      overall.missingOrInvalidDay ? `${overall.missingOrInvalidDay} 笔平仓日期待核实` : '',
      overall.future ? `${overall.future} 笔归属未来交易日` : '',
    ].filter(Boolean).join('，')
    const block: ReviewAnswerBlock = {
      title: qualifier ? `Atlas 绩效核算 · ${qualifier}` : 'Atlas 绩效核算',
      text: pool.length ? `当前筛选匹配 ${overall.total} 条记录。${exclusions ? exclusions + '。' : ''}` : '当前筛选没有匹配的记录。',
      verified: true,
      evidence: [],
      facts: [
        { label: 'USD 净盈亏', value: overall.netUsd === null ? '暂无可核实数据' : `${fmtMoney(overall.netUsd, 'USD')}（${overall.usdCount} 笔）`, private: true },
        { label: '胜率', value: overall.winRate === null ? '暂无可核实数据' : `${overall.winRate}%（${overall.evaluated} 笔）` },
        { label: '平均 R', value: overall.averageR === null ? '暂无可核实数据' : `${fmtR(overall.averageR, 4)}（${overall.rCount} 笔）` },
      ],
    }
    const metricBlocks = sideEffects.metricBlocks ??= []
    if (!metricBlocks.some(existing => JSON.stringify(existing) === JSON.stringify(block))) metricBlocks.push(block)
    const registerMetricTrades = (metrics: ReturnType<typeof calc>) => {
      for (const result of [metrics.best, metrics.worst]) {
        const trade = result && indexedTrade(env.trades, result.ref.toUpperCase())
        if (trade) sideEffects.referencedTrades.push(trade)
      }
    }
    registerMetricTrades(overall)
    if (groupBy === 'strategy' || groupBy === 'session' || groupBy === 'symbol' || groupBy === 'week') {
      const buckets = new Map<string, Trade[]>()
      for (const trade of pool) {
        const day = readTradingDay(trade)
        const key = groupBy === 'strategy'
          ? (strategyNames.get(trade.strategyId) ?? '未分类')
          : groupBy === 'session'
            ? (getTradeSessionMeta(trade)?.label ?? '未登记时段')
            : groupBy === 'symbol'
              ? (trade.symbol || '未标记品种')
              : day ? formatWeeklyReviewRange(weekStartFor(day)) : '交易日期待核实'
        const arr = buckets.get(key) ?? []
        arr.push(trade)
        buckets.set(key, arr)
      }
      const groups = [...buckets.entries()]
        .map(([label, rows]) => ({ label, ...calc(rows) }))
        .filter(g => g.closed > 0)
        .sort((a, b) => (b.netUsd ?? -Infinity) - (a.netUsd ?? -Infinity) || b.closed - a.closed)
        .slice(0, 10)

      groups.forEach(registerMetricTrades)
      if (groups.length) {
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
    const trade = indexedTrade(env.trades, ref)
    if (!trade || !inReadScope(trade)) {
      return JSON.stringify({ error: `未找到编号 ${ref}`, hint: '请先调用 query_trades 获取准确编号。' })
    }
    sideEffects.referencedTrades.push(trade)
    const original = trade.tradeKind === 'case' && executionRecord(trade, env.trades)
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
        registeredStopPips: prices.registeredStopPips ?? null,
        ...(prices.stopNeedsReview ? { stopNeedsReview: true } : {}),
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
    const allowedWeeklyReviews = env.weeklyReviews.filter(review => !readScope?.fromDay || review.weekStart <= readScope.fromDay)
    const reviews = allowedWeeklyReviews
      .filter(r => r.liveStageId === stageId && !r.legacyPeriodQuarantine)
      .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
      .slice(0, limit)
    const verifications = verifyRecentCommitments({
      trades: env.trades,
      weeklyReviews: allowedWeeklyReviews,
      stageId,
      currentTradingDayKey: env.currentTradingDayKey,
      startHour: env.startHour,
      limit,
    })
    const verifyMap = new Map(verifications.map(v => [v.weekStart, v.followUpStats]))
    return JSON.stringify({
      reviews: reviews.map(r => ({
        ...registerReference({ kind: 'week', id: r.id }, weeklyReferenceLabel(r)),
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

    const cases = activeRecords(env.trades).filter(item => item.tradeKind === 'case' &&
      matchSymbol(item, symbol) && matchStrategy(item, strategyName) && (!side || item.side === side))
    const matches = cases.flatMap(item => {
      if (!keyword) return [{ item, score: 0 }]
      const tags = [...(item.tags ?? []), ...(item.mistakeTags ?? [])].map(tag => tag.toLowerCase())
      const note = stripNoteToPlainText(item.note).toLowerCase()
      const original = stripNoteToPlainText(item.sourceNoteHtml ?? '').toLowerCase()
      const score = (tags.includes(keyword) ? 4 : tags.some(tag => tag.includes(keyword)) ? 2 : 0) +
        Number(note.includes(keyword)) + Number(original.includes(keyword))
      return score ? [{ item, score }] : []
    })
    const scored = matches.sort((a, b) => b.score - a.score ||
      b.item.openedAt.localeCompare(a.item.openedAt) || a.item.ref.localeCompare(b.item.ref)).slice(0, limit)

    for (const entry of scored) sideEffects.referencedTrades.push(entry.item)
    return JSON.stringify({
      source: '本资料库的历史案例，仅供对照', totalMatched: matches.length, returned: scored.length,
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
      .filter(note => !keyword || quickNoteMatches(note, keyword))
      .slice(0, limit)
    return JSON.stringify({
      total: env.quickNotes.length,
      notes: notes.map(n => ({
        ...registerReference({ kind: 'note', id: n.id }, n.title),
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
      strategies: env.strategies.map(strategy => ({ ...registerReference({ kind: 'strategy', id: strategy.id }, strategy.name), name: strategy.name })),
      backtestProjects: env.backtestProjects.map(p => ({
        ...registerReference({ kind: 'backtest', id: p.id }, p.name),
        name: p.name,
        archived: Boolean(p.archivedAt),
        defaultStrategy: p.defaultStrategyId ? (strategyNames.get(p.defaultStrategyId) ?? null) : null,
      })),
    })
  }

  // ===== 工作台导航与筛选联动 =====
  if (name === 'control_workspace' || name === 'propose_workbench_filter') {
    if (typeof args.reference === 'string') {
      const token = args.reference.trim().toUpperCase().replace(/^\[\[|\]\]$/g, '')
      const existing = sideEffects.navigation?.find(item => item.token === token)
      if (!existing) return JSON.stringify({ error: '请使用本轮检索结果中的引用编号。' })
      return JSON.stringify({ ok: true, ...registerReference(existing.destination, existing.label, true) })
    }
    const target = assistantModule(args.target ?? (args.page === 'list' ? 'trades' : args.page) ?? 'trades')
    if (!target) return JSON.stringify({ error: '未找到这个 Atlas 模块。', available: ASSISTANT_MODULES })
    const label = typeof args.label === 'string' && args.label.trim() ? args.label.trim().slice(0, 80) : moduleTitle(target)
    const params = new URLSearchParams()
    if (target === 'quick-notes') {
      const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : ''
      const matching = keyword ? env.quickNotes.filter(note => quickNoteMatches(note, keyword)) : []
      if (matching.length === 1) {
        const [note] = matching
        return JSON.stringify({ ok: true, ...registerReference({ kind: 'note', id: note.id }, note.title, true) })
      }
      if (keyword) params.set('q', keyword)
      else {
        const notes = sideEffects.navigation?.filter(item => item.destination.kind === 'note') ?? []
        if (notes.length === 1) return JSON.stringify({ ok: true, ...registerReference(notes[0].destination, notes[0].label, true) })
      }
    }
    if ((target === 'trades' || target === 'board') && env.readScope?.stageId) params.set('liveStage', env.readScope.stageId)
    if (target === 'trades' || target === 'board' || target === 'cases' || target === 'paper-trades' || target === 'live-history') {
      if (typeof args.status === 'string' && ['win', 'loss', 'breakeven', 'missed', 'open'].includes(args.status)) params.set('status', args.status)
      if (typeof args.symbol === 'string' && args.symbol.trim()) params.set('symbol', args.symbol.trim().toUpperCase())
      if (args.period === 'this-week' || args.period === 'this-month') params.set('period', args.period)
      if (typeof args.strategyName === 'string' && args.strategyName.trim()) {
        const strategy = findStrategyByName(args.strategyName)
        if (!strategy) return JSON.stringify({ error: '未找到指定策略，请核对策略名称。' })
        params.set('strategyId', strategy.id)
      }
    }
    if (target === 'dashboard' && (args.period === 'this-week' || args.period === 'this-month')) params.set('range', args.period)
    return JSON.stringify({ ok: true, ...registerReference({ kind: 'module', id: target, query: params.toString() }, label, true) })
  }

  const writeTargets = () => {
    const selectedIds = env.writePolicy?.selectedOnly ? new Set(env.selectedIds ?? []) : undefined
    const outsideSelection = '操作范围包含未勾选记录，请用 selectedOnly 查询后传入完整结果集。'
    if (selectedIds && !selectedIds.size) return { error: '当前范围没有勾选记录。' }
    if (typeof args.resultSet === 'string') {
      if (args.refs !== undefined) return { error: '请选择完整结果集或明确编号，两者只用一个。' }
      const rows = sideEffects.resultSets?.get(args.resultSet)
      if (selectedIds && rows?.some(trade => !selectedIds.has(trade.id))) return { error: outsideSelection }
      return rows?.length ? { rows } : { error: '当前结果集中没有匹配记录。请先核对筛选条件。' }
    }
    if (env.writePolicy?.requiresResultSet) return { error: '操作勾选记录应使用 selectedOnly 查询返回的完整结果集。' }
    if (!Array.isArray(args.refs) || args.refs.some(ref => typeof ref !== 'string' || !ref.trim())) {
      return { error: '请传入有效记录编号，或使用本轮查询返回的完整结果集。' }
    }
    const refs = [...new Set<string>(args.refs.map((ref: string) => ref.trim().toUpperCase()))]
    const rows = refs.flatMap(ref => {
      const trade = indexedTrade(env.trades, ref)
      return trade && inReadScope(trade) ? [trade] : []
    })
    if (selectedIds && rows.some(trade => !selectedIds.has(trade.id))) return { error: outsideSelection }
    if (refs.length !== rows.length) return { error: '有编号无效或超出当前范围，本项没有加入执行计划。' }
    return rows.length ? { rows } : { error: '未找到有效目标记录。' }
  }

  // ===== 实操执行工具（聚合进统一 Action Plan）=====
  if (name === 'plan_update_trades') {
    const targets = writeTargets()
    if (!targets.rows) return JSON.stringify({ error: targets.error })
    const matchedTrades = targets.rows
    let strategyId: string | undefined
    if (typeof args.strategyName === 'string' && args.strategyName.trim()) {
      const matchedStrategy = findStrategyByName(args.strategyName)
      if (!matchedStrategy) {
        return JSON.stringify({
          error: `未找到名为「${args.strategyName}」的唯一策略。请使用候选中的确切名称。`,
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
    if (addTags?.length) diffs.push({ label: '添加普通标签', after: addTags.join('、') })
    if (removeTags?.length) diffs.push({ label: '移除普通标签', after: removeTags.join('、') })
    if (addMistakeTags?.length) diffs.push({ label: '添加错因标签', after: addMistakeTags.join('、') })
    if (removeMistakeTags?.length) diffs.push({ label: '移除错因标签', after: removeMistakeTags.join('、') })
    if (starred !== undefined) diffs.push({ label: '星标', after: starred ? '加入星标' : '取消星标' })
    if (focusCase !== undefined) diffs.push({ label: '重点案例', after: focusCase ? '设为重点' : '取消重点' })

    if (!diffs.length) return JSON.stringify({ error: '未指定任何可修改字段。' })

    for (const t of matchedTrades.slice(0, 14)) sideEffects.referencedTrades.push(t)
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
        tradeRefs: refsList.slice(0, 14),
        patch: {
          ...(session ? { session } : {}),
          ...(timeframe ? { timeframe } : {}),
          ...(strategyId ? { strategyId } : {}),
          ...(psychology ? { psychology } : {}),
          ...(conviction !== undefined ? { conviction } : {}),
          ...(addTags ? { addTags } : {}),
          ...(removeTags ? { removeTags } : {}),
          ...(addMistakeTags ? { addMistakeTags } : {}),
          ...(removeMistakeTags ? { removeMistakeTags } : {}),
          ...(starred !== undefined ? { starred } : {}),
          ...(focusCase !== undefined ? { focusCase } : {}),
        },
      },
    })
    return JSON.stringify({ ok: true, queuedCount: matchedTrades.length, sampleRefs: refsList.slice(0, 14) })
  }

  if (name === 'plan_create_trade') {
    const symbol = typeof args.symbol === 'string' && args.symbol.trim() ? args.symbol.trim().toUpperCase().slice(0, 24) : ''
    const side = args.side === 'short' ? 'short' : args.side === 'long' ? 'long' : null
    const status = args.status === 'missed' ? 'missed' : args.status === 'planned' ? 'planned' : null
    if (!symbol || !side || !status) {
      return JSON.stringify({ error: '缺少必填字段 symbol / side(long|short) / status(planned|missed)。' })
    }
    const matchedStrategy = typeof args.strategyName === 'string' ? findStrategyByName(args.strategyName) : undefined
    if (typeof args.strategyName === 'string' && args.strategyName.trim() && !matchedStrategy) {
      return JSON.stringify({ error: '无法唯一匹配指定策略。', availableStrategies: env.strategies.map(strategy => strategy.name) })
    }
    const strategyId = matchedStrategy?.id ?? env.strategies[0]?.id ?? 'uncategorized'
    const session = typeof args.session === 'string' && args.session.trim()
      ? (normalizeSession(args.session.trim()) ?? args.session.trim()) : undefined
    const timeframe = typeof args.timeframe === 'string' && args.timeframe.trim() ? args.timeframe.trim().toUpperCase().slice(0, 16) : undefined
    const missReason = status === 'missed' && typeof args.missReason === 'string' && args.missReason in MISS_REASON_META
      ? args.missReason as MissReason : undefined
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
      ],
      payload: { kind: 'create_trade', symbol, side, status, strategyId, session, timeframe, missReason, tags, mistakeTags },
    })
    return JSON.stringify({ ok: true, queued: 'create_trade', symbol, status })
  }

  if (name === 'plan_fill_weekly_review') {
    const weekStart = typeof args.weekStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.weekStart)
      ? weekStartFor(args.weekStart)
      : readScope?.fromDay ?? weekStartFor(env.currentTradingDayKey)
    if (readScope?.fromDay && weekStart !== readScope.fromDay) {
      return JSON.stringify({ error: '目标周次不在本次复盘范围内。' })
    }
    const commitmentText = typeof args.commitmentText === 'string' && args.commitmentText.trim() ? args.commitmentText.trim().slice(0, 500) : undefined
    const commitmentCriteria = typeof args.commitmentCriteria === 'string' && args.commitmentCriteria.trim() ? args.commitmentCriteria.trim().slice(0, 500) : undefined

    const diffs: AgentActionDiffLine[] = []
    if (commitmentText) diffs.push({ label: '下周要做的一件事', after: commitmentText })
    if (commitmentCriteria) diffs.push({ label: '验收标准', after: commitmentCriteria })
    if (!diffs.length) return JSON.stringify({ error: '至少提供下周行动或验收标准。' })

    const range = formatWeeklyReviewRange(weekStart)
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `整理 ${range} 的下周行动`,
      summary: diffs.map(d => d.label).join(' · '),
      diffs,
      payload: {
        kind: 'fill_weekly_review',
        weekStart,
        stageId,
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

    const normalTrades = activeRecords(env.trades).filter(t => (t.tags ?? []).some(x => x.trim() === tag))
    const mistakeTrades = activeRecords(env.trades).filter(t => (t.mistakeTags ?? []).some(x => x.trim() === tag))
    const inNormalPreset = env.tagPresets.includes(tag)
    const inMistakePreset = env.mistakeTagPresets.includes(tag)

    const hasNormal = normalTrades.length > 0 || inNormalPreset
    const hasMistake = mistakeTrades.length > 0 || inMistakePreset
    if (!args.tagKind && hasNormal && hasMistake) {
      return JSON.stringify({ error: `普通标签和错因标签里都有「${tag}」，请指定要移除哪一种。`, candidates: ['normal', 'mistake'] })
    }
    const resolvedKind = args.tagKind === 'mistake' || (!args.tagKind && hasMistake) ? 'mistake' : 'normal'

    const affected = resolvedKind === 'mistake' ? mistakeTrades : normalTrades
    const inPreset = resolvedKind === 'mistake' ? inMistakePreset : inNormalPreset
    if (!affected.length && !inPreset) {
      const usedNormal = [...new Set(activeRecords(env.trades).flatMap(t => t.tags ?? []))].slice(0, 20)
      const usedMistake = [...new Set(activeRecords(env.trades).flatMap(t => t.mistakeTags ?? []))].slice(0, 20)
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
    if (!diffs.length) return JSON.stringify({ error: '指定范围里没有可移除的标签。' })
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
    const targets = writeTargets()
    if (!targets.rows) return JSON.stringify({ error: targets.error })
    const matchedTrades = targets.rows
    for (const t of matchedTrades.slice(0, 14)) sideEffects.referencedTrades.push(t)
    const refsList = matchedTrades.map(t => t.ref)
    sideEffects.actionItems.push({
      id: nextActionId(),
      risk: 'L2',
      title: `将 ${refsList.length} 条记录移入回收站`,
      summary: typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : '软删除，可在回收站或撤销栏恢复',
      diffs: [{ label: '移入回收站', after: refsList.slice(0, 5).join('、') + (refsList.length > 5 ? ` 等 ${refsList.length} 条` : '') }],
      payload: { kind: 'move_to_trash', tradeIds: matchedTrades.map(t => t.id), tradeRefs: refsList.slice(0, 14) },
    })
    return JSON.stringify({ ok: true, queued: 'move_to_trash', count: refsList.length, sampleRefs: refsList.slice(0, 14) })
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
