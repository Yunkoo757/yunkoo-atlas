import assert from 'node:assert/strict'
import { commitTagLibraryChange, TagLibraryPreviewChangedError } from '@/lib/commitTagLibraryChange'
import { applyTagRename, listHistoricalTags, previewTagRename, renameTagsInUndoHistory } from '@/lib/tagLibrary'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import { getStorage } from '@/storage/provider'
import { snapshotToRuntimeState } from '@/storage/snapshotToRuntimeState'
import type { PersistedSnapshot } from '@/storage/types'
import { useStore } from '@/store/useStore'

const old = '突破未确认'
const target = '确认不足'
const former = '历史标签'
const renamedAt = '2026-12-05T04:00:00.000Z'

function seed() {
  const state = snapshotToRuntimeState(createFullPersistedSnapshotFixture())
  const trade = state.trades.find(trade => trade.tradeKind === 'live')!
  const reviewCase = state.trades.find(trade => trade.tradeKind === 'case')!
  return {
    ...state,
    tagPresets: [old, target],
    mistakeTagPresets: [old],
    trades: [
      { ...trade, tags: ['左侧', old, target, former], mistakeTags: [old] },
      { ...reviewCase, tags: [old, former, former], mistakeTags: [old, former] },
      { ...trade, id: 'trash', ref: 'TRD-TRASH', tags: [old, '仅回收站'], deletedAt: '2026-07-25T08:00:00.000Z' },
    ],
    savedTradeViews: state.savedTradeViews.map(view => ({
      ...view, search: { tag: old, mistakeTag: old, symbol: 'BTCUSDT' },
    })),
    reviewPoolPresets: state.reviewPoolPresets.map(pool => ({
      ...pool, filters: { ...pool.filters, tags: [old, target], mistakeTags: [old] },
    })),
    display: {
      ...state.display,
      workspaceMemory: { trade: { pathname: '/list', search: '?' + new URLSearchParams({ kind: 'live', tag: old }) } },
    },
  }
}

export function testDetailAddsToTheSharedCategoryOnly() {
  const previous = useStore.getState()
  const fixture = seed()
  useStore.setState(fixture)
  try {
    const [trade, reviewCase] = fixture.trades
    const { addTag } = useStore.getState()
    addTag(trade!.id, '  看过后加仓 ')
    addTag(reviewCase!.id, '看过后加仓')
    addTag(reviewCase!.id, '错过验证', 'mistake')
    addTag('trash', '回收站不添加')
    addTag(trade!.id, '看过后加仓')
    const current = useStore.getState()
    assert.equal(current.tagPresets.filter(tag => tag === '看过后加仓').length, 1)
    assert(current.trades[0]!.tags.includes('看过后加仓') && current.trades[1]!.tags.includes('看过后加仓'))
    assert(current.mistakeTagPresets.includes('错过验证') && current.trades[1]!.mistakeTags.includes('错过验证'))
    assert(!current.tagPresets.includes('错过验证') && !current.tagPresets.includes('回收站不添加'))
  } finally {
    useStore.setState(previous, true)
  }
}

export function testRenameRetainsEveryReferenceAndSeparatesCategories() {
  const state = seed()
  const plan = previewTagRename(state, 'normal', old, '  ' + target)
  assert.equal(plan.merge, true)
  assert.equal(plan.records.length, 3)
  assert(plan.records.some(record => record.trashed))
  assert(plan.filters.length && plan.pools.length)
  assert.deepEqual(plan.remembered, ['trade'])

  const next = applyTagRename(state, plan, renamedAt)
  assert.deepEqual(next.tagPresets, [target])
  assert.deepEqual(next.mistakeTagPresets, [old])
  assert.deepEqual(next.trades[0]?.tags, ['左侧', target, former])
  assert.deepEqual(next.trades[2]?.tags, [target, '仅回收站'])
  assert.equal(next.trades[0]?.note, state.trades[0]?.note)
  assert.deepEqual(next.savedTradeViews[0]?.search, { tag: target, mistakeTag: old, symbol: 'BTCUSDT' })
  assert.equal(next.savedTradeViews[0]?.updatedAt, renamedAt)
  assert.deepEqual(next.reviewPoolPresets[0]?.filters.tags, [target])
  assert.deepEqual(next.reviewPoolPresets[0]?.filters.mistakeTags, [old])
  assert.equal(new URLSearchParams(next.display.workspaceMemory?.trade?.search).get('tag'), target)
  const mistake = previewTagRename(next, 'mistake', old, '检查不完整')
  assert.equal(mistake.merge, false)
  const renamedMistake = applyTagRename(next, mistake, renamedAt)
  assert.equal(renamedMistake.tagPresets, next.tagPresets)
  assert.equal(renamedMistake.savedTradeViews[0]?.search.mistakeTag, '检查不完整')
  const [action] = renameTagsInUndoHistory([{
    actionId: 'test', label: '修改', createdAt: '', trades: [{
      id: 'trash', fields: [{ key: 'tags', before: [old], after: [old, former] }],
    }],
  }], plan)
  assert.deepEqual(action?.trades[0]?.fields[0]?.before, [target])
}

export function testHistoricalPreviewCountsActiveRecordsOnce() {
  const state = seed()
  assert.deepEqual(listHistoricalTags(state, 'normal'), [
    { name: '历史标签', recordCount: 2 }, { name: '左侧', recordCount: 1 },
  ])
  assert(listHistoricalTags(state, 'mistake').some(tag => tag.name === former && tag.recordCount === 1))
}

export async function testTagCommitRequiresCurrentPreviewAndDurableWrite() {
  const state = seed()
  const previous = useStore.getState()
  const storage = getStorage()
  const saveSnapshot = storage.saveSnapshot
  const drafts: PersistedSnapshot[] = []
  useStore.setState({ ...state, librarySession: 12 })
  try {
    const preview = previewTagRename(useStore.getState(), 'normal', old, target)
    storage.saveSnapshot = async () => { throw new Error('isolated write failure') }
    await assert.rejects(commitTagLibraryChange({ type: 'rename', preview }, 12), /isolated write failure/)
    assert.equal(useStore.getState().trades, state.trades)

    storage.saveSnapshot = async snapshot => { drafts.push(snapshot) }
    await assert.rejects(commitTagLibraryChange({ type: 'rename', preview }, 13), TagLibraryPreviewChangedError)
    useStore.setState({ trades: state.trades.slice(0, 2) })
    await assert.rejects(commitTagLibraryChange({ type: 'rename', preview }, 12), TagLibraryPreviewChangedError)
    assert.equal(drafts.length, 0)
    useStore.setState({ trades: state.trades })

    let concurrentWrite = true
    storage.saveSnapshot = async snapshot => {
      drafts.push(snapshot)
      if (concurrentWrite) {
        concurrentWrite = false
        useStore.setState({ subscribedIds: [state.trades[0]!.id] })
      }
    }
    await assert.rejects(commitTagLibraryChange({ type: 'rename', preview }, 12), TagLibraryPreviewChangedError)
    assert(drafts.at(-1)?.tagPresets?.includes(old))
    assert.deepEqual(drafts.at(-1)?.subscribedIds, [state.trades[0]!.id])
    await commitTagLibraryChange({ type: 'rename', preview }, 12)
    assert.deepEqual(useStore.getState().tagPresets, [target])
    assert.equal(drafts.at(-1)?.weeklyReviews, useStore.getState().weeklyReviews)

    const selected = listHistoricalTags(useStore.getState(), 'mistake').filter(item => item.name === former)
    const records = useStore.getState().trades
    await commitTagLibraryChange({ type: 'adopt', kind: 'mistake', selected }, 12)
    assert(useStore.getState().mistakeTagPresets.includes(former))
    assert.equal(useStore.getState().trades, records)
  } finally {
    storage.saveSnapshot = saveSnapshot
    useStore.setState(previous, true)
  }
}
