import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import { diagnoseLossReentry, makeReentryDraftEvidence } from './reentryDiagnosis'

const base = createFullPersistedSnapshotFixture().trades.find(trade => trade.tradeKind === 'live')!
const instant = (day: number, hour: number, minute: number, second = 0) => new Date(2026, 11, day, hour, minute, second).toISOString()
const scope = { stageId: 'stage', weekStart: '2026-11-30', currentTradingDayKey: '2026-12-05', startHour: 6 }
function trade(id: string, openedAt: string, closedAt: string, pnl: number, extra: Partial<Trade> = {}): Trade {
  return {
    ...base, tradeKind: 'live', liveStageId: 'stage', symbol: 'EURUSD', side: 'short',
    id, ref: id, openedAt, closedAt, closedTradingDayKey: undefined, pnl, cashCurrency: 'USD',
    rMultiple: pnl / 50, status: pnl > 0 ? 'win' : 'loss', resultSource: 'imported', settlement: undefined, ...extra,
  } as Trade
}

export function testReentryUsesChronologicalCloseAndTheStopLineSurvivesAWin() {
  const trades = [
    trade('first', instant(2,20,33), instant(2,20,35), -67.50),
    trade('other-market-winner', instant(2,20,40), instant(2,22,10), 227.88, { symbol: 'BTCUSDT' }),
    trade('second', instant(2,22,56), instant(2,23,0,19), -114.40),
    trade('after-first', instant(2,23,1,57), instant(2,23,7,45), -83.20),
    trade('after-win', instant(2,23,11,27), instant(2,23,22,45), 15.20),
    trade('next-win', instant(2,23,57), instant(3,0,13), 154.28),
    trade('next-day', instant(3,6,1), instant(3,6,4), 8),
    trade('other-stage', instant(2,23,5), instant(2,23,9), 10, { tradeKind: 'live', liveStageId: 'other' }),
  ]
  const diagnosis = diagnoseLossReentry(trades.reverse(), scope)
  assert.equal(diagnosis.closed, 7)
  assert.equal(diagnosis.fast, 2)
  assert.equal(diagnosis.afterStop, 3)
  assert.deepEqual(diagnosis.episodes[0]?.trigger?.tradeIds, ['first', 'second'])
  assert.deepEqual(diagnosis.episodes[0]?.fast.map(item => item.seconds), [98, 222])
  assert.deepEqual(diagnosis.episodes[0]?.afterStop, ['after-first', 'after-win', 'next-win'])
  const payload = makeReentryDraftEvidence(scope, diagnosis)
  assert.deepEqual(payload.episodes[0]?.fastIntervalsSeconds, [98, 222])
  assert(!JSON.stringify(payload).includes('after-first'), '云模型载荷不包含交易编号')
}

export function testOverlappingPositionsAndUnknownTimingCannotCreateFalseHits() {
  const first = trade('first', instant(1,22,40), instant(1,23,1), -20)
  const overlap = trade('overlap', instant(1,22,55), instant(1,23,3), -35)
  const atSameSecond = trade('same-second', instant(1,23,3), instant(1,23,6), 20)
  const incomplete = trade('missing-clock', '2026-12-01', instant(1,23,7), -20)
  const after = trade('after', instant(1,23,8), instant(1,23,10), 20)
  assert.deepEqual(diagnoseLossReentry([first, overlap, atSameSecond], scope).episodes, [])
  const report = diagnoseLossReentry([first, overlap, incomplete, after], scope)
  assert.equal(report.incomplete, 1)
  assert.equal(report.fast, 0)
  assert.equal(report.afterStop, 0)
}

export function testOnePositionUsesLastExitTimeForReentry() {
  const open = instant(2,21,50)
  const close = instant(2,22,8)
  const source = trade('partial', open, instant(2,22,1), -10, {
    settlement: { source:'oanda', symbol:'EURUSD', currency:'USD', net:-10, gross:null, commission:null,
      executions:[
        { id:'o',kind:'open',at:open,quantity:2,price:1,commission:1 },
        { id:'c1',kind:'close',at:instant(2,22,1),quantity:1,price:1,commission:1 },
        { id:'c2',kind:'close',at:close,quantity:1,price:1,commission:1 },
      ],
    },
  })
  const next = trade('next', instant(2,22,9,30), instant(2,22,11), 21)
  const report = diagnoseLossReentry([source, next],scope)
  assert.equal(report.fast,1)
  assert.equal(report.afterStop,0)
  assert.equal(report.episodes[0]?.fast[0]?.seconds,90)
}
