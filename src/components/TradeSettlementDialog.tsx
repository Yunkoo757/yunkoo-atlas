import { useId, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, Hash, Shield, Target } from 'lucide-react'
import type { Trade } from '@/data/trades'
import { Button } from '@/components/ui/Button'
import { ModalShell } from '@/components/ui/ModalShell'
import { fmtFullDateTime, fmtMoney, fmtPrice } from '@/lib/format'
import { tradeExecutionLabel } from '@/lib/tradeSettlement'
import { ICON_SM } from '@/icons/iconSize'
import './TradeSettlementDialog.css'

export function TradeSettlementDialog({ trade, masked, onClose }: { trade: Trade; masked: boolean; onClose: () => void }) {
  const [showIds, setShowIds] = useState(false)
  const tableId = useId()
  const settlement = trade.settlement
  if (!settlement) return null
  const money = (amount: number | null, unsigned = false) => {
    if (amount === null) return '—'
    const formatted = fmtMoney(amount, settlement.currency, masked)
    return unsigned && amount >= 0 ? formatted.replace(/^\+/, '') : formatted
  }
  const currentNet = trade.pnl
  const openCount = settlement.executions.filter(fill => fill.kind === 'open').length
  const closeCount = settlement.executions.length - openCount
  const netTone = masked ? '' : settlement.net > 0 ? 'is-profit' : settlement.net < 0 ? 'is-loss' : ''
  const financing = settlement.financing ?? null
  return (
    <ModalShell title="成交明细" description={`${settlement.symbol} · ${trade.ref} · ${settlement.source === 'oanda' ? 'OANDA' : 'cTrader'}`}
      onClose={onClose} size="wide" footer={<Button variant="bordered" size="lg" onClick={onClose}>关闭</Button>}>
      <div className="trade-settlement">
        <div className="trade-settlement-summary">
          <dl className="trade-settlement-net">
            <dt>券商净盈亏</dt>
            <dd className={netTone}>{money(settlement.net)}</dd>
          </dl>
          <dl className="trade-settlement-costs">
            {settlement.gross !== null && <div><dt>扣费前盈亏</dt><dd>{money(settlement.gross)}</dd></div>}
            <div className="trade-settlement-fee">
              <dt>开平仓佣金</dt>
              <dd>{settlement.commission === null ? '未提供' : money(settlement.commission, true)}</dd>
            </div>
            {financing !== null && <div><dt>融资／隔夜利息</dt><dd>{money(financing)}</dd></div>}
          </dl>
        </div>
        {currentNet !== null && (currentNet !== settlement.net || trade.cashCurrency !== settlement.currency) &&
          <p className="trade-settlement-note">Atlas 已记 {fmtMoney(currentNet, trade.cashCurrency ?? null, masked)}。可在周期复盘核对差异。</p>}
        {settlement.executions.length > 0 ? (
          <section className="trade-settlement-fills" aria-label="开平仓记录">
            <header className="trade-settlement-heading">
              <div>
                <h3>开平仓记录</h3>
                <span>{openCount} 次开仓 · {closeCount} 次平仓</span>
              </div>
              <Button type="button" variant="ghost" size="sm" aria-controls={tableId} aria-expanded={showIds}
                onClick={() => setShowIds(visible => !visible)}>
                <Hash size={ICON_SM} aria-hidden />{showIds ? '隐藏编号' : '显示编号'}
              </Button>
            </header>
            <div className="trade-settlement-table-frame">
              <table id={tableId} className="trade-settlement-table" aria-label="逐笔成交">
                <thead><tr><th scope="col">动作</th><th scope="col">成交时间</th><th scope="col">数量</th><th scope="col">成交价</th><th scope="col">佣金</th></tr></thead>
                <tbody>{settlement.executions.map(fill => {
                  const action = tradeExecutionLabel(fill)
                  const ActionIcon = fill.kind === 'open' ? ArrowDownLeft : action === '止盈' ? Target : action === '止损' ? Shield : ArrowUpRight
                  return (
                    <tr key={fill.kind + ':' + fill.id}>
                      <th scope="row">
                        <span className="trade-settlement-action" data-kind={fill.kind}>
                          <ActionIcon size={ICON_SM} aria-hidden />{action === '止损' ? '止损成交' : action}
                        </span>
                        {fill.attachedStopPrice !== undefined && <small className="trade-settlement-id">
                          开仓止损价 {fmtPrice(fill.attachedStopPrice)}
                        </small>}
                        {showIds && <small className="trade-settlement-id">{fill.id}</small>}
                      </th>
                      <td><time dateTime={fill.at}>{fmtFullDateTime(fill.at, 'second')}</time></td>
                      <td>{fill.quantity}</td><td>{fmtPrice(fill.price)}</td>
                      <td>{money(fill.commission, true)}</td>
                    </tr>
                  )
                })}</tbody>
              </table>
            </div>
          </section>
        ) : trade.closedAt && (
          <p className="trade-settlement-note">Atlas 平仓时间 <time dateTime={trade.closedAt}>{fmtFullDateTime(trade.closedAt, 'second')}</time></p>
        )}
      </div>
    </ModalShell>
  )
}
