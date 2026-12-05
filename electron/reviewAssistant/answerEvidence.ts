import { fmtPrice } from '../../src/lib/format'
import type { ReviewAnswer, ReviewAnswerBlock, ReviewEvidenceItem, ReviewQuestion } from '../../src/features/reviewAssistant/contracts'
import { DRAFT_REQUEST, hasStopLineEvidence, RISK_ACTION_TOPIC, STOP_LINE_TOPIC, stopLineDraft } from '../../src/features/reviewAssistant/stopLinePolicy'
import { stopRegistrationField } from '../../src/features/reviewAssistant/stopRegistration'

const reentryQuestion = /停做线|重进|连亏|连续.{0,4}亏/
const executionLanguage = /停做线|重进|止损|连续.{0,4}净?亏|\d+\s*(?:秒|pips?)|\d{2}:\d{2}/i
const stopLineClaim = /触发停做线|停做线触发|止损.{0,4}触发后.{0,20}重进/
const stopFillClaim = /止损成交|被止损|被扫损/
const actionHeading = /^(?:\*+|[\d.、\s])*?(?:(?:下周(?:的)?)?行动(?:建议|草稿|与验收(?:标准)?|及验收(?:标准)?)?|下周计划|验收(?:标准|口径|方式)?|改进(?:建议|行动)|执行建议)(?:[\s*：:（(]|$)/
const actionSentence = /^(?:\*+|[\d.、\s])*?(?:(?:下周|下一次|下次|以后|建议|后续|验收标准|验收方式|验收看|逐笔核对)[\s：:]?|(?:停做线)?触发后[，,\s]*(?:同品种|当日|本交易日|剩余时间|先|只|暂停|记下)|想重进(?:时|就)|(?:把|将)停做线|(?:本交易日|当日)(?:剩余时间)?(?:暂停|不再|不得))/
const numericLimit = /[$¥￥]\s*\d|(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百半]+)\s*(?:秒|分(?:钟)?|小时|天|周|笔|次|手|点|倍|元|美元|USDT|USD|%|％|R\b)/i
const prescription = /必须|不得|[应须]当?|至少|最多|小于|大于|不超过|不低于|等到|等待|才可|冷静期|门槛|阈值|限额/

const comparable = (text: string) => text.replace(/[\p{P}\p{S}\s]/gu, '').toLowerCase()
const fieldLabels: Record<string, string> = {
  initialStop: '初始止损价', recordedStop: '记录止损价', brokerStopExit: '券商止损成交价',
  actualStopPips: '实际止损点数', actualStopDistance: '实际止损价差', stopLineAt: '停做线触发时间', gapSeconds: '重进间隔',
  plannedStopPips: '初始止损点数', registeredStopPips: '登记止损点数',
}
const translateFields = (text: string) => text.replace(
  /\b(initialStop|recordedStop|brokerStopExit|actualStopPips|actualStopDistance|plannedStopPips|registeredStopPips|stopLineAt|gapSeconds)\b/g,
  (_, key: string) => fieldLabels[key],
)

export function containsRiskLimit(text: string): boolean {
  return RISK_ACTION_TOPIC.test(text) && numericLimit.test(text)
}

function timeline(row: ReviewEvidenceItem, evidence: string[]): ReviewAnswerBlock {
  const title = row.afterStop ? `${row.displayRef} 在停做线触发后开仓` : `${row.displayRef} 属于快速重进`
  const trigger = row.afterStop && row.stopLineAt ? `${row.stopLineAt}，${row.symbol} 当日第二笔连续净亏平仓，触发停做线。` : ''
  const entry = row.opened ? `${row.displayRef} 于 ${row.opened.slice(11)} 开仓` : `${row.displayRef} 的开仓时刻待核对`
  const gap = row.gapSeconds === null ? '' : `，距上一笔净亏平仓 ${row.gapSeconds} 秒`
  const stopPrice = row.prices?.brokerStopExit
  const pips = row.prices?.actualStopPips
  const stop = stopPrice == null ? '' : `\n\n这笔交易另有止损成交，均价 ${fmtPrice(stopPrice)}${pips == null ? '' : `，距开仓成交价 ${pips} pips`}。`
  return { title, verified: true, text: `${trigger}${entry}${gap}。${stop}`, evidence }
}

export function groundModelAnswer(question: ReviewQuestion, answer: ReviewAnswer, expected: readonly string[]): ReviewAnswer {
  const cited = [...new Set(answer.blocks.flatMap(block => block.evidence))]
  const focal = expected.length ? expected : cited
  const registrationQuestion = stopRegistrationField(question.question) !== undefined
  const otherMetric = /止损|止盈|佣金|手续费|净盈亏|胜率|下单时间/.test(question.question)
  const asksAboutStopLine = !registrationQuestion && (STOP_LINE_TOPIC.test(question.question) ||
    (!otherMetric && (question.prompt === 'loss-reentry' ||
      (hasStopLineEvidence(question.summary) && /风控|风险管理|交易纪律/.test(question.question)))))
  const showReentry = !registrationQuestion && (asksAboutStopLine || reentryQuestion.test(question.question))
  const signals = showReentry ? focal.flatMap(ref => question.records.filter(row =>
    row.ref === ref && (row.afterStop || row.gapSeconds !== null))).slice(0, 2) : []
  const drafts = answer.actions.flatMap(item => [comparable(item.action), comparable(item.criteria)])
  const seen = new Set<string>()
  const body = answer.blocks.flatMap(block => {
    const draftHeading = actionHeading.test(block.title ?? '')
    const rows = question.records.filter(row => block.evidence.includes(row.ref))
    const groundedExecution = signals.some(row => block.evidence.includes(row.ref))
    const unsupported = (text: string) =>
      (stopLineClaim.test(text) && (rows.length !== 1 || !rows[0].afterStop)) ||
      (stopFillClaim.test(text) && (rows.length !== 1 || rows[0].prices?.brokerStopExit == null))
    const sentences = block.text.match(/[^。！？\n]+[。！？]?/g) ?? []
    const text = sentences.map(sentence => sentence.trim()).filter(sentence => {
      const compact = comparable(sentence)
      if (!compact || seen.has(compact) || actionSentence.test(sentence) ||
        (containsRiskLimit(sentence) && prescription.test(sentence)) ||
        drafts.some(draft => compact === draft || (compact.length >= 9 && draft.includes(compact)))) return false
      if (draftHeading && !/^(?:样本|本周|证据|目前|由于)/.test(sentence)) return false
      if (unsupported(sentence) || (groundedExecution && executionLanguage.test(sentence)) ||
        (registrationQuestion && reentryQuestion.test(sentence))) return false
      seen.add(compact)
      return true
    }).join('')
    if (!text) return []
    const title = draftHeading || unsupported(block.title ?? '') ||
      (registrationQuestion && reentryQuestion.test(block.title ?? '')) ||
      (containsRiskLimit(block.title ?? '') && prescription.test(block.title ?? '')) ||
      (groundedExecution && executionLanguage.test(block.title ?? '')) ? undefined : block.title
    return [{ ...(title ? { title: translateFields(title) } : {}), text: translateFields(text), evidence: block.evidence }]
  })
  const grounded = signals.map(row => timeline(row, [row.ref]))
  const blocks = [...grounded, ...body]
  const actions = registrationQuestion ? [] : asksAboutStopLine && (DRAFT_REQUEST.test(question.question) || answer.actions.length)
    ? [stopLineDraft(question.records.filter(row => row.afterStop && focal.includes(row.ref)).map(row => row.ref).slice(0, 8))]
    : answer.actions.filter(item => !containsRiskLimit(`${item.action}\n${item.criteria}`))
  if (!blocks.length) {
    blocks.push({
      text: actions.length ? '已整理出可执行的复盘行动草稿，可点击下方查看并编辑。' : '本次未得到可核对的诊断结论，可换一种问法或缩小范围重试。',
      evidence: cited,
    })
  }
  const retained = new Set(blocks.flatMap(block => block.evidence))
  const relatedEvidence = cited.filter(ref => !retained.has(ref))
  const followUps = answer.followUps?.filter(prompt => (!registrationQuestion || !reentryQuestion.test(prompt)) &&
    (!containsRiskLimit(prompt) || !prescription.test(prompt))).map(translateFields)
  return { blocks, actions, followUps, ...(relatedEvidence.length ? { relatedEvidence } : {}) }
}
