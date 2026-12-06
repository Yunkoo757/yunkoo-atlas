import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { summarizeWeeklyAverage, questionSymbols, weeklyAverageAnswer, weeklyAverageMetric } from './weeklyAverage'
import type { AssistantContext } from './conversationEvidence'

function trade(ref: string, entry: number, exit: number, reason: string, symbol = 'BTCUSDT', broker = 'BTCUSD'): Trade {
  return {
    ref, side: 'short', entry, symbol, settlement: {
      symbol: broker, commission: 1.5,
      executions: [{ kind: 'open', price: entry, quantity: 1 },
        { kind: 'close', price: exit, quantity: 1, reason }],
    },
  } as Trade
}

export function testWeekAndTickerShorthandResolveSeparatelyFromTheAverageMetric() {
  const question = '本周btc的平均止损点数多少啊'
  assert.equal(weeklyAverageMetric(question), 'stop')
  assert.deepEqual(questionSymbols(question, ['EURUSD', 'BTCUSDT']), ['BTCUSDT'])
  assert.deepEqual(questionSymbols('本周比特币平均止损点数', ['BTCUSD', 'BTCUSDT']), ['BTCUSD', 'BTCUSDT'])
  assert.deepEqual(questionSymbols('看 BTC/USDT 的平均佣金', ['BTCUSD', 'BTCUSDT']), ['BTCUSDT'])
  assert.equal(weeklyAverageMetric('本周净盈亏和平均 R 是多少？'), undefined)
  assert.equal(weeklyAverageMetric('平均止损点数多少合适？'), undefined)
  assert.deepEqual(questionSymbols('本周纳指和美日的平均佣金', ['NAS100', 'USDJPY', 'EURUSD']), ['NAS100', 'USDJPY'])
}

export function testAverageUsesEqualWeightOfOnlyVerifiedStopFillsAndShowsCoverage() {
  const actual = summarizeWeeklyAverage([
    trade('TRD-361', 60660.03, 60956.89, 'Stop Loss'),
    trade('TRD-370', 60842.39, 61053.08, '止损'),
    trade('TRD-360', 60354.06, 59722.50, '市价平仓'),
    trade('TRD-362', 60033.33, 59488.09, '止盈'),
    trade('TRD-367', 51475.90, 50094.70, '止盈'),
    trade('TRD-369', 1.08577, 1.08582, '止损', 'EURUSD', 'EURUSD'),
  ], 'stop', ['BTCUSDT'], new Set())
  const context = {
    weeklyAverage: actual, records: [{ displayRef: 'TRD-361', ref: 'E1' }, { displayRef: 'TRD-370', ref: 'E2' }],
  } as AssistantContext
  const block = weeklyAverageAnswer(context)?.blocks[0]
  assert.equal(block?.title, 'BTCUSDT 平均实际止损距离')
  assert.match(block?.text ?? '', /^\*\*253\.78 USD 报价点\*\*，计入 2 \/ 5/)
  assert.deepEqual(block?.evidence, ['E1', 'E2'])
}

export function testDifferentQuoteInstrumentsAndPlannedRiskAreNeverMixed() {
  const btc = trade('TRD-1', 60842.39, 61053.08, '止损')
  const eur = trade('TRD-2', 1.08568, 1.08603, '止损', 'EURUSD', 'EURUSD')
  const actual = summarizeWeeklyAverage([btc, eur], 'stop', [], new Set())
  assert.deepEqual(actual.groups.map(group => group.unit), ['USD 报价点', 'ticks'])
  const weekly = { weeklyAverage: actual, records: [] } as unknown as AssistantContext
  assert.match(weeklyAverageAnswer(weekly)?.blocks[1]?.text ?? '', /35 ticks/)
  assert.match(weeklyAverageAnswer(weekly, '平均实际止损多少 pips')?.blocks[1]?.text ?? '', /3\.5 pips/)
  const bad = { ...btc, initialStopLoss: 805 } as Trade
  const good = { ...eur, initialStopLoss: 1.0861 } as Trade
  const planned = summarizeWeeklyAverage([bad, good], 'plannedStop', [], new Set())
  assert.deepEqual(planned.groups.map(group => group.samples.length), [0, 1])
}

export function testRegisteredSizesAndBrokerFillsUseIndependentValuesAndComparableGroups() {
  const row = trade('TRD-1', 60_000, 60_010, 'Stop Loss')
  const first = { ...row, size: 0.25, settlement: { ...row.settlement!, source: 'oanda', executions: [
    { id: 'first', kind: 'open', quantity: 0.1 }, { id: 'second', kind: 'open', quantity: 0.2 },
    { id: 'part', kind: 'close', quantity: 0.08 }, { id: 'final', kind: 'close', quantity: 0.22 },
  ] } } as Trade
  const unknown = { ...first, ref: 'TRD-2', size: 0, settlement: undefined }
  const otherVenue = { ...first, ref: 'TRD-3', size: 20_000, settlement: { ...first.settlement!, source: 'ctrader' as const } }
  const registered = summarizeWeeklyAverage([first, unknown, otherVenue], 'recordedSize', [], new Set())
  const filled = summarizeWeeklyAverage([first, unknown, otherVenue], 'openedSize', [], new Set())
  assert.deepEqual(registered.groups.map(group => group.samples.map(sample => sample.value)), [[0.25], [], [20_000]])
  assert.deepEqual(registered.groups.map(group => group.sourceLabel), ['OANDA BTCUSD', '未关联券商账单', 'cTrader BTCUSD'])
  assert.equal(filled.groups[0].samples[0].value.toFixed(2), '0.30')
  const context = { weeklyAverage: filled, records: [] } as unknown as AssistantContext
  assert.match(weeklyAverageAnswer(context)?.blocks[0]?.text ?? '', /OANDA BTCUSD · \*\*0\.3\*\*/)
}
