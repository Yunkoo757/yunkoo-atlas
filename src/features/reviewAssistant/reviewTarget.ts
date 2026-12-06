import { weekStartFor } from '@/data/weeklyReviews'
import type { WeeklyReview } from '@/data/weeklyReviews'
import type { LiveStage } from '@/lib/liveStages'
import { isWeeklyReviewStart } from '@/lib/weeklyReviewPeriod'

export const WEEKLY_EVIDENCE_QUESTION = '结合本周实盘成交与历史周复盘承诺，验收上周承诺并对比本周各策略与时段表现，给出下周唯一重点行动和验收标准。'

export interface ReviewAssistantTarget {
  librarySession: number
  stageId: string
  weekStart: string
}

export function resolveAssistantTarget(
  route: { pathname: string; search: string },
  state: { librarySession: number; currentLiveStageId: string; liveStages: LiveStage[]; weeklyReviews: WeeklyReview[] },
  currentTradingDayKey: string,
): ReviewAssistantTarget {
  const currentWeek = weekStartFor(currentTradingDayKey)
  const current = { librarySession: state.librarySession, stageId: state.currentLiveStageId, weekStart: currentWeek }
  if (route.pathname !== '/weekly-review') return current
  const params = new URLSearchParams(route.search)
  if (params.get('tab') === 'year') return current
  const reviewId = params.get('review')
  const review = reviewId ? state.weeklyReviews.find(item => item.id === reviewId && item.liveStageId && !item.legacyPeriodQuarantine) : null
  if (review?.liveStageId) return { ...current, stageId: review.liveStageId, weekStart: review.weekStart }
  if (reviewId) return current

  const requested = params.get('week')
  const selectedStage = params.get('liveStage')
  const validStage = state.liveStages.find(stage => stage.id === selectedStage)
  return {
    ...current,
    stageId: validStage?.id ?? current.stageId,
    weekStart: requested && isWeeklyReviewStart(requested) && requested <= currentWeek ? requested : currentWeek,
  }
}
