import type { Trade } from '@/data/trades'
import {
  buildWeeklyReviewTradeSelection, weekEndFor, type WeeklyReview, type WeeklyReviewMetrics,
} from '@/data/weeklyReviews'
import { shiftCalendarDay } from '@/lib/calendarDay'
import { fmtMoney } from '@/lib/format'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'

export interface WeekendReconciliationSummary {
  matched: number
  pending: number
  saved: number
}

const reviewAction = '补齐每笔已平仓交易的复盘正文'
const reviewCriteria = '本周无缺少复盘正文的平仓交易'
const draftHeading = '<h3>券商账单与本周执行</h3>'

export function prepareWeekendReviewDraft(
  review: Pick<WeeklyReview, 'contentHtml' | 'commitmentText' | 'commitmentCriteria'>,
  metrics: WeeklyReviewMetrics,
  reconciliation: WeekendReconciliationSummary,
  masked = false,
) {
  const { matched, pending, saved } = reconciliation
  const paragraphs = [
    `OANDA 合并账单已匹配 ${matched} 笔，已保存修正 ${saved} 笔，${pending} 项仍待核实。`,
    `Atlas 本周平仓 ${metrics.tradeCount} 笔，已复盘 ${metrics.reviewedCount} 笔，错过机会 ${metrics.missedCount} 条。`,
    ...(metrics.pnlCount && !masked ? [`按 Atlas 统计口径，${metrics.pnlCount} 笔纳入 USD 净盈亏，合计 ${fmtMoney(metrics.totalPnl, 'USD')}。`] : []),
  ]
  const addition = draftHeading + paragraphs.map(text => `<p>${text}</p>`).join('')
  const canFillAction = !review.commitmentText.trim() && !review.commitmentCriteria.trim()
  return {
    contentHtml: review.contentHtml.includes(addition) ? review.contentHtml : [review.contentHtml.trimEnd(), addition].filter(Boolean).join('\n'),
    commitmentText: canFillAction ? reviewAction : review.commitmentText,
    commitmentCriteria: canFillAction ? reviewCriteria : review.commitmentCriteria,
    paragraphs,
  }
}

export function evaluateWeekendReviewCommitment(
  previous: WeeklyReview | undefined, nextWeek: string, trades: readonly Trade[], startHour: number, currentDay: string,
) {
  if (previous?.status !== 'completed' || !previous.liveStageId || previous.commitmentText !== reviewAction ||
      previous.commitmentCriteria !== reviewCriteria || shiftCalendarDay(previous.weekStart, 7) !== nextWeek) return undefined
  const scoped = trades.filter(trade => trade.tradeKind === 'live' && trade.liveStageId === previous.liveStageId)
  const selection = buildWeeklyReviewTradeSelection(scoped, nextWeek, startHour, currentDay)
  const closed = selection.trades
  const missing = closed.filter(trade => !stripNoteToPlainText(trade.note).trim())
  const final = currentDay > weekEndFor(nextWeek)
  const result = !final ? undefined : closed.length === 0 ? 'not-applicable' as const :
    missing.length === 0 ? 'done' as const : missing.length === closed.length ? 'missed' as const : 'partial' as const
  return { checked: closed.length, missing, result, final }
}
