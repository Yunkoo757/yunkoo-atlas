import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { tradePriceEvidence } from './priceEvidence'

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
