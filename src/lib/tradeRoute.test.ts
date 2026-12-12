import assert from 'node:assert/strict'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import { findTradeByRouteParam, tradeDetailPath } from './tradeRoute'

export function testDuplicateReferencesRequireStableId() {
  const base = createFullPersistedSnapshotFixture().trades[0]!
  const first = { ...base, id: 'a #1', ref: 'TRD-9' }
  const second = { ...first, id: 'b' }
  assert.equal(findTradeByRouteParam([first, second], 'trd-9'), undefined)
  assert.equal(findTradeByRouteParam([first], 'trd-9'), first)
  assert.equal(findTradeByRouteParam([first, second], 'b'), second)
  assert.equal(tradeDetailPath(first), '/trade/a%20%231')
}
