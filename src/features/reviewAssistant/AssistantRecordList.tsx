import { BookOpen, ChartCandlestick, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { TRADE_KIND_META, type Trade } from '@/data/trades'
import { ICON_SM } from '@/icons/iconSize'

export function AssistantRecordList({ trades, onEvidence, describe }: {
  trades: Trade[]
  onEvidence(trade: Trade): void
  describe?(trade: Trade): string
}) {
  return <ul className="assistant-record-list">
    {trades.map(trade => {
      const CaseIcon = trade.tradeKind === 'case' ? BookOpen : ChartCandlestick
      const detail = describe?.(trade)
      return <li key={trade.id}>
        <Button size="sm" className={`assistant-record-row${detail ? ' assistant-record-detailed' : ''}`}
          onClick={() => onEvidence(trade)}
          aria-label={`${detail ? '打开交易' : trade.tradeKind === 'case' ? '查看案例证据' : '查看交易证据'} ${trade.ref}`}>
          <CaseIcon size={ICON_SM} aria-hidden />
          <span className="assistant-record-identity">
            <span className="assistant-record-symbol">{trade.symbol}</span>
            {detail && <span className="assistant-record-detail">{detail}</span>}
          </span>
          <span className="assistant-record-meta">{trade.ref} · {TRADE_KIND_META[trade.tradeKind].label}</span>
          <ChevronRight size={ICON_SM} aria-hidden />
        </Button>
      </li>
    })}
  </ul>
}
