export interface WeeklyReviewTarget {
  librarySession: number
  stageId: string
  weekStart: string
}

export interface ReviewActionDraft {
  action: string
  criteria: string
}

export const REVIEW_GAP_KEYS = ['screenshotOnly', 'emptyNote', 'missingStop', 'missingStopPips', 'invalidPlannedStop', 'missingSession',
  'missingOpenTime', 'missingCloseTime', 'pendingResult'] as const
export type ReviewGap = typeof REVIEW_GAP_KEYS[number]
export const REVIEW_GAP_LABELS: Record<ReviewGap, string> = {
  screenshotOnly: '仅有截图',
  emptyNote: '复盘空白',
  missingStop: '未登记止损价',
  missingStopPips: '未登记初始止损距离',
  invalidPlannedStop: '计划止损价待核对',
  missingSession: '未登记交易时段',
  missingOpenTime: '缺开仓时刻',
  missingCloseTime: '缺平仓时刻',
  pendingResult: '结果待核对',
}
export interface WeeklyReadinessEvidence {
  checked: number
  affected: number
  provisional: number
  counts: Record<ReviewGap, number>
}

export interface ReviewPriceEvidence {
  brokerEntry: number | null
  brokerExit: number | null
  brokerStopExit: number | null
  recordedEntry: number | null
  initialStop: number | null
  recordedStop: number | null
  actualStopDistance: number | null
  actualStopPips: number | null
  plannedStopPips?: number | null
  registeredChartTicks?: number | null
  registeredStopPips?: number | null
  stopNeedsReview?: true
  quoteStopPoints?: { registered: number | null; planned: number | null; actual: number | null }
}
