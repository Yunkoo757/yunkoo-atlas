import { normalizeTimeframe, STATUS_META, type Trade } from '@/data/trades'
import type { Strategy } from '@/data/strategies'
import { commitSnapshotBatch } from '@/lib/committedPublish'
import { fmtPrice, fmtR } from '@/lib/format'
import { prepareTradeResultEdit, reopenReviewAfterResultChange } from '@/lib/tradeResult'
import { resolveTradeResultSource } from '@/lib/tradeTruth'
import { initialStopDistance, storedStopDistance, storedDistancePerTick } from '@/lib/initialStopDistance'
import { usesBtcQuotePoints } from '@/lib/stopDistance'
import { getTradeSessionMeta, normalizeSession } from '@/lib/tradeView'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { getStorage } from '@/storage/provider'
import { pickPersisted } from '@/storage/snapshotProjection'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { appendBoundedHistory, createStoreUndoAction } from '@/store/tradeHistory'
import { useStore } from '@/store/useStore'
import type { ReviewGap } from './contracts'
import { RECORD_REPAIR_LABELS, type RecordRepairField, type RecordRepairIntent } from './recordRepairIntent'
import { auditRecordReadiness } from './weeklyReadiness'
import type { AssistantContext } from './conversationEvidence'
import { filteredReadiness, type ReadinessFilter } from './weeklyReviewQuestion'

export interface RepairRow {
  id: string
  gaps: ReviewGap[]
}

export interface RecordRepairRequest {
  librarySession: number
  rows: RepairRow[]
  intent?: RecordRepairIntent
  trustedOpeningOnly?: boolean
}

export interface RepairChange {
  label: string
  before: string
  after: string
  source?: string
}

export interface RecordRepairPreview {
  librarySession: number
  before: Trade
  after: Trade
  changes: RepairChange[]
  changesReview: boolean
}

export function repairRows(context: AssistantContext, refs: readonly string[] = [], includeComplete = false, filter: ReadinessFilter = 'all'): RepairRow[] {
  const explicit = new Set(refs)
  const weekly = filteredReadiness(context, filter)
  const audited = new Map(weekly.map(row => [row.trade.id, row.gaps]))
  const records = context.records.flatMap(row => {
    const trade = context.tradesByAlias[row.ref]
    if (!trade || (explicit.size && !explicit.has(trade.ref.toUpperCase()))) return []
    return [{ id: trade.id, gaps: audited.get(trade.id) ?? row.reviewGaps ?? [] }]
  })
  if (explicit.size || !context.weeklyReadiness) return records
  return weekly.length ? weekly.map(row => ({ id: row.trade.id, gaps: row.gaps })) : includeComplete ? records : []
}

export function currentRepairGaps(trade: Trade, trades: readonly Trade[]) {
  const original = trade.tradeKind === 'case'
    ? trades.find(item => item.id === trade.sourceTradeId && !item.deletedAt && item.tradeKind !== 'case')
    : trade
  const gaps = auditRecordReadiness(trade, original ?? null)
  return trade.tradeKind === 'case' ? gaps.filter(gap => !['missingStop', 'missingStopPips', 'invalidPlannedStop'].includes(gap)) : gaps
}

export function suggestedRepairField(gaps: readonly ReviewGap[]): RecordRepairField {
  if (gaps.some(gap => gap === 'missingStop' || gap === 'invalidPlannedStop')) return 'initialStop'
  if (gaps.includes('missingSession')) return 'session'
  return 'session'
}

function decimal(value: string, label: string) {
  const normalized = value.includes(',') && /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value) ? value.replace(/,/g, '') : value
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(normalized) || !Number.isFinite(Number(normalized))) {
    throw new Error(`请填写有效的${label}。`)
  }
  return Number(normalized)
}

function stopPatch(trade: Trade, value: string): Partial<Trade> {
  if (trade.tradeKind === 'case' || trade.status === 'missed') throw new Error('请在原交易中核对初始止损价。')
  const next = decimal(value, '初始止损价')
  const entry = trade.entry
  if (next === 0 || (Number.isFinite(entry) && entry !== 0 &&
    (trade.side === 'long' ? next >= entry : next <= entry))) {
    throw new Error(trade.side === 'long' ? '做多的初始止损价应低于登记入场价。' : '做空的初始止损价应高于登记入场价。')
  }
  const currentStop = trade.stopLoss == null || trade.stopLoss === 0 || trade.stopLoss === trade.initialStopLoss ? next : trade.stopLoss
  const patch = { initialStopLoss: next, stopLoss: currentStop }
  if (resolveTradeResultSource(trade) !== 'price') return patch
  const edit = prepareTradeResultEdit({ ...trade, ...patch }, { kind: 'execution', patch: { stopLoss: currentStop } })
  if (edit.patch.rMultiple == null && trade.rMultiple != null) throw new Error('缺少可以重新核算 R 的价格，请在原交易中核对。')
  return { ...patch, ...edit.patch, ...(edit.status ? { status: edit.status } : {}) }
}

function fieldValue(trade: Trade, field: Exclude<RecordRepairField, 'note'>, strategies: readonly Strategy[]) {
  switch (field) {
    case 'initialStop': return trade.initialStopLoss ? fmtPrice(trade.initialStopLoss) : '未登记'
    case 'stopPips': {
      const { field, value } = initialStopDistance(trade)
      return trade[field] == null || value == null ? '未登记' : `${value} ticks`
    }
    case 'position': return trade.size ? String(trade.size) : '未登记'
    case 'session': {
      const session = getTradeSessionMeta(trade)
      return session ? session.label + (trade.session?.trim() ? '' : '（来自旧标签）') : '未登记'
    }
    case 'timeframe': return trade.timeframe ?? '未登记'
    case 'strategy': return strategies.find(strategy => strategy.id === trade.strategyId)?.name ?? '未登记'
  }
}

export function planRecordRepair(trade: Trade, session: number, field: RecordRepairField, input: string,
  strategies: readonly Strategy[]): RecordRepairPreview {
  if (field === 'note') throw new Error('请打开原记录并亲自填写复盘正文。')
  const value = input.trim()
  if (!value) throw new Error(`请填写${RECORD_REPAIR_LABELS[field]}。`)
  let patch: Partial<Trade> = {}
  if (field === 'initialStop') {
    patch = stopPatch(trade, value)
  } else if (field === 'stopPips') {
    const { field } = initialStopDistance(trade)
    const suffix = value.match(/(?:pips?|ticks?|点)$/i)?.[0]
    const amount = decimal(suffix ? value.slice(0, -suffix.length).trim() : value, '初始止损距离')
    if (amount < 0) throw new Error('初始止损距离不能为负数。')
    if (!suffix || /^ticks?$/i.test(suffix)) {
      if (!Number.isSafeInteger(amount)) throw new Error('请填写整数 Ticks。')
      patch = { [field]: storedStopDistance(trade.symbol, amount) }
    } else if (storedDistancePerTick(trade.symbol) !== null &&
      (usesBtcQuotePoints(trade.symbol) ? suffix === '点' : /^pips?$/i.test(suffix))) {
      patch = { [field]: amount }
    } else {
      throw new Error('请填写 TradingView 仓位工具中的 Ticks。')
    }
  } else if (field === 'position') {
    const size = decimal(value, '仓位数量')
    if (size <= 0) throw new Error('仓位数量应大于 0。')
    patch = prepareTradeResultEdit(trade, { kind: 'execution', patch: { size } }).patch
  } else if (field === 'strategy') {
    const strategy = strategies.find(item => item.id === value || item.name === value)
    if (!strategy) throw new Error('请选择已有策略。')
    patch = { strategyId: strategy.id }
  } else if (field === 'session') {
    if (value.length > 60) throw new Error('交易时段最多 60 个字符。')
    patch = { session: normalizeSession(value) }
  } else {
    if (value.length > 20) throw new Error('交易周期最多 20 个字符。')
    patch = { timeframe: normalizeTimeframe(value) }
  }
  const after = reopenReviewAfterResultChange(trade, { ...trade, ...patch })
  const displayPrice = (price?: number | null) => price ? fmtPrice(price) : '未登记'
  const changes: RepairChange[] = []
  const beforeValue = fieldValue(trade, field, strategies)
  const afterValue = fieldValue(after, field, strategies)
  if (beforeValue !== afterValue) changes.push({ label: RECORD_REPAIR_LABELS[field], before: beforeValue, after: afterValue })
  if (trade.stopLoss !== after.stopLoss) changes.push({ label: '记录止损价', before: displayPrice(trade.stopLoss), after: displayPrice(after.stopLoss) })
  if (trade.rMultiple !== after.rMultiple) changes.push({ label: 'R 倍数', before: fmtR(trade.rMultiple), after: fmtR(after.rMultiple) })
  if (trade.status !== after.status) changes.push({ label: '交易结果', before: STATUS_META[trade.status].label, after: STATUS_META[after.status].label })
  if (!changes.length) throw new Error('这个值已经登记。')
  return { librarySession: session, before: trade, after, changes,
    changesReview: trade.reviewStatus !== after.reviewStatus }
}

export async function saveRecordRepair(preview: RecordRepairPreview) {
  return saveRecordRepairs([preview])
}

export async function saveRecordRepairs(previews: readonly RecordRepairPreview[]) {
  const librarySession = previews[0]?.librarySession
  const ids = new Set(previews.map(preview => preview.before.id))
  if (librarySession === undefined || ids.size !== previews.length || previews.some(preview => preview.librarySession !== librarySession)) {
    throw new Error('请重新选择要补录的记录。')
  }
  if (previews.some(({ before, after }) => {
    const expected = reopenReviewAfterResultChange(before, { ...after, reviewStatus: before.reviewStatus, reviewedAt: before.reviewedAt })
    return after.id !== before.id || after.note !== before.note ||
      after.reviewStatus !== expected.reviewStatus || after.reviewedAt !== expected.reviewedAt
  })) throw new Error('请打开原记录并亲自填写正文或确认完成复盘。')
  const storage = getStorage()
  const result = await commitSnapshotBatch({
    source: 'ReviewAssistant', beforeCommit: flushStorageBeforeCutover, persist: snapshot => storage.saveSnapshot(snapshot),
  }, async writer => {
    const revision = capturePersistedStateRevision()
    const state = revision.state
    const live = new Map(state.trades.filter(item => ids.has(item.id) && !item.deletedAt).map(item => [item.id, item]))
    if (state.librarySession !== librarySession || previews.some(preview => live.get(preview.before.id) !== preview.before)) {
      throw new Error('记录已变化，请重新查看原值和预览。')
    }
    if (previews.some(({ before, after }) => before.strategyId !== after.strategyId && !state.strategies.some(item => item.id === after.strategyId))) {
      throw new Error('所选策略已变化，请重新选择。')
    }
    const after = previews.map(preview => preview.after)
    const action = createStoreUndoAction('助手补录与修正', previews.map(preview => preview.before), after)
    const afterById = new Map(after.map(item => [item.id, item]))
    const trades = state.trades.map(item => afterById.get(item.id) ?? item)
    await writer.commit(pickPersisted({ ...state, trades }, revision.shortcutBindings))
    const latest = capturePersistedStateRevision()
    if (!hasSamePersistedStateRevision(revision, latest)) {
      await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
      throw new Error('保存期间记录有更新，请重新预览。')
    }
    writer.publish(() => useStore.setState({ trades,
      ...(action ? { undoStack: appendBoundedHistory(state.undoStack, action), redoStack: [] } : {}),
    }))
    return { result: { saved: previews.length, actionId: action?.actionId } }
  })
  return result
}
