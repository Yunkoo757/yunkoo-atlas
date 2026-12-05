import type { Trade } from '@/data/trades'
import { mergeTagPresets, tagFields, type TagKind } from '@/lib/tags'
import type { ReviewPoolPreset } from '@/lib/reviewPools'
import type { SavedTradeView } from '@/lib/savedTradeViews'
import type { DisplayPrefs } from '@/lib/tradeFilters'
import type { UndoAction } from '@/lib/tradeUndo'

export interface TagLibraryState {
  tagPresets: string[]
  mistakeTagPresets: string[]
  trades: Trade[]
  savedTradeViews: SavedTradeView[]
  reviewPoolPresets: ReviewPoolPreset[]
  display: DisplayPrefs
}

const rememberedViews = { trade: '交易日志上次筛选', case: '案例库上次筛选', today: '今日记录上次筛选' } as const
const rememberedKeys = Object.keys(rememberedViews) as Array<keyof typeof rememberedViews>
type AffectedRecord = Pick<Trade, 'id' | 'ref' | 'symbol' | 'tradeKind'> & { trashed: boolean }
type AffectedFilter = { id: string; name: string }

export interface TagRenamePreview {
  kind: TagKind
  from: string
  to: string
  merge: boolean
  records: AffectedRecord[]
  filters: AffectedFilter[]
  pools: AffectedFilter[]
  remembered: Array<keyof typeof rememberedViews>
}

export interface HistoricalTag {
  name: string
  recordCount: number
}

export function listHistoricalTags(state: Pick<TagLibraryState, 'trades' | 'tagPresets' | 'mistakeTagPresets'>, kind: TagKind): HistoricalTag[] {
  const { record, presets } = tagFields[kind]
  const existing = new Set(state[presets])
  const counts = new Map<string, number>()
  for (const trade of state.trades) {
    if (trade.deletedAt) continue
    for (const name of new Set(trade[record].map((tag) => tag.trim()))) {
      if (name && !existing.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  return mergeTagPresets(counts.keys()).map(name => ({ name, recordCount: counts.get(name)! }))
}

export function previewTagRename(state: TagLibraryState, kind: TagKind, from: string, name: string): TagRenamePreview {
  const to = name.trim()
  const { record, presets, facet } = tagFields[kind]
  if (!state[presets].includes(from)) throw new Error('原标签已从标签库移除，请返回设置。')
  if (!to) throw new Error('请输入新标签名。')
  if (from === to) throw new Error('请输入与原标签不同的名称。')

  const records = state.trades.filter(trade => trade[record].some(tag => tag.trim() === from))
    .map(({ id, ref, symbol, tradeKind, deletedAt }) => ({ id, ref, symbol, tradeKind, trashed: Boolean(deletedAt) }))
  const filters = state.savedTradeViews.filter(view => view.search[facet]?.trim() === from)
    .map(({ id, name: label }) => ({ id, name: label }))
  const pools = state.reviewPoolPresets.filter(pool => pool.filters[record].some(tag => tag.trim() === from))
    .map(({ id, name: label }) => ({ id, name: label }))
  const remembered = rememberedKeys.filter(key => {
    const route = state.display.workspaceMemory?.[key]
    return route && new URLSearchParams(route.search).get(facet)?.trim() === from
  })
  const merge = state[presets].includes(to) || state.trades.some(trade => trade[record].some(tag => tag.trim() === to))
  return { kind, from, to, merge, records, filters, pools, remembered }
}

export function rememberedTagFilterLabel(key: TagRenamePreview['remembered'][number]): string {
  return rememberedViews[key]
}

function replaceName(values: string[], from: string, to: string): string[] {
  if (!values.some(value => value.trim() === from)) return values
  let targetSeen = false
  return values.flatMap(value => {
    if (value.trim() !== from && value.trim() !== to) return [value]
    if (targetSeen) return []
    targetSeen = true
    return [to]
  })
}

export function applyTagRename(state: TagLibraryState, preview: TagRenamePreview, updatedAt: string): TagLibraryState {
  const { from, to } = preview
  const { record, presets, facet } = tagFields[preview.kind]
  const recordIds = new Set(preview.records.map(trade => trade.id))
  const viewIds = new Set(preview.filters.map(view => view.id))
  const poolIds = new Set(preview.pools.map(pool => pool.id))
  const workspaceMemory = { ...state.display.workspaceMemory }
  for (const key of preview.remembered) {
    const route = workspaceMemory[key]!
    const params = new URLSearchParams(route.search)
    params.set(facet, to)
    workspaceMemory[key] = { ...route, search: `?${params.toString()}` }
  }
  return {
    tagPresets: state.tagPresets,
    mistakeTagPresets: state.mistakeTagPresets,
    [presets]: mergeTagPresets(replaceName(state[presets], from, to)),
    trades: preview.records.length ? state.trades.map(trade =>
      recordIds.has(trade.id) ? { ...trade, [record]: replaceName(trade[record], from, to) } : trade,
    ) : state.trades,
    savedTradeViews: preview.filters.length ? state.savedTradeViews.map(view =>
      viewIds.has(view.id) ? { ...view, updatedAt, search: { ...view.search, [facet]: to } } : view,
    ) : state.savedTradeViews,
    reviewPoolPresets: preview.pools.length ? state.reviewPoolPresets.map(pool =>
      poolIds.has(pool.id) ? { ...pool, updatedAt, filters: { ...pool.filters, [record]: replaceName(pool.filters[record], from, to) } } : pool,
    ) : state.reviewPoolPresets,
    display: preview.remembered.length ? { ...state.display, workspaceMemory } : state.display,
  }
}

/** 保留已有撤销能力，同时避免撤销旧编辑时把被改名的标签重新写回。 */
export function renameTagsInUndoHistory(actions: UndoAction[], preview: TagRenamePreview): UndoAction[] {
  const { from, to } = preview
  const { record } = tagFields[preview.kind]
  return actions.map(action => ({
    ...action,
    trades: action.trades.map(trade => ({
      ...trade,
      fields: trade.fields.map(field => {
        if (field.key !== record || !Array.isArray(field.before) || !Array.isArray(field.after)) return field
        return { ...field, before: replaceName(field.before, from, to), after: replaceName(field.after, from, to) }
      }),
    })),
  }))
}
