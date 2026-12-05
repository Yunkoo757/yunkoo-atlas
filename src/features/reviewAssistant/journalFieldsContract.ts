export const REVIEW_JOURNAL_FIELD_LABELS = {
  timeframe: '交易周期', narrative: '市场叙事', psychology: '心理状态', conviction: '信心度', tags: '标签',
  violations: '错误 / 违规', missReason: '错过原因', opportunityR: '错过机会 R', recordedEntry: '登记入场价', recordedExit: '登记出场价',
  brokerEntry: '券商开仓成交价', brokerExit: '券商平仓成交均价', recordedPnl: '登记盈亏（原币）',
  gross: '扣费前盈亏', financing: '融资 / 隔夜利息', recordedRisk: '登记计划风险', strategy: '策略', session: '交易时段',
} as const
export type ReviewJournalField = keyof typeof REVIEW_JOURNAL_FIELD_LABELS
