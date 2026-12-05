const columns = ['记录类型', '券商', '账户', '时区', '时间', '时间（UTC）', '品种', '订单编号', '方向', '订单类型',
  '状态', '委托数量', '成交数量', '成交均价', '限价', '触发价', '止盈价', '止损价', '佣金', '佣金币种', '手续费',
  '手续费币种', '成交编号', '仓位编号', '平仓方向', '平仓数量', '平仓价', '已实现盈亏', '币种', '平仓原因', '融资']

export function makeBrokerReportCsv(rows: readonly Record<string, string>[]): string {
  const lines = rows.map(row => {
    const record: Record<string, string> = { '券商': 'OANDA', '账户': 'isolated', ...row }
    return columns.map(column => record[column] ?? '').join(',')
  })
  return '\uFEFF' + [columns.join(','), ...lines].join('\r\n')
}
