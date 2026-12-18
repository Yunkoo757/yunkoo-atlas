import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { stopPipsToTicks, ticksToStopPips } from '@/lib/stopDistance'
import { plannedStopDistance, tradePriceEvidence, tradingViewStopEvidence } from './priceEvidence'

export function testActualStopUsesBrokerExecutionAndStandardFxPips() {
  const trade = {
    symbol: 'EURUSD', entry: 1.08568, stopLoss: 1.08610, initialStopLoss: null,
    settlement: {
      source: 'oanda', symbol: 'EURUSD',
      executions: [
        { kind: 'open', price: 1.08568, quantity: 2.08 },
        { kind: 'close', price: 1.08603, quantity: 2.08, reason: '止损' },
      ],
    },
  } as Trade
  const evidence = tradePriceEvidence(trade)
  assert.equal(evidence.recordedStop, 1.08610)
  assert.equal(evidence.initialStop, null)
  assert.equal(evidence.brokerStopExit, 1.08603)
  assert.equal(evidence.actualStopDistance, 0.00035)
  assert.equal(evidence.actualStopPips, 3.5)

  const cfd = { ...trade, settlement: { ...trade.settlement!, symbol: 'BTCUSD' } }
  assert.equal(tradePriceEvidence(cfd).actualStopPips, null)
  const unverified = { ...trade, settlement: undefined }
  assert.equal(tradePriceEvidence(unverified).actualStopDistance, null)
}

export function testTradingViewTickCountUsesKnownQuoteAndLeavesStoredPipsIntact() {
  const trade = { symbol: 'EURUSD', side: 'short', entry: 1.08633, stopLoss: 1.08653, stopLossPips: 2 } as Trade
  assert.equal(stopPipsToTicks('FOREXCOM:EURUSD', 2), 20)
  assert.equal(ticksToStopPips('EURUSD', 20), 2)
  assert.equal(ticksToStopPips('OANDA:EUR_USD', 22), 2.2)
  assert.equal(stopPipsToTicks('UNKNOWN:EURUSD', 2), null)
  assert.equal(stopPipsToTicks('BTCUSD', 2), null)
  assert.deepEqual(tradingViewStopEvidence(trade.symbol, tradePriceEvidence(trade), trade.side), {
    tickSize: 0.00001, registered: 20, planned: 20, actual: null,
  })
  assert.equal(trade.stopLossPips, 2)
}

export function testConflictingPricesNeverBecomePlannedPoints() {
  const journal = { symbol: 'EURUSD', side: 'short', entry: 1.08561,
    initialStopLoss: 1.08606, stopLoss: 1.08540, stopLossPips: 4.5 } as Trade
  const settlement = { source: 'oanda', symbol: 'EURUSD', executions: [
    { kind: 'open', price: 1.08561, quantity: 1, attachedStopPrice: 1.08606 },
    { kind: 'close', price: 1.08608, quantity: 1, reason: '止损' },
  ] } as Trade['settlement']
  const moved = tradePriceEvidence({ ...journal, settlement })
  assert.equal(moved.stopNeedsReview, undefined)
  assert.equal(moved.plannedStopPips, 4.5)
  assert.equal(moved.recordedStop, 1.08540)
  for (const trade of [
    { ...journal, initialStopLoss: 44, stopLoss: 44, stopLossPips: null },
    { ...journal, initialStopLoss: 1.08616, settlement },
    { ...journal, stopLoss: 17, settlement },
    { ...journal, stopLossPips: 45 },
  ]) {
    const prices = tradePriceEvidence(trade)
    assert.equal(prices.stopNeedsReview, true)
    assert.equal(prices.plannedStopPips, null)
    assert.equal(plannedStopDistance(prices, trade.side), null)
    assert.equal(prices.initialStop, null)
    assert.equal(prices.recordedStop, null)
    if (trade.settlement) assert.equal(prices.actualStopPips, 4.7)
  }
}
