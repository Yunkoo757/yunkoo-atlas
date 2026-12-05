import { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DialogSaveButton } from '@/components/ui/DialogSaveButton'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { useBusinessDateAnchor } from '@/hooks/useLocalDateKey'
import { readOandaOpeningOrders, type OandaOpeningOrder } from '@/lib/brokerReconciliation'
import { fmtPrice } from '@/lib/format'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { useStore } from '@/store/useStore'
import { planAutomaticRepair } from './automaticRepair'
import { saveRecordRepairs, type RecordRepairRequest } from './recordRepair'

export function AutomaticRepairDialog({ request, history, onHistory, onClose, returnFocusTo, onManual }: {
  request: RecordRepairRequest
  history: readonly OandaOpeningOrder[]
  onHistory(history: readonly OandaOpeningOrder[]): void
  onClose(): void
  returnFocusTo: HTMLElement | null
  onManual(): void
}) {
  const trades = useStore(state => state.trades)
  const strategies = useStore(state => state.strategies)
  const session = useStore(state => state.librarySession)
  const masked = useStore(state => state.display.privacyMode)
  const { tradingDayStartHour } = useBusinessDateAnchor()
  const chooser = useRef<HTMLInputElement>(null)
  const operation = useRef(false)
  const [busy, setBusy] = useState<'reading' | 'saving' | null>(null)
  const [saved, setSaved] = useState(0)
  const [error, setError] = useState('')
  const [sourceError, setSourceError] = useState('')
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set())
  const result = useMemo(() => planAutomaticRepair({ request, trades, strategies, orders: history, startHour: tradingDayStartHour }),
    [request, trades, strategies, history, tradingDayStartHour])
  const selected = result.previews.filter(item => !excluded.has(item.before.id))
  const sessionValid = session === request.librarySession
  const historyGap = result.pending.find(gap => gap.acceptsOrderHistory)
  const readFile = async (files: File[]) => {
    if (operation.current || !sessionValid || !historyGap || !files.length) return
    if (files.length !== 1) { setSourceError('请选择一份 OANDA 合并 CSV。'); return }
    operation.current = true
    setBusy('reading')
    setSourceError('')
    try {
      const [file] = files
      const orders = readOandaOpeningOrders(await file.text())
      if (!orders.length) throw new Error('报表的订单历史中没有可核对的开仓止损价格。')
      onHistory(orders)
    } catch (cause) {
      setSourceError(userFacingErrorMessage(cause, '无法读取这份 OANDA 合并 CSV。'))
    } finally {
      setBusy(null)
      operation.current = false
    }
  }
  const save = async () => {
    if (operation.current || !sessionValid || !selected.length) return
    operation.current = true
    setBusy('saving')
    setError('')
    try {
      await saveRecordRepairs(selected)
      setSaved(selected.length)
    } catch (cause) {
      setError(userFacingErrorMessage(cause, '自动补录失败，请重新核对预览。'))
    } finally {
      setBusy(null)
      operation.current = false
    }
  }
  return <ModalShell title={saved ? '已自动补录' : '自动补录预览'} size="default"
    description={saved ? undefined : `范围内 ${request.rows.length} 条记录`}
    busy={Boolean(busy)} initialFocusSelector="[data-auto-repair-close]" returnFocusTo={returnFocusTo} onClose={onClose}
    onDropFiles={!saved && historyGap ? files => void readFile(files) : undefined}
    footer={<div className="assistant-preview-footer">
      {error && <InlineStatus tone="error" compact title={error} />}
      <div className="assistant-preview-actions">
        {saved ? <Button variant="primary" onClick={onClose}>完成</Button> : <>
          <Button variant="bordered" data-auto-repair-close="" disabled={Boolean(busy)} onClick={onClose}>关闭</Button>
          {sessionValid && selected.length > 0 && <DialogSaveButton busy={busy === 'saving'} disabled={Boolean(busy)}
            onClick={() => void save()}>{`确认补录 ${selected.length} 条`}</DialogSaveButton>}
        </>}
      </div>
    </div>}>
    {saved ? <InlineStatus tone="success" compact title={`已保存 ${saved} 条记录的补录项。`} />
      : !sessionValid ? <InlineStatus tone="warning" compact title="资料库已切换，请重新打开补录。" />
      : <div className="assistant-preview-body">
        <InlineStatus compact title={result.previews.length > 0 ? `可补录 ${result.previews.length} 条记录`
          : '当前没有可直接补录的字段'} />
        {result.previews.length ? <div className="assistant-auto-list">
          {result.previews.map(item => <section key={item.before.id} className="assistant-preview-field">
            <label className="assistant-check">
              <input type="checkbox" checked={!excluded.has(item.before.id)} disabled={Boolean(busy)}
                onChange={() => setExcluded(previous => {
                  const next = new Set(previous)
                  if (next.has(item.before.id)) next.delete(item.before.id)
                  else next.add(item.before.id)
                  return next
                })} />
              <span>{item.before.ref} · {item.before.symbol}</span>
            </label>
            <dl className="assistant-auto-values">
              {item.changes.map(change => <div key={change.label}>
                <dt>{change.label}</dt>
                <dd>{masked && change.label === '登记仓位' ? '••••' : `${change.before} → ${change.after}`}</dd>
              </div>)}
            </dl>
            <p className="assistant-meta">{[...new Set(item.changes.map(change => change.source))].filter(Boolean).join(' · ')}
              {item.changesReview && ' · 保存后回到待复盘'}</p>
          </section>)}
        </div> : null}
        {result.stops.length > 0 && <details className="assistant-answer-evidence"
          open={result.stops.length === 1 && !result.previews.length ? true : undefined}>
          <DisclosureSummary>止损核对 <span>{result.stops.length} 笔</span></DisclosureSummary>
          <table className="assistant-auto-stops" aria-label="初始止损与实际成交">
            <thead><tr><th scope="col">交易</th><th scope="col">初始止损</th><th scope="col">实际止损成交</th></tr></thead>
            <tbody>{result.stops.map(stop => <tr key={stop.ref}>
              <th scope="row">{stop.ref}</th>
              <td>{stop.plannedDistance !== null && stop.unit ? <>{stop.plannedDistance} {stop.unit}
                {(stop.proposed ?? stop.initial) !== null && !stop.needsEvidence &&
                  <small className="assistant-auto-evidence-price">{fmtPrice((stop.proposed ?? stop.initial)!)}</small>}</>
                : stop.proposed !== null ? <>{fmtPrice(stop.proposed)} <small>拟补录</small></>
                : stop.needsEvidence || stop.initial === null ? <small>待补证据</small> : fmtPrice(stop.initial)}</td>
              <td>{stop.actualDistance !== null && stop.actual !== null && stop.unit ? <>{stop.actualDistance} {stop.unit}
                <small className="assistant-auto-evidence-price">{fmtPrice(stop.actual)}</small></>
                : stop.actual !== null ? fmtPrice(stop.actual)
                : <small>{stop.hasClose ? '无止损成交记录' : '无成交明细'}</small>}</td>
            </tr>)}</tbody>
          </table>
        </details>}
        {result.pending.length > 0 && <details className="assistant-answer-evidence" open={sourceError ? true : undefined}>
          <DisclosureSummary>待补证据</DisclosureSummary>
          <div className="assistant-auto-gaps">
            {result.pending.map(gap => <section key={gap.field + ':' + gap.detail}>
              <h3>{gap.field}</h3>
              <p className="assistant-meta">{gap.detail}</p>
              <p className="assistant-meta">{gap.refs.join('、')}</p>
              {gap === historyGap && <div className="assistant-auto-source">
                <input ref={chooser} type="file" accept=".csv,text/csv" hidden onChange={event => {
                  const files = Array.from(event.target.files ?? [])
                  event.target.value = ''
                  void readFile(files)
                }} />
                <Button variant="bordered" size="sm" disabled={Boolean(busy)} onClick={() => chooser.current?.click()}>
                  {busy === 'reading' ? '正在读取报表' : '补充 OANDA 合并 CSV'}
                </Button>
                {sourceError && <InlineStatus compact tone="error" title={sourceError} />}
              </div>}
            </section>)}
            <Button size="sm" variant="ghost" onClick={onManual}>打开记录编辑</Button>
          </div>
        </details>}
      </div>}
  </ModalShell>
}
