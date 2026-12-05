import { normalizeTimeframe, STATUS_META, type Trade } from '@/data/trades'
import type { Strategy } from '@/data/strategies'
import { appendActivity } from '@/lib/activities'
import { commitSnapshotBatch } from '@/lib/committedPublish'
import { fmtPrice, fmtR } from '@/lib/format'
import { syncReviewCaseSourceNotes } from '@/lib/reviewCaseSources'
import { prepareTradeResultEdit, reopenReviewAfterResultChange } from '@/lib/tradeResult'
import { resolveTradeResultSource } from '@/lib/tradeTruth'
import { stopDistanceField } from '@/lib/stopDistance'
import { getTradeSessionMeta, normalizeSession } from '@/lib/tradeView'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { hasNoteDraft, noteDraftKey } from '@/storage/noteDrafts'
import { getStorage } from '@/storage/provider'
import { pickPersisted } from '@/storage/snapshotProjection'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { appendBoundedHistory, createStoreUndoAction } from '@/store/tradeHistory'
import { useStore } from '@/store/useStore'
import { RECORD_ACTION_SAVED, type ReviewGap } from './contracts'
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
  noteAddition?: string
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
  return 'note'
}

function toHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')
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
      const field = stopDistanceField(trade.settlement?.symbol ?? trade.symbol)
      const unit = field === 'stopLossPoints' ? '点' : 'pips'
      const value = trade[field]
      return value == null ? '未登记' : `${value} ${unit}`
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
  const value = input.trim()
  if (!value) throw new Error(`请填写${RECORD_REPAIR_LABELS[field]}。`)
  let patch: Partial<Trade> = {}
  if (field === 'note') {
    if (value.length > 2400) throw new Error('一次最多追加 2400 个字符。')
    const block = `<p>${toHtml(value)}</p>`
    if (trade.note.endsWith(block)) throw new Error('这段内容已在复盘正文末尾。')
    patch = { note: trade.note ? `${trade.note}\n${block}` : block }
  } else if (field === 'initialStop') {
    patch = stopPatch(trade, value)
  } else if (field === 'stopPips') {
    const distanceField = stopDistanceField(trade.settlement?.symbol ?? trade.symbol)
    if (distanceField === 'stopLossPoints' && /pips?$/i.test(value)) throw new Error('BTC 按报价点登记，请填写点数。')
    const points = decimal(value.replace(/\s*(?:pips?|点)$/i, ''), '止损点数')
    if (points < 0) throw new Error('止损点数应大于或等于 0。')
    patch = { [distanceField]: points }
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
  if (field !== 'note') {
    const beforeValue = fieldValue(trade, field, strategies)
    const afterValue = fieldValue(after, field, strategies)
    if (beforeValue !== afterValue) changes.push({ label: RECORD_REPAIR_LABELS[field], before: beforeValue, after: afterValue })
  }
  if (trade.stopLoss !== after.stopLoss) changes.push({ label: '登记止损价', before: displayPrice(trade.stopLoss), after: displayPrice(after.stopLoss) })
  if (trade.rMultiple !== after.rMultiple) changes.push({ label: 'R 倍数', before: fmtR(trade.rMultiple), after: fmtR(after.rMultiple) })
  if (trade.status !== after.status) changes.push({ label: '交易结果', before: STATUS_META[trade.status].label, after: STATUS_META[after.status].label })
  if (field !== 'note' && !changes.length) throw new Error('这个值已经登记。')
  return { librarySession: session, before: trade, after, changes, noteAddition: field === 'note' ? value : undefined,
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
  const storage = getStorage()
  const noteRepairs = previews.filter(preview => preview.noteAddition)
  const noteDraftExists = () => noteRepairs.some(preview => hasNoteDraft(noteDraftKey('trade', preview.before.id)))
  const requireCleanNote = () => {
    if (noteDraftExists()) throw new Error('正文还有编辑待保存。请先保存正文，再重新预览。')
  }
  requireCleanNote()
  const result = await commitSnapshotBatch({
    source: 'ReviewAssistant', beforeCommit: flushStorageBeforeCutover, persist: snapshot => storage.saveSnapshot(snapshot),
  }, async writer => {
    const revision = capturePersistedStateRevision()
    const state = revision.state
    const live = new Map(state.trades.filter(item => ids.has(item.id) && !item.deletedAt).map(item => [item.id, item]))
    if (state.librarySession !== librarySession || previews.some(preview => live.get(preview.before.id) !== preview.before)) {
      throw new Error('记录已变化，请重新查看原值和预览。')
    }
    requireCleanNote()
    if (previews.some(({ before, after }) => before.strategyId !== after.strategyId && !state.strategies.some(item => item.id === after.strategyId))) {
      throw new Error('所选策略已变化，请重新选择。')
    }
    const after = previews.map(preview => preview.noteAddition
      ? appendActivity(preview.after, { kind: 'note', timestamp: new Date().toISOString() }) : preview.after)
    const action = createStoreUndoAction('助手补录与修正', previews.map(preview => preview.before), after)
    const afterById = new Map(after.map(item => [item.id, item]))
    const updated = state.trades.map(item => afterById.get(item.id) ?? item)
    const trades = noteRepairs.length ? syncReviewCaseSourceNotes(updated) : updated
    await writer.commit(pickPersisted({ ...state, trades }, revision.shortcutBindings))
    const latest = capturePersistedStateRevision()
    if (!hasSamePersistedStateRevision(revision, latest) || noteDraftExists()) {
      await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
      throw new Error('保存期间记录有更新，请重新预览。')
    }
    writer.publish(() => useStore.setState({ trades,
      ...(action ? { undoStack: appendBoundedHistory(state.undoStack, action), redoStack: [] } : {}),
    }))
    return { result: { saved: previews.length, actionId: action?.actionId } }
  })
  if (typeof window !== 'undefined') {
    for (const { before } of noteRepairs) window.dispatchEvent(new CustomEvent(RECORD_ACTION_SAVED, { detail: before.id }))
  }
  return result
}
