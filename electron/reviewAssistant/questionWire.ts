import {
  REVIEW_ACTION_LIMIT, REVIEW_CONTEXT_LIMIT, REVIEW_HISTORY_LIMIT, REVIEW_QUESTION_LIMIT,
  REENTRY_WINDOW_MINUTES, REVIEW_GAP_KEYS, questionRecordRefs, requestedRecordRefs, type ReviewAnswer, type ReviewEvidenceItem, type ReviewGap,
  type ReviewPriceEvidence, type ReviewQuestion,
} from '../../src/features/reviewAssistant/contracts'
import { REVIEW_JOURNAL_FIELD_LABELS } from '../../src/features/reviewAssistant/journalFieldsContract'
import { isCalendarDay } from '../../src/lib/calendarDay'

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

const invalid = () => new Error('无法读取提问范围，请重新打开复盘助手。')
function numberOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value))
}
function positiveOrNull(value: unknown): value is number | null {
  return numberOrNull(value) && (value === null || value > 0)
}
function labelOrNull(value: unknown): value is string | null | undefined {
  return value == null || (typeof value === 'string' && value.length > 0 && value.length <= 120)
}
function timestamp(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    && isCalendarDay(value.slice(0, 10)))
}
export function reviewRequestId(input: unknown): input is string {
  return typeof input === 'string' && /^[a-z0-9-]{16,70}$/i.test(input)
}

function readPrices(value: unknown): ReviewPriceEvidence | null {
  if (value == null) return null
  const { brokerEntry, brokerExit, brokerStopExit, recordedEntry, initialStop, recordedStop, actualStopDistance, actualStopPips,
    plannedStopPips, registeredStopPips, quoteStopPoints, stopNeedsReview } = record(value)
  const points = quoteStopPoints === undefined ? undefined : record(quoteStopPoints)
  if (!numberOrNull(brokerEntry) || !numberOrNull(brokerExit) || !numberOrNull(brokerStopExit) ||
    !numberOrNull(recordedEntry) || !numberOrNull(initialStop) || !numberOrNull(recordedStop) ||
    !numberOrNull(actualStopDistance) || !numberOrNull(actualStopPips) ||
    (plannedStopPips !== undefined && !numberOrNull(plannedStopPips)) ||
    (registeredStopPips !== undefined && !numberOrNull(registeredStopPips)) ||
    (stopNeedsReview !== undefined && stopNeedsReview !== true)) throw invalid()
  let quotePoints: ReviewPriceEvidence['quoteStopPoints']
  if (points) {
    const { registered, planned, actual } = points
    if (!numberOrNull(registered) || !numberOrNull(planned) || !numberOrNull(actual)) throw invalid()
    quotePoints = { registered, planned: stopNeedsReview ? null : planned, actual }
  }
  return { brokerEntry, brokerExit, brokerStopExit, recordedEntry,
    initialStop: stopNeedsReview ? null : initialStop, recordedStop: stopNeedsReview ? null : recordedStop, actualStopDistance, actualStopPips,
    ...(plannedStopPips !== undefined ? { plannedStopPips: stopNeedsReview ? null : plannedStopPips } : {}),
    ...(registeredStopPips !== undefined ? { registeredStopPips } : {}),
    ...(stopNeedsReview ? { stopNeedsReview } : {}),
    ...(quotePoints ? { quoteStopPoints: quotePoints } : {}) }
}

function readRecord(value: unknown): ReviewEvidenceItem {
  const { ref, displayRef, symbol, side, status, opened, closed, netUsd, r, feeUsd, plannedRiskUsd, afterStop,
    stopLineAt, gapSeconds, prices, reviewGaps, position, strategyName, session, journal } = record(value)
  if (typeof ref !== 'string' || !/^E[1-9]\d?$/.test(ref) || typeof symbol !== 'string' ||
    typeof displayRef !== 'string' || !/^[a-z0-9-]{1,36}$/i.test(displayRef) ||
    !/^[\p{L}\p{N} ._/:!+\-]{1,32}$/u.test(symbol) ||
    (side !== 'long' && side !== 'short') || typeof status !== 'string' || !/^[a-z-]{1,24}$/.test(status) ||
    !timestamp(opened) || !timestamp(closed) || !numberOrNull(netUsd) || !numberOrNull(r) ||
    !numberOrNull(feeUsd) || !numberOrNull(plannedRiskUsd) || typeof afterStop !== 'boolean' ||
    !labelOrNull(strategyName) || !labelOrNull(session) ||
    (stopLineAt !== undefined && (!timestamp(stopLineAt) || (stopLineAt !== null && (!afterStop || !opened)))) ||
    !numberOrNull(gapSeconds) || (gapSeconds !== null && (gapSeconds < 0 || gapSeconds > REENTRY_WINDOW_MINUTES * 60))) {
    throw invalid()
  }
  const gaps = Array.isArray(reviewGaps) ? [...new Set(reviewGaps.filter(
    (gap): gap is ReviewGap => REVIEW_GAP_KEYS.includes(gap),
  ))] : undefined
  const { recorded, opened: openedQuantity } = record(position)
  if (position !== undefined && (!positiveOrNull(recorded) || !positiveOrNull(openedQuantity))) throw invalid()
  const sourceFields = record(journal)
  const journalFields = Object.fromEntries(Object.keys(REVIEW_JOURNAL_FIELD_LABELS).flatMap(key => {
    const value = sourceFields[key]
    return typeof value === 'string' && value.trim() ? [[key, value.trim().slice(0, 360)]] : []
  }))
  return { ref, displayRef, symbol, side, status, opened, closed, netUsd, r, feeUsd, plannedRiskUsd, afterStop,
    ...(positiveOrNull(recorded) && positiveOrNull(openedQuantity) ? { position: { recorded, opened: openedQuantity } } : {}),
    ...(strategyName !== undefined ? { strategyName } : {}), ...(session !== undefined ? { session } : {}),
    ...(journal !== undefined ? { journal: journalFields } : {}),
    ...(gaps ? { reviewGaps: gaps } : {}),
    ...(stopLineAt !== undefined ? { stopLineAt } : {}), gapSeconds, prices: readPrices(prices) }
}

export function readReviewQuestion(input: unknown, readSummary: (input: unknown) => ReviewQuestion['summary']): ReviewQuestion {
  const { id, prompt, question, followUpRef, history, summary, records } = record(input)
  if (!reviewRequestId(id) || typeof question !== 'string' || !question.trim() || question.length > REVIEW_QUESTION_LIMIT ||
    (followUpRef !== undefined && (typeof followUpRef !== 'string' || !/^[a-z0-9-]{1,36}$/i.test(followUpRef))) ||
    !Array.isArray(records) || records.length > REVIEW_CONTEXT_LIMIT ||
    !Array.isArray(history) || history.length > REVIEW_HISTORY_LIMIT) throw invalid()
  const facts = readSummary(summary)
  const configuredPrompt = prompt === 'loss-reentry' && facts.type === 'weekly-trades' ? prompt : facts.type
  if (prompt !== configuredPrompt) throw invalid()
  const rows = records.map(readRecord)
  if (new Set(rows.map(row => row.ref)).size !== rows.length) throw invalid()
  const displayRefs = new Set(rows.map(row => row.displayRef.toUpperCase()))
  if (questionRecordRefs({ question, followUpRef }).some(ref => !displayRefs.has(ref))) {
    throw new Error('点名的记录不在本次证据范围。请扩大范围或从该记录的详情页提问。')
  }
  const past = history.map(item => {
    const { question: q, answer } = record(item)
    if (typeof q !== 'string' || q.length > REVIEW_QUESTION_LIMIT || typeof answer !== 'string' || answer.length > 1800) throw invalid()
    return { question: q, answer }
  })
  return { id, prompt: configuredPrompt, question: question.trim(), followUpRef, history: past, summary: facts, records: rows }
}

export function readReviewAnswer(
  raw: unknown,
  allowed: ReadonlySet<string>,
  expected: readonly string[] = [],
  refByDisplayRef?: ReadonlyMap<string, string>,
): ReviewAnswer {
  let answer: ReviewAnswer
  try {
    if (typeof raw !== 'string') throw new Error()
    const { blocks, actions, followUps } = record(JSON.parse(raw))
    if (!Array.isArray(blocks) || !blocks.length) throw new Error()
    const safeActions = Array.isArray(actions) ? actions.slice(0, 4) : []
    const refs = (value: unknown) => Array.isArray(value)
      ? [...new Set(value.filter((ref): ref is string => typeof ref === 'string' && allowed.has(ref)))].slice(0, 12)
      : []
    const field = (value: unknown, max: number) => {
      if (typeof value !== 'string' || !value.trim()) throw new Error()
      return value.trim().slice(0, max)
    }
    const normalizedBlocks = blocks.slice(0, 8).map(item => {
      const { title, text, evidence } = record(item)
      const heading = typeof title === 'string' ? title.trim().slice(0, 70) : ''
      const content = field(text, 2400)
      const blockRefs = refs(evidence)
      if (refByDisplayRef?.size) {
        const mentioned = requestedRecordRefs(`${heading} ${content}`)
        for (const token of mentioned) {
          const mapped = refByDisplayRef.get(token)
          if (mapped && allowed.has(mapped) && !blockRefs.includes(mapped) && blockRefs.length < 12) {
            blockRefs.push(mapped)
          }
        }
      }
      return { ...(heading ? { title: heading } : {}), text: content, evidence: blockRefs }
    })
    answer = {
      blocks: normalizedBlocks,
      actions: safeActions.flatMap(item => {
        const { action, criteria, evidence } = record(item)
        if (typeof action !== 'string' || !action.trim() || typeof criteria !== 'string' || !criteria.trim()) return []
        return [{
          action: action.trim().slice(0, REVIEW_ACTION_LIMIT),
          criteria: criteria.trim().slice(0, REVIEW_ACTION_LIMIT),
          evidence: refs(evidence),
        }]
      }),
      ...(Array.isArray(followUps) ? { followUps: [...new Set(followUps.flatMap(item =>
        typeof item === 'string' && item.trim() && item.trim().length <= 100 ? [item.trim()] : []))].slice(0, 2) } : {}),
    }
  } catch {
    throw new Error('DeepSeek 未返回可读的解读，请重试。')
  }
  const cited = new Set(answer.blocks.flatMap(block => block.evidence))
  if (expected.some(ref => !cited.has(ref))) throw new Error('模型没有引用你指定的记录。可重试，或切换到单笔范围。')
  return answer
}
