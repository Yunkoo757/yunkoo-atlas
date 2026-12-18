import type { Trade } from '@/data/trades'
import {
  buildWeeklyReviewTradeSelection, weekEndFor, type WeeklyReview, type WeeklyReconciliationSummary,
} from '@/data/weeklyReviews'
import { shiftCalendarDay } from '@/lib/calendarDay'
import { reviewNoteContent } from '@/lib/reviewCompletion'

const reviewAction = '补齐每笔已平仓交易的复盘正文'
const reviewCriteria = '本周无缺少复盘正文的平仓交易'

export function weekendReviewAction(review: Pick<WeeklyReview, 'commitmentText' | 'commitmentCriteria'> | undefined) {
  if (review?.commitmentText.trim() || review?.commitmentCriteria.trim()) return undefined
  return { action: reviewAction, criteria: reviewCriteria }
}

export function reconciliationCounts(summary: WeeklyReconciliationSummary) {
  return [
    ['已匹配', `${summary.matched} 笔`],
    ['已保存修正', `${summary.saved} 笔`],
    ...(summary.pending > 0 ? [['待核实', `${summary.pending} 项`]] : []),
  ]
}

export function evaluateWeekendReviewCommitment(
  previous: WeeklyReview | undefined, nextWeek: string, trades: readonly Trade[], startHour: number, currentDay: string,
) {
  if (previous?.status !== 'completed' || !previous.liveStageId || previous.commitmentText !== reviewAction ||
      previous.commitmentCriteria !== reviewCriteria || shiftCalendarDay(previous.weekStart, 7) !== nextWeek) return undefined
  const scoped = trades.filter(trade => trade.tradeKind === 'live' && trade.liveStageId === previous.liveStageId)
  const selection = buildWeeklyReviewTradeSelection(scoped, nextWeek, startHour, currentDay)
  const closed = selection.trades
  const missing = closed.filter(trade => !reviewNoteContent(trade.note).hasText)
  const final = currentDay > weekEndFor(nextWeek)
  const result = !final ? undefined : closed.length === 0 ? 'not-applicable' as const :
    missing.length === 0 ? 'done' as const : missing.length === closed.length ? 'missed' as const : 'partial' as const
  return { checked: closed.length, missing, result, final }
}
