import type { Strategy } from '@/data/strategies'
import type { Trade } from '@/data/trades'
import { formatWeeklyReviewRange, type WeeklyReview } from '@/data/weeklyReviews'
import { shiftCalendarDay } from '@/lib/calendarDay'
import { isExecutedClosed } from '@/lib/tradeStatus'
import { diagnoseLossReentry } from './reentryDiagnosis'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'

export interface CommitmentVerification {
  weekStart: string
  rangeLabel: string
  commitmentText: string
  commitmentCriteria: string
  followUpWeekStart: string
  followUpStats?: {
    closed: number
    afterStopOpenings: number
    fastReentries: number
    emptyNotes: number
  }
}

export function verifyRecentCommitments(input: {
  trades: readonly Trade[]
  weeklyReviews: readonly WeeklyReview[]
  stageId: string
  currentTradingDayKey: string
  startHour: number
  limit?: number
}): CommitmentVerification[] {
  const { trades, weeklyReviews, stageId, currentTradingDayKey, startHour, limit = 3 } = input
  const relevant = weeklyReviews
    .filter(review => review.liveStageId === stageId && !review.legacyPeriodQuarantine && review.commitmentText.trim())
    .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
    .slice(0, limit)

  return relevant.map(review => {
    const followUpWeekStart = shiftCalendarDay(review.weekStart, 7)
    const followUpEnd = shiftCalendarDay(followUpWeekStart, 6)
    const hasStarted = followUpWeekStart <= currentTradingDayKey
    if (!hasStarted) {
      return {
        weekStart: review.weekStart,
        rangeLabel: formatWeeklyReviewRange(review.weekStart),
        commitmentText: review.commitmentText.trim(),
        commitmentCriteria: review.commitmentCriteria.trim(),
        followUpWeekStart,
      }
    }
    const reentry = diagnoseLossReentry(trades as Trade[], {
      stageId,
      weekStart: followUpWeekStart,
      currentTradingDayKey,
      startHour,
    })
    const weekTrades = trades.filter(trade =>
      trade.tradeKind === 'live' && trade.liveStageId === stageId && !trade.deletedAt &&
      isExecutedClosed(trade.status) &&
      (trade.closedTradingDayKey ?? trade.closedAt?.slice(0, 10) ?? '') >= followUpWeekStart &&
      (trade.closedTradingDayKey ?? trade.closedAt?.slice(0, 10) ?? '') <= followUpEnd,
    )
    const emptyNotes = weekTrades.filter(trade => !stripNoteToPlainText(trade.note).trim()).length
    return {
      weekStart: review.weekStart,
      rangeLabel: formatWeeklyReviewRange(review.weekStart),
      commitmentText: review.commitmentText.trim(),
      commitmentCriteria: review.commitmentCriteria.trim(),
      followUpWeekStart,
      followUpStats: {
        closed: weekTrades.length,
        afterStopOpenings: reentry.afterStop,
        fastReentries: reentry.fast,
        emptyNotes,
      },
    }
  })
}

export function buildTraderMemorySummary(input: {
  trades: readonly Trade[]
  strategies: readonly Strategy[]
  weeklyReviews: readonly WeeklyReview[]
  stageId: string
  currentTradingDayKey: string
  startHour: number
  playbook?: string
}): string {
  const { trades, strategies, weeklyReviews, stageId, currentTradingDayKey, startHour, playbook } = input
  const cutoff90d = shiftCalendarDay(currentTradingDayKey, -89)
  const recentLive = trades.filter(trade =>
    trade.tradeKind === 'live' && trade.liveStageId === stageId && !trade.deletedAt &&
    (trade.closedTradingDayKey ?? trade.openedAt.slice(0, 10)) >= cutoff90d,
  )
  const mistakeCounts = new Map<string, number>()
  for (const trade of recentLive) {
    for (const tag of trade.mistakeTags ?? []) {
      const clean = tag.trim()
      if (clean) mistakeCounts.set(clean, (mistakeCounts.get(clean) ?? 0) + 1)
    }
  }
  const topMistakes = [...mistakeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([tag, count]) => `${tag}(${count}次)`)

  const commitments = verifyRecentCommitments({
    trades, weeklyReviews, stageId, currentTradingDayKey, startHour, limit: 2,
  })

  const lines: string[] = []
  if (playbook?.trim()) {
    lines.push(`【交易员个人交易系统与纪律手册（Playbook）】\n${playbook.trim()}`)
  }
  if (strategies.length) {
    lines.push(`【已配置策略】${strategies.map(s => s.name).join('、')}`)
  }
  if (topMistakes.length) {
    lines.push(`【近 90 天高频错因】${topMistakes.join('、')}`)
  }
  if (commitments.length) {
    const items = commitments.map(item => {
      const stats = item.followUpStats
        ? ` → 次周(${formatWeeklyReviewRange(item.followUpWeekStart)})实测：平仓 ${item.followUpStats.closed} 笔，停做线后开仓 ${item.followUpStats.afterStopOpenings} 笔，快速重进 ${item.followUpStats.fastReentries} 次，无正文 ${item.followUpStats.emptyNotes} 笔`
        : ''
      return `- ${item.rangeLabel} 承诺：「${item.commitmentText}」${item.commitmentCriteria ? `（验收：${item.commitmentCriteria}）` : ''}${stats}`
    })
    lines.push(`【近期周复盘承诺与追踪】\n${items.join('\n')}`)
  }
  return lines.join('\n\n')
}
