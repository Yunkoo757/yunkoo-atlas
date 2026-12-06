import { weekEndFor } from '@/data/weeklyReviews'
import { shiftCalendarDay } from '@/lib/calendarDay'
import type { RichReviewAnswer } from './agentContracts'
import { executeAssistantTool, type ToolExecutionEnv, type ToolExecutionSideEffects } from './assistantTools'
import type { AssistantContext, AssistantScope } from './conversationEvidence'
import { evaluateWeekendReviewCommitment, weekendReviewAction } from './weekendReview'
import { localWeeklyDiagnosis } from './weeklyReviewQuestion'

export function localWeeklyEvidence(context: AssistantContext, scope: AssistantScope, env: ToolExecutionEnv): RichReviewAnswer | undefined {
  if (scope.kind !== 'week') return undefined
  const { stageId, weekStart } = scope.target
  const scopedEnv = { ...env, readScope: { stageId, fromDay: weekStart, toDay: weekEndFor(weekStart), symbol: scope.symbol || undefined } }
  const effects: ToolExecutionSideEffects = { charts: [], actionItems: [], referencedTrades: [] }
  for (const groupBy of ['strategy', 'session']) executeAssistantTool('compute_metrics', JSON.stringify({ groupBy }), scopedEnv, effects)
  const previous = env.weeklyReviews.find(item => item.liveStageId === stageId && item.weekStart === shiftCalendarDay(weekStart, -7) && !item.legacyPeriodQuarantine)
  const current = env.weeklyReviews.find(item => item.liveStageId === stageId && item.weekStart === weekStart && !item.legacyPeriodQuarantine)
  const check = !scope.symbol && evaluateWeekendReviewCommitment(previous, weekStart, env.trades, env.startHour, env.currentTradingDayKey)
  const evidence = check ? Object.keys(context.tradesByAlias).filter(alias => check.missing.some(trade => trade.id === context.tradesByAlias[alias].id)).slice(0, 8) : []
  const diagnosis = localWeeklyDiagnosis(context)
  const action = current?.status !== 'completed' && context.eligibleCount > 0 && weekendReviewAction(current)
  return {
    blocks: [
      ...(diagnosis?.blocks.map(block => ({ ...block, verified: true as const })) ?? []),
      { title: '上周行动核对', text: check
        ? `已检查 ${check.checked} 笔平仓交易，${check.missing.length} 笔缺少复盘正文${check.final ? '。' : '，本周尚未结束。'}`
        : previous?.commitmentText ? '上周有已登记的行动，本地资料无法直接判定这项行动的完成情况。'
          : '这个实盘阶段的上周复盘没有登记行动。', evidence, verified: true },
    ],
    actions: diagnosis?.actions.length ? diagnosis.actions : action ? [{ ...action, evidence: [] }] : [],
    ...(effects.charts.length ? { rich: { charts: effects.charts } } : {}),
  }
}
