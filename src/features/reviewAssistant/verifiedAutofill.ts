import type { Strategy } from '@/data/strategies'
import type { Trade } from '@/data/trades'
import type { OandaOpeningOrder } from '@/lib/brokerReconciliation'
import type { ReviewAnswer } from './contracts'
import type { RecordRepairPreview } from './recordRepair'
import type { AssistantQuestionPlan } from './assistantQuestion'
import { planAutomaticRepair } from './automaticRepair'
import type { AssistantContext } from './conversationEvidence'

export interface AutofillReceipt {
  actionId: string
  librarySession: number
  rows: { ref: string; value: string; source?: string }[]
}

export function requestsVerifiedAutofill(plan: AssistantQuestionPlan) {
  if (/预览|(?:只|仅)(?:想)?(?:看|查|检查|核对)|(?:先不|别|不要|不要先|无需|不用|不)(?:自动|直接|帮我|给我){0,3}(?:补录|补上|补进去|保存|写入|改|填|更新)/.test(plan.question)) {
    return false
  }
  const { topic } = plan
  return (topic.kind === 'readiness' && topic.filter === 'all') ||
    (topic.kind === 'stop-registration' && topic.field === 'pips') ||
    (topic.kind === 'repair' && !topic.intent.value && (!topic.intent.field || topic.intent.field === 'stopPips'))
}

export function verifiedAutofill(plan: AssistantQuestionPlan, context: AssistantContext, input: {
  librarySession: number; trades: Trade[]; strategies: Strategy[]; orders: readonly OandaOpeningOrder[]; startHour: number
}) {
  if (!requestsVerifiedAutofill(plan)) return []
  const candidates = plan.scope.kind !== 'record'
    ? (context.weeklyReadiness?.rows ?? []).filter(row => !row.provisional && row.gaps.includes('missingStopPips')).map(row => row.trade)
    : Object.values(context.tradesByAlias)
  const requested = new Set(plan.refs)
  if (requested.size && plan.refs.some(ref => !context.records.some(row => row.displayRef.toUpperCase() === ref))) return []
  const rows = candidates.filter(trade => trade.tradeKind === 'live' && trade.initialStopTicks == null && trade.stopLossPips == null && trade.stopLossPoints == null &&
    (!requested.size || requested.has(trade.ref.toUpperCase()))).map(trade => ({ id: trade.id, gaps: [] }))
  if (!rows.length) return []
  return planAutomaticRepair({ ...input,
    request: { librarySession: input.librarySession, rows, intent: { field: 'stopPips', targetText: plan.question } },
    trustedOpeningOnly: true,
  }).previews
}

export function describeVerifiedStopFill(
  plan: AssistantQuestionPlan, before: AssistantContext, after: AssistantContext,
  repairs: readonly RecordRepairPreview[],
): ReviewAnswer {
  const requested = new Set(plan.refs)
  const filled = new Set(repairs.map(item => item.before.ref))
  const pending = before.weeklyReadiness?.rows.filter(row => !row.provisional && row.gaps.includes('missingStopPips') &&
    !filled.has(row.trade.ref) && (!requested.size || requested.has(row.trade.ref.toUpperCase()))) ?? []
  const pendingRefs = pending.slice(0, 6).map(row => row.trade.ref)
  const refs = new Set([...filled, ...pendingRefs])
  const examples = pendingRefs.length ? `先核对 ${pendingRefs.join('、')}${pending.length > pendingRefs.length ? ' 等记录' : ''}的原订单。` : ''
  return {
    blocks: [{
      title: '止损补录依据',
      text: `开仓订单支持补录 ${repairs.length} 笔。` +
        (pending.length ? `还有 ${pending.length} 笔缺乏可直接补录的开仓依据。${examples}` : ''),
      evidence: after.records.filter(row => refs.has(row.displayRef)).map(row => row.ref),
      verified: true,
    }],
    actions: [],
  }
}
