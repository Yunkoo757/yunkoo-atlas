export const teachingTrade = { ref: 'TRD-101', symbol: 'BTCUSDT' };

export const teachingStats = {
  live: { label: '实盘', trades: 12, wins: 7, result: '+2.4 R', note: '只看所选实盘阶段中符合条件的平仓交易。' },
  paper: { label: '模拟盘', trades: 8, wins: 4, result: '+0.8 R', note: '单独查看模拟交易，不计入实盘绩效。' },
  all: { label: '全部记录', trades: 20, wins: 11, result: '+3.2 R', note: '合并示例中的实盘与模拟盘平仓交易。' },
};

export const sourceCards = [
  { id: 'live', label: '实盘', description: '实际执行了一笔交易', scope: '交易日志 → 新建交易 → 实盘。符合统计条件的结果计入实盘。' },
  { id: 'paper', label: '模拟盘', description: '模拟执行交易计划', scope: '交易日志 → 新建交易 → 模拟盘。与实盘分开统计。' },
  { id: 'missed', label: '错过机会', description: '看到了具体机会，但未执行', scope: '新建交易 → 更多信息 → 状态 → 错过机会。可复盘，不计入实盘盈亏。' },
  { id: 'notes', label: '随记', description: '先记下观察或情绪', scope: '我的空间 → 随记 → 新建随记。内容不进入交易统计。' },
  { id: 'backtest', label: '回测项目', description: '用历史行情检验规则', scope: '我的空间 → 回测项目。按项目汇总，不计入实盘盈亏。' },
];

export const shortcutRows = [
  { label: '打开命令面板', windows: 'Ctrl + K', macos: '⌘ + K' },
  { label: '新建交易', windows: 'N', macos: 'N' },
  { label: '新建随记', windows: 'Alt + Shift + N', macos: '⌥ + ⇧ + N' },
];

export const maintenanceOptions = [
  { id: 'backup', label: '完整备份', action: '导出 .journal.zip', description: '保存资料库内容与原始图片。换电脑前，另存一份完整归档。' },
  { id: 'json', label: 'JSON 副本', action: '导出 JSON', description: '导出结构化交易数据。需要保留原图或恢复整库时，另选完整备份。' },
  { id: 'import', label: '导入其他来源', action: 'JSON、CSV 或 Notion', description: '选择来源，检查预览和冲突提示，核对即将导入的记录。' },
  { id: 'recovery', label: '从归档恢复', action: '选择归档…', description: '使用 .journal.zip 完整备份恢复。先核对目标资料库，确认替换范围。' },
];
