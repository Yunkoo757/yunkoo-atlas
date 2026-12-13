import { readFileSync } from 'node:fs'
import { createDesktopVisualSnapshot } from '../scripts/fixtures/desktop-visual-seed.mjs'

import { results, sampleRow, reviewWeek, detail, symbols, setups, mistakes, notes, caseIds } from './demo-data.mjs'
export { reviewWeek, noteTitle, journalChartId } from './demo-data.mjs'

export function createShowcaseSnapshot() {
  const s = createDesktopVisualSnapshot()
  const avatar = readFileSync(new URL('../atlas-docs-site/assets/yunkoo.jpg', import.meta.url))
  s.profile = { ...s.profile, displayName: 'Yunkoo', customAvatarDataUrl: 'data:image/jpeg;base64,' + avatar.toString('base64') }
  s.riskPolicyVersions = [{
    id: 'showcase-policy', liveStageId: s.currentLiveStageId, sourceWeekStart: '2026-11-16',
    effectiveTradingDay: '2026-11-16', confirmedAt: '2026-11-15T14:00:00Z',
    capitalBase: 20000, riskPercent: 0.5, riskAmount: 100, dailyLossLimitR: 3, weeklyLossLimitR: 6,
    monthlyLossLimitRDefault: 12, disciplineText: '收线后核对计划。',
  }]
  s.monthlyRiskLimits = ['2026-11', '2026-12'].map(monthKey => ({
    id: 'monthly-risk-limit:' + monthKey, monthKey, liveStageId: s.currentLiveStageId, limitR: 12,
    sourcePolicyVersionId: 'showcase-policy', lockedAt: (monthKey === '2026-11' ? '2026-11-16' : '2026-12-01') + 'T00:00:00Z',
  }))
  s.tagPresets = setups.map(([tag]) => tag)
  s.mistakeTagPresets = mistakes
  s.symbolCatalog = symbols.map(([symbol]) => symbol)
  s.pinnedStrategyIds = []
  const trades = results.map((r, index) => {
    const { day, symbol, price, size, precision, side, status, session, tag, idea, mistakeTags,
      timeframe, strategyIndex } = sampleRow(index)
    const start = ['16:00', '12:30', '08:45'][index % 3]
    const end = ['20:00', '14:45', '10:30'][index % 3]
    const change = (side === 'long' ? 1 : -1) * 100 / size
    const entry = +(price + change * (index % 8) / 4).toFixed(precision)
    const level = multiple => +(entry + change * multiple).toFixed(precision)
    const strategyId = s.strategies[strategyIndex].id
    return {
      id: 'showcase-live-' + index, ref: 'TRD-' + (101 - index), symbol, side, status, strategyId, session,
      timeframe, tags: [tag], mistakeTags,
      conviction: index % 3 ? 'medium' : 'high', psychology: r < 0 ? '急躁' : '平静',
      narrative: side === 'long' ? '偏多' : '偏空', tradeKind: 'live', liveStageId: s.currentLiveStageId,
      reviewStatus: index % 5 === 4 ? 'unreviewed' : 'reviewed', reviewCategory: 'normal',
      entry, size, exit: r === null ? null : level(r), stopLoss: level(-1), initialStopLoss: level(-1),
      pnl: r === null ? null : Math.round(r * 100), rMultiple: r, cashCurrency: 'USD',
      ...(r === null ? { missReason: 'no_alert' } : { resultSource: 'imported', closedTradingDayKey: day }),
      openedAt: day + 'T' + start + ':00+08:00', closedAt: r === null ? null : day + 'T' + end + ':00+08:00',
      note: index === 0 ? detail : '<p>' + idea + '</p><p>' + (r === null ? '提醒遗漏，回看时补上关键价格。' :
        r < 0 ? '这笔交易的复盘重点是' + mistakeTags[0] + '。' : '按原定条件离场，保留当时的判断依据。') + '</p>',
    }
  })
  const cases = caseIds.map((i, index) => {
    const source = trades[i]
    const caseType = { win: 'exemplar', missed: 'missed', loss: 'mistake', breakeven: 'ambiguous' }[source.status]
    const masteryState = ['recheck', 'new', 'mastered', 'new', 'new'][index % 5]
    const reviewCategory = masteryState !== 'new' ? masteryState : ['ambiguous', 'mistake'].includes(caseType) ? caseType : 'normal'
    return {
      ...source, id: 'showcase-case-' + index, ref: 'CAS-' + (81 - index), tradeKind: 'case', caseType, masteryState,
      note: index === 0 ? '<p>遮住图表右半边，先找出第一次回踩。对比第二次回踩时，哪条信息改变了我的判断？</p>'
        : '<p>对照原记录，复查「' + (source.mistakeTags[0] ?? source.tags[0]) + '」在这笔交易中的影响。</p>',
      sourceTradeId: source.id, sourceNoteHtml: source.note, recordedAt: source.closedAt ?? source.openedAt,
      reviewCategory, reviewStatus: masteryState === 'mastered' ? 'reviewed' : 'unreviewed', isFocusCase: index % 5 === 0,
    }
  })
  s.trades = [...trades, ...cases]
  s.starredIds = [trades[0].id, trades[7].id]
  s.subscribedIds = [cases[0].id]
  s.quickNotes = notes.map(([title, contentHtml], index) => {
    const time = new Date(Date.UTC(2026, 11, 12 - index, 8, 30)).toISOString()
    return { id: 'showcase-note-' + index, title, titleMode: 'manual', contentHtml, pinned: index === 0, createdAt: time, updatedAt: time }
  })
  s.weeklyReviews = [{
    ...s.weeklyReviews[0], id: 'weekly-review:' + reviewWeek, weekStart: reviewWeek, weekEnd: '2026-12-13',
    createdAt: '2026-12-07T08:00:00Z', updatedAt: '2026-12-12T09:00:00Z',
    executionScore: 4, riskScore: 4, emotionScore: 3, previousCommitmentResult: null,
    contentHtml: '<h2>这周最值得留下的两笔交易</h2><p>周三比特币刚越过前高，我就提前入场。周五 BTC 第二次回踩时，我等到 15 分钟收线才按计划执行。</p>' +
      '<p>下周继续记录第一次触碰关键位的时间，再对照实际入场时间，检查自己有没有提前行动。</p>',
    commitmentText: '每次入场前，记下确认信号和收线时间。', commitmentCriteria: '周五逐笔核对入场时间，标记提前进场的记录。',
    highlightTradeIds: [trades[0].id], mistakeTradeIds: [trades[6].id], followUpTradeIds: [trades[8].id],
  }]
  return s
}

// 在独立演示资料库导入一幅由虚构 OHLC 序列绘制的笔记附件。图形由客户端按普通附件渲染。
export function createShowcaseAssets(id) {
  const canvas = document.createElement('canvas')
  canvas.width = 2400
  canvas.height = 930
  const ctx = canvas.getContext('2d')
  ctx.scale(3, 3)
  ctx.fillStyle = '#14171c'
  ctx.fillRect(0, 0, 800, 310)
  const y = price => 265 - (price - 95100) / 10
  const x = index => 22 + index * 9.35
  const line = (x1, y1, x2, y2, color) => {
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.strokeStyle = color
    ctx.stroke()
  }
  ctx.font = '500 12px system-ui'
  ctx.fillStyle = '#c5cbd7'
  ctx.fillText('BTCUSDT   ·   15M', 18, 24)
  ctx.fillStyle = '#9fa7b4'
  ctx.fillText('示例数据', 732, 24)
  ctx.font = '11px system-ui'
  for (const price of [95200, 95700, 96200, 96700, 97200]) {
    line(16, y(price), 724, y(price), '#272d35')
    ctx.fillText(price.toLocaleString('en-US'), 736, y(price) + 4)
  }
  for (let i = 0; i < 7; i++) {
    const left = x(i * 12)
    line(left, 37, left, 275, '#20262e')
    ctx.fillText((i * 3 + 2).toString().padStart(2, '0') + ':00', left - 7, 293)
  }
  ctx.fillStyle = 'rgba(138,160,204,.13)'
  ctx.fillRect(x(12), y(96240), x(70) - x(12), y(96080) - y(96240))
  ctx.setLineDash([4, 4])
  line(x(12), y(96200), 724, y(96200), '#7a8eb4')
  ctx.setLineDash([])
  const closes = [
    95410, 95320, 95520, 95570, 95520, 95680, 95720, 95830, 95680, 95750, 95930, 96000,
    96080, 96190, 96160, 95930, 95710, 95850, 95720, 95650, 95760, 95890, 96020, 95980,
    95910, 96070, 96310, 96440, 96350, 96390, 96520, 96330, 96220, 96090, 96150, 96040,
    96210, 96320, 96300, 96480, 96370, 96430, 96560, 96590, 96430, 96490, 96300, 96370,
    96230, 96150, 96210, 96180, 96270, 96200, 96180, 96240, 96470, 96530, 96420, 96550,
    96730, 96890, 96820, 96740, 96610, 96690, 96840, 96810, 96970, 97090, 96910, 97040,
    97090, 97040, 97110, 97200,
  ]
  closes.forEach((close, i) => {
    const open = closes[i - 1] ?? 95300
    const high = Math.max(open, close) + 25 + (i * 31 % 89)
    const low = Math.min(open, close) - 28 - (i * 47 % 97)
    const color = close >= open ? '#66c1a0' : '#e08179'
    line(x(i), y(low), x(i), y(high), color)
    ctx.fillStyle = color
    ctx.fillRect(x(i) - 3, Math.min(y(open), y(close)), 6, Math.abs(close - open) / 10)
  })
  ctx.fillStyle = '#c2cbdd'
  ctx.font = '12px system-ui'
  ctx.textAlign = 'center'
  ctx.fillText('第一次回踩', x(35), 209)
  ctx.fillText('等收线确认', x(55), 198)
  line(x(35), 179, x(35), 191, '#8997b4')
  line(x(55), 168, x(55), 180, '#8997b4')
  return [{ id, data: canvas.toDataURL('image/png').split(',')[1], mime: 'image/png' }]
}
