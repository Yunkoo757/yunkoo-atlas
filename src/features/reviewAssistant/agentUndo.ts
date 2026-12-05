import type { QuickNote } from '@/data/quickNotes'
import type { Trade } from '@/data/trades'
import type { WeeklyReview } from '@/data/weeklyReviews'

export interface AgentUndoState {
  trades: Trade[]
  weeklyReviews: WeeklyReview[]
  quickNotes: QuickNote[]
  starredIds: string[]
  tagPresets: string[]
  mistakeTagPresets: string[]
}

type RecordChange<T> = { id: string; before?: T; after?: T }
type MembershipChange = { added: string[]; removed: string[] }
export interface AgentUndoDelta {
  trades: RecordChange<Trade>[]
  weeklyReviews: RecordChange<WeeklyReview>[]
  quickNotes: RecordChange<QuickNote>[]
  starredIds: MembershipChange
  tagPresets: MembershipChange
  mistakeTagPresets: MembershipChange
}

const sameValue = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)
const conflict = () => new Error('这批操作涉及的记录后来有改动，请核对后手动调整。其他编辑已保留。')

export function agentUndoState({ trades, weeklyReviews, quickNotes, starredIds, tagPresets, mistakeTagPresets }: AgentUndoState): AgentUndoState {
  return { trades, weeklyReviews, quickNotes, starredIds, tagPresets, mistakeTagPresets }
}

function recordChanges<T extends { id: string }>(before: readonly T[], after: readonly T[]): RecordChange<T>[] {
  if (before === after) return []
  const old = new Map(before.map(record => [record.id, record]))
  const changes = after.flatMap(record => {
    const previous = old.get(record.id)
    old.delete(record.id)
    return sameValue(previous, record) ? [] : [{ id: record.id, before: previous, after: record }]
  })
  return [...changes, ...[...old.values()].map(record => ({ id: record.id, before: record }))]
}

function memberships(before: string[], after: string[]): MembershipChange {
  const old = new Set(before)
  const next = new Set(after)
  return { added: after.filter(id => !old.has(id)), removed: before.filter(id => !next.has(id)) }
}

export function agentUndoDelta(before: AgentUndoState, after: AgentUndoState): AgentUndoDelta {
  return {
    trades: recordChanges(before.trades, after.trades),
    weeklyReviews: recordChanges(before.weeklyReviews, after.weeklyReviews),
    quickNotes: recordChanges(before.quickNotes, after.quickNotes),
    starredIds: memberships(before.starredIds, after.starredIds),
    tagPresets: memberships(before.tagPresets, after.tagPresets),
    mistakeTagPresets: memberships(before.mistakeTagPresets, after.mistakeTagPresets),
  }
}

function undoRecords<T extends { id: string }>(records: T[], changes: RecordChange<T>[]): T[] {
  if (!changes.length) return records
  const byId = new Map(records.map(record => [record.id, record]))
  for (const { id, before, after } of changes) {
    const record = byId.get(id)
    if (!before || !after) {
      if (!sameValue(record, after)) throw conflict()
      if (before) byId.set(id, before)
      else byId.delete(id)
      continue
    }
    if (!record) throw conflict()
    const next = { ...record } as Record<string, unknown>
    const old = before as Record<string, unknown>
    const written = after as Record<string, unknown>
    for (const key of new Set([...Object.keys(old), ...Object.keys(written)])) {
      if (sameValue(old[key], written[key])) continue
      // 后续编辑的时间戳可以保留，业务字段须与回执一致才能回退。
      if (key === 'updatedAt' && !sameValue(next[key], written[key])) continue
      if (!sameValue(next[key], written[key])) throw conflict()
      if (Object.prototype.hasOwnProperty.call(old, key)) next[key] = old[key]
      else delete next[key]
    }
    byId.set(id, next as T)
  }
  return [...byId.values()]
}

function undoMembership(current: string[], change: MembershipChange): string[] {
  if (!change.added.length && !change.removed.length) return current
  const ids = new Set(current)
  if (change.added.some(id => !ids.has(id)) || change.removed.some(id => ids.has(id))) throw conflict()
  for (const id of change.added) ids.delete(id)
  for (const id of change.removed) ids.add(id)
  return [...ids]
}

export function applyAgentUndo(state: AgentUndoState, deltas: readonly AgentUndoDelta[]): AgentUndoState {
  let current = state
  for (const delta of [...deltas].reverse()) {
    if (delta.weeklyReviews.some(change => current.weeklyReviews.some(review => review.id === change.id &&
      review.status === 'completed' && change.after?.status !== 'completed'))) throw conflict()
    const trades = undoRecords(current.trades, delta.trades)
    const weeklyReviews = undoRecords(current.weeklyReviews, delta.weeklyReviews)
    const starredIds = undoMembership(current.starredIds, delta.starredIds)
    const removedTradeIds = new Set(delta.trades.filter(change => !change.before).map(change => change.id))
    if (removedTradeIds.size && (trades.some(t => t.sourceTradeId && removedTradeIds.has(t.sourceTradeId)) ||
      starredIds.some(id => removedTradeIds.has(id)) || weeklyReviews.some(review => [
        ...review.highlightTradeIds, ...review.mistakeTradeIds, ...review.followUpTradeIds,
        ...(review.previousCommitment?.evidence.map(item => item.id) ?? []),
      ].some(id => removedTradeIds.has(id))))) throw conflict()
    current = {
      trades, weeklyReviews, starredIds, quickNotes: undoRecords(current.quickNotes, delta.quickNotes),
      tagPresets: undoMembership(current.tagPresets, delta.tagPresets),
      mistakeTagPresets: undoMembership(current.mistakeTagPresets, delta.mistakeTagPresets),
    }
  }
  return current
}
