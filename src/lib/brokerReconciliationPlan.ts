import type { RiskPolicyVersion } from '@/data/riskManagement'
import type { Trade } from '@/data/trades'
import { activeRiskPolicy } from '@/lib/activeRiskPolicy'
import { applyBrokerResult, brokerExecutionOwners, brokerResultExecutionKeys, hasCompleteBrokerOpening, type BrokerResult } from '@/lib/brokerReconciliation'
import { quantizeDecimal } from '@/lib/money'
import { getTradingDayKey } from '@/lib/periods'
import { migrateLegacySettlement } from '@/lib/tradeSettlement'
import { getMaxRefNumber } from '@/lib/tradeCopy'
import { projectTradeUpsert } from '@/lib/tradeUpsert'

export type BrokerReconciliationSelection =
  | { kind: 'update'; trade: Trade; evidence: BrokerResult }
  | { kind: 'create'; strategyId: string; evidence: BrokerResult }
  | { kind: 'split'; trade: Trade; parts: readonly BrokerResult[] }

interface BrokerPlanContext {
  trades: readonly Trade[]
  riskPolicies: readonly RiskPolicyVersion[]
  stageId: string
  startHour: number
  currentTradingDayKey?: string
}

export function brokerRiskAmount(context: BrokerPlanContext): number | null {
  const today = context.currentTradingDayKey ?? getTradingDayKey(new Date(), context.startHour)
  return activeRiskPolicy(context.riskPolicies, today, context.stageId)?.riskAmount ?? null
}

export interface PlannedBrokerTrade {
  before: Trade | null
  after: Trade
  evidence: BrokerResult
}

export interface BrokerReconciliationPlan {
  batches: { selection: BrokerReconciliationSelection; records: PlannedBrokerTrade[] }[]
  updateCount: number
  createCount: number
  issue: string
}

function newBrokerDraft(evidence: BrokerResult, strategyId: string, stageId: string, ref: string): Trade {
  return {
    // The durable write supplies the actual ID and recording timestamp.
    id: ref, ref, tradeKind: 'live', liveStageId: stageId,
    symbol: evidence.settlement.symbol, side: evidence.side, status: 'planned',
    conviction: 'medium', strategyId, tags: [], mistakeTags: [], reviewStatus: 'unreviewed', reviewCategory: 'normal',
    entry: evidence.entry!, exit: evidence.exit, size: evidence.quantity, openedAt: evidence.openedAt!,
    closedAt: null, pnl: null, rMultiple: null, note: '',
  }
}

function brokerSplitBasis(trade: Trade, parts: readonly BrokerResult[], context: BrokerPlanContext): number | null {
  if (!trade.pnl || trade.rMultiple === null || (trade.cashCurrency !== undefined && trade.cashCurrency !== 'USD')) return null
  const policies = parts.map(part => activeRiskPolicy(context.riskPolicies,
    getTradingDayKey(new Date(part.openedAt!), context.startHour), context.stageId))
  const amount = policies[0]?.riskAmount
  if (!amount || !policies.every((policy, index) => policy?.riskAmount === amount &&
    Date.parse(policy.confirmedAt) <= Date.parse(parts[index]!.openedAt!))) return null
  return quantizeDecimal(trade.pnl / amount, 2) === quantizeDecimal(trade.rMultiple, 2) ? amount : null
}

function splitRecords(
  trade: Trade, parts: readonly BrokerResult[], context: BrokerPlanContext, nextReference: () => string,
): PlannedBrokerTrade[] {
  const original = migrateLegacySettlement(trade)
  const basis = brokerRiskAmount(context) ?? brokerSplitBasis(original, parts, context)
  const openingIndex = parts.findIndex(part => Date.parse(part.openedAt!) === Date.parse(original.openedAt))
  return parts.map((part, index) => {
    const before = index === Math.max(0, openingIndex) ? trade : null
    const newPart = before ? original : {
      ...newBrokerDraft(part, original.strategyId, context.stageId, nextReference()),
      symbol: original.symbol, conviction: original.conviction, timeframe: original.timeframe,
      tags: [...original.tags], note: original.note,
    }
    const hasOriginalRisk = index === openingIndex
    const result = applyBrokerResult({
      ...newPart, entry: part.entry!, exit: part.exit, size: part.quantity, rMultiple: null,
      openingRisk: hasOriginalRisk ? newPart.openingRisk : undefined,
      session: hasOriginalRisk ? newPart.session : undefined,
      stopLossPips: hasOriginalRisk ? newPart.stopLossPips : undefined,
      stopLossPoints: hasOriginalRisk ? newPart.stopLossPoints : undefined,
      initialStopTicks: hasOriginalRisk ? newPart.initialStopTicks : undefined,
      stopLoss: hasOriginalRisk ? newPart.stopLoss : undefined,
      initialStopLoss: hasOriginalRisk ? newPart.initialStopLoss : undefined,
    }, part, context.startHour, basis)
    const after = projectTradeUpsert(before ?? undefined, result, context.startHour)
    return { before, after, evidence: part }
  })
}

export function prepareBrokerReconciliationPlan(
  selections: readonly BrokerReconciliationSelection[], context: BrokerPlanContext,
): BrokerReconciliationPlan {
  const riskAmount = brokerRiskAmount(context)
  let nextRef = getMaxRefNumber(context.trades, 'TRD') + 1
  const nextReference = () => 'TRD-' + nextRef++
  const seenTargets = new Set<string>()
  const owners = brokerExecutionOwners(context.trades)
  const seenFills = new Set<string>()
  const batches: BrokerReconciliationPlan['batches'] = []
  let issue = ''
  for (const selection of selections) {
    const trade = selection.kind === 'create' ? null : selection.trade
    if (trade && seenTargets.has(trade.id)) issue = '同一笔 Atlas 交易只能选择一次，请调整核对操作。'
    if (trade) seenTargets.add(trade.id)
    const parts = selection.kind === 'split' ? selection.parts : [selection.evidence]
    if (selection.kind !== 'update' && (!parts.length || !parts.every(hasCompleteBrokerOpening))) {
      issue = '账单缺少完整开平仓信息，请重新核对。'
      continue
    }
    for (const key of parts.flatMap(brokerResultExecutionKeys)) {
      if (seenFills.has(key) || [...(owners.get(key) ?? [])].some(id => id !== trade?.id)) {
        issue = '成交已关联其他交易或本批重复，请先核实归属。'
      }
      seenFills.add(key)
    }
    if (selection.kind === 'split') {
      if (parts.length < 2) {
        issue = '拆分至少需要两次独立开仓。'
        continue
      }
      if ((selection.trade.openingRisk || selection.trade.stopLoss != null || selection.trade.initialStopLoss != null) &&
        !parts.some(part => Date.parse(part.openedAt!) === Date.parse(selection.trade.openedAt))) {
        issue = '原记录的开仓时间与止损依据无法分配到某一笔，请先核实原记录。'
      }
      batches.push({ selection, records: splitRecords(selection.trade, parts, context, nextReference) })
    } else {
      const { evidence } = selection
      const draft = selection.kind === 'create'
        ? newBrokerDraft(evidence, selection.strategyId, context.stageId, nextReference())
        : selection.trade
      const after = projectTradeUpsert(trade ?? undefined, applyBrokerResult(draft, evidence, context.startHour, riskAmount), context.startHour)
      batches.push({ selection, records: [{ before: trade, after, evidence }] })
    }
  }
  const records = batches.flatMap(batch => batch.records)
  const updateCount = records.filter(record => record.before !== null).length
  return { batches, updateCount, createCount: records.length - updateCount, issue }
}
