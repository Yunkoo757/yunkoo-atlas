import type { ReviewJournalField } from './journalFieldsContract'
import type { ReviewAssistantPrompts } from './diagnosisPrompts'
import type { DiagnosisPromptId } from './diagnosisPrompts'

export const REVIEW_ASSISTANT_SETTINGS_PATH = '/settings/review-assistant'
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash'
export const REENTRY_WINDOW_MINUTES = 30
export const CONSECUTIVE_LOSS_LIMIT = 2
export const RECORD_ACTION_SAVED = 'atlas:review-assistant-record-action-saved'

export const REVIEW_ASSISTANT_CHANNELS = {
  settings: 'review-assistant:settings',
  configure: 'review-assistant:configure',
  prompts: 'review-assistant:prompts',
  test: 'review-assistant:test',
  draft: 'review-assistant:draft',
  ask: 'review-assistant:ask',
  cancel: 'review-assistant:cancel',
  stream: 'review-assistant:stream',
} as const

export interface ReviewAssistantStreamEvent {
  id: string
  phase: 'connecting' | 'streaming'
  previewText?: string
}

export interface ReviewAssistantSettings {
  model: string
  configured: boolean
  needsMigration: boolean
  previousPrompts?: ReviewAssistantPrompts
  prompts: ReviewAssistantPrompts
  baseUrl?: string
  visionEnabled?: boolean
  playbook?: string
}

export interface ReviewAssistantSettingsUpdate {
  model: string
  credential: { kind: 'keep' } | { kind: 'replace'; apiKey: string } | { kind: 'remove' }
  baseUrl?: string
  visionEnabled?: boolean
}

export interface ReviewAssistantTestInput {
  model?: string
  apiKey?: string
  baseUrl?: string
}

export interface ReviewActionDraft {
  action: string
  criteria: string
}

export interface ModelReviewActionDraft extends ReviewActionDraft {
  observation: string
}

/** The only diagnosis data that may cross the DeepSeek boundary. */
export interface ReentryDraftEvidence {
  type: 'loss-reentry'
  weekStart: string
  closed: number
  fast: number
  afterStop: number
  tradingDayStartHour: number
  episodes: {
    day: string
    symbol: string
    triggerTime: string | null
    fastIntervalsSeconds: number[]
    openingsAfterStop: number
  }[]
}

export interface WeeklyTradesEvidence {
  type: 'weekly-trades'
  weekStart: string
  closed: number
  missed: number
  usdNet: number | null
  usdCount: number
  averageR: number | null
  winRate?: number | null
  rCount: number
  unresolved: number
  largestLossR: number | null
  reentry: ReentryDraftEvidence
  readiness?: WeeklyReadinessEvidence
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

export interface WorkbenchEvidence {
  type: 'workbench'
  kind: 'journal' | 'cases'
  total: number
  closed: number
  missed: number
  usdNet: number | null
  averageR: number | null
  winRate?: number | null
  readiness: WeeklyReadinessEvidence
}

export interface SingleTradeEvidence {
  type: 'single-trade' | 'single-case'
  kind: 'live' | 'paper' | 'case' | 'backtest'
  status: string
  side: 'long' | 'short'
  opened: boolean
  closed: boolean
  settlement: boolean
  confirmedRiskUsd: number | null
  netUsd: number | null
  resultR: number | null
  reentry: { gapSeconds: number | null; afterStop: boolean } | null
  /** A reviewed plain-text excerpt, included only by explicit selection. */
  excerpt?: string
}

export const DIAGNOSIS_EXCERPT_LIMIT = 800
export type ReviewDiagnosisEvidence = ReentryDraftEvidence | WeeklyTradesEvidence | SingleTradeEvidence | WorkbenchEvidence

export const REVIEW_QUESTION_LIMIT = 800
export const REVIEW_CONTEXT_LIMIT = 36
export const REVIEW_HISTORY_LIMIT = 5
export const REVIEW_ACTION_LIMIT = 500

/** The renderer retains the mapping from request aliases to actual record IDs. */
export interface ReviewEvidenceItem {
  ref: string
  displayRef: string
  symbol: string
  side: 'long' | 'short'
  status: string
  opened: string | null
  closed: string | null
  netUsd: number | null
  r: number | null
  feeUsd: number | null
  plannedRiskUsd: number | null
  position?: ReviewPositionEvidence
  strategyName?: string | null
  session?: string | null
  journal?: Partial<Record<ReviewJournalField, string>>
  reviewGaps?: ReviewGap[]
  afterStop: boolean
  stopLineAt?: string | null
  gapSeconds: number | null
  prices: ReviewPriceEvidence | null
}

export interface ReviewPositionEvidence {
  recorded: number | null
  opened: number | null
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

export interface ReviewAnswerBlock {
  timingOutcome?: 'supported' | 'conflict' | 'unknown'
  title?: string
  verified?: true
  text: string
  evidence: string[]
  facts?: ReviewAnswerFact[]
  sourceRef?: string
}

export interface ReviewAnswerFact {
  label: string
  value: string
  private?: boolean
}

export interface ReviewProposedAction extends ReviewActionDraft {
  evidence: string[]
  rule?: 'stop-line'
}

export interface ReviewAnswer {
  blocks: ReviewAnswerBlock[]
  actions: ReviewProposedAction[]
  systemReview?: import('./systemReview').SystemReviewDetails
  feedbackDraft?: import('./feedbackMemory').FeedbackDraft
  savedFeedback?: import('./feedbackMemory').FeedbackCitation
  appliedFeedback?: import('./feedbackMemory').FeedbackCitation[]
  noteComparison?: import('./reviewPatterns').NoteComparison
  timingRecheck?: import('./cohortReview').CohortSelection
  cohortSelection?: import('./cohortReview').CohortSelection
  timingConflicts?: string[]
  timingDrill?: { conflicts: string[]; sourceTurnId?: string; focus: NonNullable<ReviewAnswerBlock['timingOutcome']> }
  feedbackContext?: true
  relatedEvidence?: string[]
  followUps?: string[]
  reviewRecord?: { alias: string; original: string; state: 'missing' | 'screenshots' | 'supplement' }
}

export interface ReviewQuestion {
  id: string
  prompt: DiagnosisPromptId
  question: string
  followUpRef?: string
  history: { question: string; answer: string }[]
  summary: ReviewDiagnosisEvidence
  records: ReviewEvidenceItem[]
}

export function requestedRecordRefs(text: string): string[] {
  return [...new Set((text.match(/\b(?:TRD|CASE|CAS|BT|BKT)-[a-z\d]+(?:-[a-z\d]+)*\b/gi) ?? []).map(ref => ref.toUpperCase()))]
}

export function questionRecordRefs(question: Pick<ReviewQuestion, 'question' | 'followUpRef'>): string[] {
  const explicit = requestedRecordRefs(question.question)
  return explicit.length > 0 ? explicit : question.followUpRef ? [question.followUpRef.toUpperCase()] : []
}

export type ReviewAssistantResponse<T> = { ok: true; value: T } | { ok: false; error: string }
