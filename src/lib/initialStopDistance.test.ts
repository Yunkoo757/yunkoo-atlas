import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { initialStopDistance, storedStopDistance } from './initialStopDistance'
import { tradingViewTickSize } from './stopDistance'

export function testJournalDistancesMatchReferenceCharts() {
  const cases = [
    { symbol: 'FOREXCOM:EURUSD', entry: 1.08789, initialStopLoss: 1.08754, field: 'stopLossPips', stored: 3.5, ticks: 35 },
    { symbol: 'FOREXCOM:XAUUSD', entry: 3728.72, initialStopLoss: 3734.08, field: 'stopLossPips', stored: 536, ticks: 536 },
    { symbol: 'BTCUSDT', entry: 47503.83, initialStopLoss: 47316.52, field: 'stopLossPoints', stored: 187.31, ticks: 1873 },
  ] as const
  for (const row of cases) {
    const prices = { symbol: row.symbol, entry: row.entry, initialStopLoss: row.initialStopLoss,
      side: row.entry > row.initialStopLoss ? 'long' : 'short', stopLoss: row.entry } as Trade
    for (const trade of [prices, { ...prices, [row.field]: row.stored }]) {
      assert.deepEqual(initialStopDistance(trade), { field: row.field, value: row.ticks })
      const edit = { ...trade, [row.field]: storedStopDistance(row.symbol, row.ticks + 1) }
      assert.equal(initialStopDistance(edit).value, row.ticks + 1)
    }
  }
  const unknown = { symbol: 'BINANCE:BTCUSDT', stopLossPips: 123 } as Trade
  assert.equal(tradingViewTickSize(unknown.symbol), null)
  assert.equal(initialStopDistance(unknown).value, null)
  assert.equal(initialStopDistance({ ...unknown, initialStopTicks: 99 }).value, 99)
  assert.equal(tradingViewTickSize('BINANCE:BTCUSDT.P'), 0.1)
}
