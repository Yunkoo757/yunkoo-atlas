import type { ReviewDiagnosisEvidence, ReviewProposedAction } from './contracts'

export const STOP_LINE_DRAFT = {
  action: '同品种当日第二笔连续净亏平仓后，停止该品种开仓，直至本交易日结束。',
  criteria: '逐笔核对开仓时间，确认停做线触发后，当日同品种新增开仓为 0 笔。',
} as const

export const STOP_LINE_TOPIC = /停做线|连亏|连续.{0,4}(?:净)?亏/
export const RISK_ACTION_TOPIC = /风控|风险|阈值|门槛|止损|止盈|仓位|限额|重进|停做/
export const DRAFT_REQUEST = /草稿|行动|验收|改进|下一步|下周.*(?:做|执行|管控)/

export function hasStopLineEvidence(summary: ReviewDiagnosisEvidence): boolean {
  if (summary.type === 'workbench') return false
  if (summary.type === 'loss-reentry') return summary.afterStop > 0
  if (summary.type === 'weekly-trades') return summary.reentry.afterStop > 0
  return summary.reentry?.afterStop === true
}

export function stopLineDraft(evidence: string[]): ReviewProposedAction {
  return { ...STOP_LINE_DRAFT, evidence, rule: 'stop-line' }
}
