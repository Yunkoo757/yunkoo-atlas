// 交易日志数据模型。

export type TradeStatus = keyof typeof STATUS_META
export type TradeKind = keyof typeof TRADE_KIND_META

export type MissReason =
  | 'hesitation'
  | 'missed_setup'
  | 'no_alert'
  | 'rule_break'
  | 'other'

export type TradeSide = 'long' | 'short'

/** 平仓结果依据。`imported` 为兼容旧数据保留，也表示金额与 R 已共同确认。 */
export type TradeResultSource = 'pnl' | 'r' | 'price' | 'imported'

export type Conviction = 'low' | 'medium' | 'high' | 'urgent' // 信心度，沿用优先级视觉

export type ReviewStatus = 'unreviewed' | 'reviewed' | 'focus'

export function isReviewCompleted(status: ReviewStatus): boolean {
  return status === 'reviewed' || status === 'focus'
}

export type ReviewCategory = 'normal' | 'mistake' | 'focus' | 'ambiguous' | 'recheck' | 'mastered'

export type CaseType = 'exemplar' | 'mistake' | 'ambiguous' | 'missed'

export type MasteryState = 'new' | 'recheck' | 'mastered'

export interface TradeComment {
  id: string
  text: string
  createdAt: string
}

const ACTIVITY_KINDS = ['create', 'status', 'strategy', 'tag', 'comment', 'note', 'tradeKind'] as const
export type ActivityKind = (typeof ACTIVITY_KINDS)[number]

export interface ActivityEvent {
  id: string
  kind: ActivityKind
  timestamp: string
  status?: TradeStatus
  strategyId?: string
  fromStrategyId?: string
  tag?: string
  tagAction?: 'add' | 'remove'
  commentId?: string
  text?: string
  fromTradeKind?: TradeKind
  toTradeKind?: TradeKind
}

/** 检查原始字段是否为该枚举的自有字符串键。 */
export function isTradeMetadataKey<K extends string>(metadata: Record<K, unknown>, value: unknown): value is K {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(metadata, value)
}

export function isTradeSide(value: unknown): value is TradeSide {
  return value === 'long' || value === 'short'
}

/** 持久化活动允许旧时间文本；用于证明首次开仓时另行核对时间与顺序。 */
export function isActivityEvent(value: unknown): value is ActivityEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const event = value as Record<string, unknown>
  if (typeof event.id !== 'string' || !event.id.trim() || typeof event.timestamp !== 'string') return false
  if (!ACTIVITY_KINDS.some(kind => kind === event.kind)) return false
  if (event.status !== undefined && !isTradeMetadataKey(STATUS_META, event.status)) return false
  if (event.tagAction !== undefined && event.tagAction !== 'add' && event.tagAction !== 'remove') return false
  for (const kind of [event.fromTradeKind, event.toTradeKind]) {
    if (kind !== undefined && !isTradeMetadataKey(TRADE_KIND_META, kind)) return false
  }
  for (const field of ['strategyId', 'fromStrategyId', 'tag', 'commentId', 'text']) {
    if (event[field] !== undefined && typeof event[field] !== 'string') return false
  }
  return true
}

interface TradeBase {
  /** 回测记录的项目归属；案例使用同一字段保留回测来源。 */
  backtestProjectId?: string
  id: string
  ref: string // 形如 TRD-128
  symbol: string // 标的，如 BTC/AAPL
  side: TradeSide
  status: TradeStatus
  conviction: Conviction
  strategyId: string // 策略 ID，关联 Strategy 实体
  session?: string // 交易时段，如 London Open / Asia / New York
  /** 参与波段级别，如 15M / 1H / 4H */
  timeframe?: string
  /** 市场叙事，如 Bullish / Bearish（Notion Narrative） */
  narrative?: string
  /** 心理状态，如 Neutral / FOMO（Notion Psychology） */
  psychology?: string
  tags: string[]
  mistakeTags: string[]
  /**
   * 兼容镜像字段。案例的规范状态由 caseType 与 masteryState 推导，
   * 通过 reviewCaseClassification 边界同步写入。
   */
  reviewStatus: ReviewStatus
  /** 最近一次完成复盘的时间；用于今日闭环，不以开/平仓日期代替。 */
  reviewedAt?: string | null
  /**
   * 兼容镜像字段。案例的规范分类由 caseType 与 masteryState 推导，
   * 通过 reviewCaseClassification 边界同步写入。
   */
  reviewCategory: ReviewCategory
  /** 案例来源交易；仅案例使用，保证知识条目可追溯。 */
  sourceTradeId?: string
  /** 关联来源交易最近一次成功保存的正文快照；仅案例使用。 */
  sourceNoteHtml?: string
  /** 用户指定的决策时点截图，引用案例正文或来源快照中的现有附件。 */
  decisionImageId?: string | null
  /** 学习优先级；仅案例使用，不得与交易星标混用。 */
  isFocusCase?: boolean
  caseType?: CaseType
  masteryState?: MasteryState
  nextReviewAt?: string | null
  entry: number
  exit: number | null
  stopLoss?: number | null
  initialStopLoss?: number | null // 首次按价格平仓时冻结，避免后续移动止损改写历史 R
  /** 日志登记的止损距离，单位为 pips。止损价格及成交另存。 */
  stopLossPips?: number | null
  /** BTC 报价距离。报价每变动 1 个单位记 1 点。 */
  stopLossPoints?: number | null
  /** 手工登记的图表 Ticks，用于尚无报价规格的品种。 */
  initialStopTicks?: number | null
  size: number // 仓位
  pnl: number | null // 盈亏金额；null 表示尚未填写，0 表示真实保本
  /** 现金盈亏的来源币种；大写 ISO 4217 三字母代码，null 表示来源无法确认。 */
  cashCurrency?: string | null
  rMultiple: number | null // R 倍数；null 表示尚未填写，0 表示真实保本
  openingRisk?: TradeOpeningRisk
  settlement?: TradeSettlement
  resultSource?: TradeResultSource // 用户确认的结果依据；旧数据在载入时推断
  openedAt: string // ISO date
  recordedAt?: string // 记录收录时间；案例排序不受来源交易日期影响
  closedAt: string | null
  /** 平仓时固化的业务日，避免后来修改交易日起始小时改写历史事实。 */
  closedTradingDayKey?: string
  missReason?: MissReason
  note: string // 富文本（TipTap JSON 序列化后的 HTML，简化为 HTML 字符串）
  comments?: TradeComment[]
  activities?: ActivityEvent[]
  deletedAt?: string // 删除时间（ISO 格式），undefined 表示未删除
  /** 每次移入回收站都会生成新代次，永久删除据此拒绝 restore -> re-delete 的过期确认。 */
  deletionId?: string
  deletedBy?: string // 删除操作来源（可选，用于审计）
}

export interface TradeOpeningRisk {
  amountUsd: number
  stopRiskUsd?: number
  /** Confirmed USD value of a one-point price change for one recorded unit of size. */
  usdPerPriceUnit?: number
  confirmedAt?: string
}

export interface TradeExecution {
  id: string
  kind: 'open' | 'close'
  at: string
  quantity: number
  price: number
  commission: number | null
  reason?: string
  /** 附在已成交开仓订单上的计划止损价，来源于 OANDA 订单历史的「止损价格」。 */
  attachedStopPrice?: number
}

/** Origin amounts are retained so reconciling a net statement never deducts fees twice. */
export interface TradeSettlement {
  source: 'oanda' | 'ctrader'
  symbol: string
  currency: 'USD'
  net: number
  gross: number | null
  commission: number | null
  financing?: number | null
  executions: TradeExecution[]
}

/** 实盘交易的 v12 阶段归属；undefined 仅在解码 v1-v11 时接受。 */
export type LiveTrade = TradeBase & {
  tradeKind: 'live'
  liveStageId?: string | null
}

/** 纸面交易不属于实盘阶段，持久化形状不得包含 liveStageId。 */
export type PaperTrade = TradeBase & {
  tradeKind: 'paper'
}

/** 案例在 v12 沿用其实盘来源的阶段归属；undefined 仅在解码 v1-v11 时接受。 */
export type CaseTrade = TradeBase & {
  tradeKind: 'case'
  liveStageId?: string | null
}

/** 归属由快照合同强制校验：必须有 backtestProjectId，不能持久化 liveStageId。 */
export type BacktestTrade = TradeBase & {
  tradeKind: 'backtest'
  liveStageId?: string | null
}

export type Trade = LiveTrade | PaperTrade | CaseTrade | BacktestTrade

/**
 * ISO 4217 active List One snapshot，发布日 2026-01-01。
 * 来源：SIX Financial Information AG（ISO 4217 官方 Maintenance Agency）
 * https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml
 * 固化于代码中，避免 Windows/macOS 客户端因运行平台 ICU 版本不同而产生不同判断。
 */
const ISO_4217_CODES = new Set(`
AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF
CHE CHF CHW CLF CLP CNY COP COU CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP
GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD
KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO
NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD
SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD USN UYI UYU UYW UZS VED VES VND
VUV WST XAD XAF XAG XAU XBA XBB XBC XBD XCD XCG XDR XOF XPD XPF XPT XSU XTS XUA XXX YER ZAR ZMW ZWG
`.trim().split(/\s+/))

/** 将来源币种规范为 ISO 4217 大写代码；无法确认时返回 null。 */
export function normalizeCashCurrency(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toUpperCase()
  return ISO_4217_CODES.has(normalized) ? normalized : null
}

export const STATUS_META = {
  planned: { label: '计划中', order: 0 },
  open: { label: '持仓中', order: 1 },
  missed: { label: '错过', order: 2 },
  win: { label: '盈利', order: 3 },
  breakeven: { label: '保本', order: 4 },
  loss: { label: '亏损', order: 5 },
}

export const TRADE_KIND_META = {
  live: { label: '实盘' },
  paper: { label: '模拟' },
  case: { label: '案例' },
  backtest: { label: '回测' },
}

export const REVIEW_CATEGORY_META: Record<ReviewCategory, { label: string }> = {
  normal: { label: '普通' },
  mistake: { label: '错题' },
  focus: { label: '重点' },
  ambiguous: { label: '模糊' },
  recheck: { label: '待复看' },
  mastered: { label: '已掌握' },
}

export const CASE_TYPE_META: Record<CaseType, { label: string }> = {
  exemplar: { label: '优秀范例' },
  mistake: { label: '错误案例' },
  ambiguous: { label: '模糊决策' },
  missed: { label: '错过机会' },
}

export const MASTERY_STATE_META: Record<MasteryState, { label: string }> = {
  new: { label: '新案例' },
  recheck: { label: '待复看' },
  mastered: { label: '已掌握' },
}

export const MISS_REASON_META: Record<MissReason, { label: string }> = {
  hesitation: { label: '犹豫未进' },
  missed_setup: { label: '错过形态' },
  no_alert: { label: '未设提醒' },
  rule_break: { label: '违反规则' },
  other: { label: '其他' },
}

export const CONVICTION_META: Record<Conviction, { label: string }> = {
  urgent: { label: '极高' },
  high: { label: '高' },
  medium: { label: '中' },
  low: { label: '低' },
}

/** 新建/编辑时可选的波段级别预设 */
export const TIMEFRAME_PRESETS = [
  '1M',
  '5M',
  '15M',
  '30M',
  '1H',
  '2H',
  '4H',
  '1D',
  '1W',
] as const

export type TimeframePreset = (typeof TIMEFRAME_PRESETS)[number]

/** 未录入时的默认波段级别 */
export const DEFAULT_TIMEFRAME: TimeframePreset = '4H'

/** 规范化波段级别：对齐 TIMEFRAME_PRESETS，兼容 Notion/中英文别名 */
export function normalizeTimeframe(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  let raw = value.trim().toUpperCase().replace(/\s+/g, '')
  if (!raw) return undefined

  raw = raw
    .replace(/小时/g, 'H')
    .replace(/分钟/g, 'M')
    .replace(/日线/g, 'D')
    .replace(/天|日/g, 'D')
    .replace(/周线?/g, 'W')
    .replace(/MINUTES?/g, 'M')
    .replace(/MINS?/g, 'M')
    .replace(/HOURS?/g, 'H')
    .replace(/HRS?/g, 'H')
    .replace(/DAILY/g, '1D')
    .replace(/DAYS?/g, 'D')
    .replace(/WEEKLY/g, '1W')
    .replace(/WEEKS?/g, 'W')

  const hPrefix = /^H(\d+)$/.exec(raw)
  if (hPrefix) raw = `${hPrefix[1]}H`
  const mPrefix = /^M(\d+)$/.exec(raw)
  if (mPrefix) raw = `${mPrefix[1]}M`
  const dPrefix = /^D(\d+)$/.exec(raw)
  if (dPrefix) raw = dPrefix[1] === '1' ? '1D' : `${dPrefix[1]}D`
  const wPrefix = /^W(\d+)$/.exec(raw)
  if (wPrefix) raw = wPrefix[1] === '1' ? '1W' : `${wPrefix[1]}W`

  const compact = /^(\d+)(M|H|D|W)$/.exec(raw)
  if (compact) {
    const amount = compact[1]!
    const unit = compact[2]! as 'M' | 'H' | 'D' | 'W'
    if (unit === 'D' && amount === '1') return '1D'
    if (unit === 'W' && amount === '1') return '1W'
    return `${amount}${unit}`
  }

  if ((TIMEFRAME_PRESETS as readonly string[]).includes(raw)) return raw
  return raw
}

/** 解析波段级别；空值回退默认 4H */
export function resolveTimeframe(value: string | null | undefined): string {
  return normalizeTimeframe(value) ?? DEFAULT_TIMEFRAME
}

export type TimeframeTone = 'minute' | 'hour' | 'day' | 'other'

/** 波段级别色调：分钟 / 小时 / 日线，便于胶囊分色 */
export function getTimeframeTone(value: string | null | undefined): TimeframeTone {
  const key = normalizeTimeframe(value)
  if (!key) return 'other'
  if (/^\d+M$/.test(key)) return 'minute'
  if (/^\d+H$/.test(key)) return 'hour'
  if (/^\d+[DW]$/.test(key)) return 'day'
  return 'other'
}

/** 判断交易是否已删除（软删除） */
export function isTradeDeleted(trade: Trade): boolean {
  return trade.deletedAt !== undefined
}

/** 判断交易是否已过期（剩余天数 ≤ 0，与回收站 UI 同一边界） */
export function isTradeExpired(trade: Trade): boolean {
  const remainingDays = getTradeRemainingDays(trade)
  return remainingDays !== null && remainingDays <= 0
}

/** 计算距离 30 天的剩余天数；非法、无时区或未来时间返回 null，绝不视为到期。 */
export function getTradeRemainingDays(trade: Trade): number | null {
  if (!trade.deletedAt) return null
  if (!/^\d{4}-\d{2}-\d{2}T/.test(trade.deletedAt) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(trade.deletedAt)) {
    return null
  }
  const deletedTime = new Date(trade.deletedAt).getTime()
  if (!Number.isFinite(deletedTime)) return null
  const now = Date.now()
  if (deletedTime > now) return null
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000
  const remainingMs = thirtyDaysMs - (now - deletedTime)
  return Math.max(0, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)))
}
