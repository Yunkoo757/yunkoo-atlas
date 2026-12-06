import { useState } from 'react'
import { ArrowLeft, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { TradeSettlementDialog } from '@/components/TradeSettlementDialog'
import { STATUS_META, type Trade } from '@/data/trades'
import { ICON_SM } from '@/icons/iconSize'
import { fmtFullDateTime, fmtPrice, fmtR } from '@/lib/format'
import { formatTradeCashPnl } from '@/lib/cashCurrency'
import { isCanonicalIsoInstant } from '@/lib/isoInstant'
import { getTradeSessionMeta } from '@/lib/tradeView'
import { recordedReentryTimes } from './reentryDiagnosis'
import { tradePriceEvidence, tradingViewStopEvidence } from './priceEvidence'
import { formatPositionQuantity, tradePositionEvidence } from './positionEvidence'
import { cashJournalFields, journalFacts } from './journalFacts'
import { REVIEW_JOURNAL_FIELD_LABELS, type ReviewJournalField } from './journalFieldsContract'

export function AssistantEvidence({ trade, masked, scopeDisabled, stopLineAt, strategyName, onBack, onOriginal, onScope, onRepair }: {
  trade: Trade
  masked: boolean
  scopeDisabled: boolean
  stopLineAt?: string | null
  strategyName?: string
  onBack(): void
  onOriginal(): void
  onScope(): void
  onRepair(trigger: HTMLElement, correctStop: boolean): void
}) {
  const [settlementOpen, showSettlement] = useState(false)
  const { openedAt, closedAt } = recordedReentryTimes(trade)
  const prices = tradePriceEvidence(trade)
  const ticks = tradingViewStopEvidence(trade.symbol, prices, trade.side)
  const position = tradePositionEvidence(trade)
  const session = getTradeSessionMeta(trade)
  const details = Object.entries(journalFacts(trade)).filter(([field]) => field !== 'recordedPnl') as [ReviewJournalField, string][]
  const registeredStop = prices.initialStop ?? prices.recordedStop
  const fmtInstant = (value: string | null) => isCanonicalIsoInstant(value) ? fmtFullDateTime(value, 'second') : '—'
  const isCase = trade.tradeKind === 'case'
  return <div className="assistant-evidence">
    <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={ICON_SM} aria-hidden />返回问答</Button>
    <header>
      <h3>{trade.ref} · {trade.symbol}</h3>
      <p>{isCase ? '案例' : `${trade.side === 'short' ? '做空' : '做多'} · ${STATUS_META[trade.status].label}`}</p>
    </header>
    {!isCase && <dl>
      {stopLineAt && <div><dt>停做线触发</dt><dd>{stopLineAt}</dd></div>}
      <div><dt>开仓时间</dt><dd>{fmtInstant(openedAt)}</dd></div>
      {closedAt && <div><dt>平仓时间</dt><dd>{fmtInstant(closedAt)}</dd></div>}
      {strategyName && <div><dt>策略</dt><dd>{strategyName}</dd></div>}
      {session && <div><dt>交易时段</dt><dd>{session.label}</dd></div>}
      {position.recorded !== null && <div><dt>登记仓位</dt><dd>{formatPositionQuantity(position.recorded)}</dd></div>}
      {position.opened !== null && <div><dt>券商开仓数量</dt><dd>{formatPositionQuantity(position.opened)}</dd></div>}
      {prices.brokerEntry !== null && <div><dt>开仓成交价</dt><dd>{fmtPrice(prices.brokerEntry)}</dd></div>}
      <div><dt>{prices.initialStop === null ? '登记止损价' : '初始止损价'}</dt>
        <dd>{prices.stopNeedsReview ? '待核对 · 请对照开仓订单' : registeredStop === null ? '未登记' : fmtPrice(registeredStop)}</dd></div>
      {prices.initialStop !== null && prices.recordedStop !== null && prices.recordedStop !== prices.initialStop &&
        <div><dt>记录止损价</dt><dd>{fmtPrice(prices.recordedStop)}</dd></div>}
      {ticks ? <>
        {ticks.registered != null && <div><dt>登记止损距离</dt><dd>{ticks.registered} ticks</dd></div>}
        {ticks.planned != null && <div><dt>计划止损距离</dt><dd>{ticks.planned} ticks</dd></div>}
      </> : <>
        {prices.registeredStopPips != null && <div><dt>登记止损点数</dt><dd>{prices.registeredStopPips} pips</dd></div>}
        {prices.plannedStopPips != null && <div><dt>初始止损点数</dt><dd>{prices.plannedStopPips} pips</dd></div>}
      </>}
      {prices.quoteStopPoints?.registered != null && <div><dt>登记止损点数</dt><dd>{prices.quoteStopPoints.registered} 点</dd></div>}
      {prices.quoteStopPoints?.planned != null && <div><dt>初始止损点数</dt><dd>{prices.quoteStopPoints.planned} 点</dd></div>}
      {prices.brokerStopExit !== null && <div><dt>止损成交价</dt><dd>{fmtPrice(prices.brokerStopExit)}</dd></div>}
      {prices.quoteStopPoints?.actual != null ? <div><dt>实际止损点数</dt><dd>{prices.quoteStopPoints.actual} 点</dd></div>
      : ticks?.actual != null ? <div><dt>实际止损距离</dt><dd>{ticks.actual} ticks</dd></div>
      : prices.actualStopDistance !== null && <div><dt>实际止损价差</dt><dd>{fmtPrice(prices.actualStopDistance)}
        {prices.actualStopPips !== null && ` · ${prices.actualStopPips} pips`}</dd></div>}
      {(trade.status === 'win' || trade.status === 'loss' || trade.status === 'breakeven') && <>
        <div><dt>净盈亏</dt><dd>{formatTradeCashPnl(trade, null, masked)}</dd></div>
        <div><dt>结果</dt><dd>{fmtR(trade.rMultiple)}</dd></div>
      </>}
    </dl>}
    <div className="assistant-evidence-actions">
      <Button variant="bordered" onClick={event => onRepair(event.currentTarget, Boolean(prices.stopNeedsReview))}>
        {prices.stopNeedsReview ? '核对止损价' : '自动补录'}
      </Button>
      <Button variant="bordered" onClick={onOriginal}><ExternalLink size={ICON_SM} aria-hidden />在工作台打开</Button>
      {trade.settlement && <Button variant="bordered" onClick={() => showSettlement(true)}>成交明细</Button>}
      <Button variant="ghost" disabled={scopeDisabled} onClick={onScope}>{isCase ? '仅问此案例' : '仅问这笔交易'}</Button>
    </div>
    {details.length > 0 && <details className="assistant-answer-evidence">
      <DisclosureSummary>查看其余登记字段</DisclosureSummary>
      <dl>{details.map(([field, value]) => <div key={field}><dt>{REVIEW_JOURNAL_FIELD_LABELS[field]}</dt>
        <dd>{masked && cashJournalFields.has(field) ? '••••' : value}</dd></div>)}</dl>
    </details>}
    {settlementOpen && trade.settlement && <TradeSettlementDialog trade={trade} masked={masked} onClose={() => showSettlement(false)} />}
  </div>
}
