import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import { auditWeeklyReadiness } from './weeklyReadiness'
import { weeklyReviewRequest } from './weeklyReviewQuestion'

const scope = { stageId: 'stage', weekStart: '2026-11-30', currentTradingDayKey: '2026-12-05', startHour: 6 }
const base = createFullPersistedSnapshotFixture().trades.find(trade => trade.tradeKind === 'live')!
const openedAt = new Date(2026, 11, 2, 10).toISOString()
const closedAt = new Date(2026, 11, 2, 10, 15).toISOString()
const trade = (id: string, values: Partial<Trade> = {}) => ({
  ...base, id, ref: id, symbol: 'XAUUSD', tradeKind: 'live', liveStageId: 'stage', status: 'loss', side: 'long', entry: 100, pnl: -10, rMultiple: -1,
  resultSource: 'imported', session: 'London', stopLoss: 99, initialStopLoss: 99, settlement: undefined,
  note: '<p>等到确认后才入场。</p>', openedAt, closedAt, closedTradingDayKey: undefined, ...values,
} as Trade)

export function testWeeklyAuditSeparatesNotesScreenshotsAndExecutionData() {
  const screenshot = trade('TRD-1', {
    note: '<img src="journal-asset://file" alt="入场理由"><p>HTF 背景：</p><p>&#160;</p>',
    stopLoss: null, initialStopLoss: null, session: '',
  })
  const missed = trade('TRD-2', { status: 'missed', note: '<p><br></p>', openedAt: '2026-12-02',
    closedAt: '2026-12-02', session: 'Out of Session', stopLoss: null, initialStopLoss: null })
  const imported = trade('TRD-3', { openedAt: '2026-12-02', closedAt: '2026-12-02',
    settlement: { source: 'oanda', symbol: 'EURUSD', currency: 'USD', net: -10, gross: -10, commission: 0,
      executions: [{ id: 'in', kind: 'open', at: openedAt, quantity: 1, price: 100, commission: 0 },
        { id: 'out', kind: 'close', at: closedAt, quantity: 1, price: 99, commission: 0, reason: '止损' }] } })
  const uncertainWeek = trade('TRD-4', { closedAt: null, openedAt: '2026-12-02' })
  const otherStage = trade('TRD-5', { tradeKind: 'live', liveStageId: 'another', note: '' })
  const report = auditWeeklyReadiness([screenshot, missed, imported, uncertainWeek, otherStage],
    [screenshot, imported], [missed], scope, new Set([screenshot.id]))
  assert.equal(report.checked, 4)
  assert.equal(report.affected, 4)
  assert.equal(report.provisional, 1)
  assert.deepEqual(report.rows[0].gaps, ['screenshotOnly', 'missingSession', 'missingStop'])
  assert.deepEqual(report.rows.find(row => row.trade.id === missed.id)?.gaps, ['emptyNote'])
  assert.deepEqual(report.rows.find(row => row.trade.id === uncertainWeek.id)?.gaps, ['missingOpenTime', 'missingCloseTime'])
  assert.deepEqual(report.rows.find(row => row.trade.id === imported.id)?.gaps, ['missingStopPips'])
}

export function testWeeklyRequestsIncludeTheRightReadinessChecks() {
  assert.deepEqual(weeklyReviewRequest('帮我看看这周交易情况怎样'), { kind: 'diagnosis' })
  assert.deepEqual(weeklyReviewRequest('检查下哪些信息没补全'), { kind: 'readiness', filter: 'all' })
  assert.deepEqual(weeklyReviewRequest('哪些只贴了截图，没有文字？'), { kind: 'readiness', filter: 'screenshots' })
  assert.deepEqual(weeklyReviewRequest('这周哪些忘了写复盘'), { kind: 'readiness', filter: 'note' })
  assert.deepEqual(weeklyReviewRequest('本周有哪些开仓时间没录'), { kind: 'readiness', filter: 'time' })
  assert.deepEqual(weeklyReviewRequest('交易时段和止损哪些漏了'), { kind: 'readiness', filter: 'all' })
  assert.equal(weeklyReviewRequest('本周的11笔交易哪个没有登记止损'), undefined)
}

export function testWeekCheckDistinguishesMissingStopFromUnusablePlannedPrice() {
  const missing = trade('TRD-1', { stopLoss: null, initialStopLoss: null })
  const invalid = trade('TRD-2', { side: 'short', initialStopLoss: 17 })
  const rows = [missing, invalid]
  const report = auditWeeklyReadiness(rows, rows, [], scope, new Set())
  assert.equal(report.counts.missingStop, 1)
  assert.equal(report.counts.invalidPlannedStop, 1)
  assert.deepEqual(report.rows.map(row => row.gaps), [['missingStop'], ['invalidPlannedStop']])
}
