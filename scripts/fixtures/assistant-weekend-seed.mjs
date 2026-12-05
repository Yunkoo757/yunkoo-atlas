import { createDesktopVisualSnapshot } from './desktop-visual-seed.mjs'

export function createAssistantWeekendFixture() {
  const snapshot = createDesktopVisualSnapshot()
  const stageId = snapshot.currentLiveStageId
  const startHour = 0
  const weekStart = '2026-08-10'
  const weekEnd = '2026-08-16'
  const nextWeek = '2026-08-17'
  const scope = { stageId, startHour, weekStart, weekEnd }
  const template = { ...snapshot.trades.find(t => t.ref === 'TRD-131'), cashCurrency: 'USD' }
  const opening = Date.parse('2026-08-11T00:00:00.000Z')
  const headers = ['记录类型', '券商', '账户', '时间（UTC）', '品种', '订单编号', '方向', '状态', '成交数量', '成交均价',
    '止损价', '佣金', '佣金币种', '成交编号', '平仓方向', '平仓数量', '平仓价', '已实现盈亏', '币种', '平仓原因']
  const csvRow = row => headers.map(key => ({ 券商: 'OANDA', 账户: 'isolated-benchmark', ...row })[key] ?? '').join(',')
  const sourceRows = []
  const trades = []
  for (let i = 0; i < 100; i++) {
    const at = new Date(opening + i * 30 * 60_000).toISOString()
    const close = new Date(opening + (i * 30 + 10) * 60_000).toISOString()
    const openId = 'BENCH-O-' + i
    const orderId = 'BENCH-C-' + i
    const dealId = 'BENCH-D-' + i
    sourceRows.push(
      { 记录类型: '订单历史', '时间（UTC）': at, 品种: 'EURUSD', 订单编号: openId, 方向: '卖出', 状态: '已成交', 成交数量: 1, 成交均价: 1.105, 止损价: 1.11, 佣金: -1, 佣金币种: 'USD' },
      { 记录类型: '订单历史', '时间（UTC）': close, 品种: 'EURUSD', 订单编号: orderId, 方向: '买入', 状态: '已成交', 成交数量: 1, 成交均价: 1.104, 佣金: -1, 佣金币种: 'USD' },
      { 记录类型: '仓位历史', '时间（UTC）': close, 品种: 'EURUSD', 成交编号: dealId, 平仓方向: '卖出', 平仓数量: 1, 平仓价: 1.104, 已实现盈亏: 10, 币种: 'USD', 平仓原因: '止盈' },
    )
    trades.push({ ...template, openingRisk: undefined, id: 'benchmark-' + i, ref: 'TRD-' + (8000 + i), symbol: 'EURUSD', side: 'short',
      entry: 1.105, exit: 1.104, size: 1, pnl: 8, rMultiple: null, resultSource: 'pnl', status: 'win',
      openedAt: at, closedAt: close, closedTradingDayKey: close.slice(0, 10), note: i === 1 ? '' : '<p>等待确认后再执行。</p>',
      settlement: { source: 'oanda', symbol: 'EURUSD', currency: 'USD', net: 8, gross: 10, commission: 2, executions: [
        { kind: 'open', id: openId, at, quantity: 1, price: 1.105, commission: 1, ...(i < 3 ? {} : { attachedStopPrice: 1.11 }) },
        { kind: 'close', id: dealId, at: close, quantity: 1, price: 1.104, commission: 1, reason: '止盈' },
      ] },
    })
  }
  const csv = [headers.join(','), ...sourceRows.map(csvRow)].join('\n')
  const nextTrades = Array.from({ length: 10 }, (_, i) => ({
    ...trades[i], settlement: undefined, id: 'next-' + i, ref: 'TRD-' + (8200 + i), closedTradingDayKey: nextWeek,
    openedAt: nextWeek + 'T02:00:00.000Z', closedAt: nextWeek + 'T02:15:00.000Z',
    note: i === 1 ? '' : '<p>等待确认后再执行。</p>',
  }))
  return { snapshot, stageId, startHour, weekStart, weekEnd, nextWeek, scope, trades, nextTrades, csv }
}
