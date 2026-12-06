import { useMemo, useRef, useState } from 'react'
import { FileSpreadsheet } from 'lucide-react'
import { SymbolIcon } from '@/components/SymbolIcon'
import { Button } from '@/components/ui/Button'
import { DialogSaveButton } from '@/components/ui/DialogSaveButton'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { SelectionBox } from '@/components/ui/SelectionBox'
import { useBusinessDateAnchor } from '@/hooks/useLocalDateKey'
import { ICON_LG } from '@/icons/iconSize'
import { readOandaOpeningOrders, type OandaOpeningOrder } from '@/lib/brokerReconciliation'
import { fmtPrice } from '@/lib/format'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { useStore } from '@/store/useStore'
import { planAutomaticRepair } from './automaticRepair'
import { RepairChangeTable } from './RepairChangeTable'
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
  const symbolIcons = useStore(state => state.symbolIcons)
  const { tradingDayStartHour } = useBusinessDateAnchor()
  const chooser = useRef<HTMLInputElement>(null)
  const operation = useRef(false)
  const [busy, setBusy] = useState<'reading' | 'saving' | null>(null)
  const [saved, setSaved] = useState(0)
  const [error, setError] = useState('')
  const [sourceError, setSourceError] = useState('')
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set())
  const result = useMemo(() => planAutomaticRepair({
    request, trades, strategies, orders: history, startHour: tradingDayStartHour, trustedOpeningOnly: request.trustedOpeningOnly,
  }),
    [request, trades, strategies, history, tradingDayStartHour])
  const selected = result.previews.filter(item => !excluded.has(item.before.id))
  const sessionValid = session === request.librarySession
  const historyGaps = result.pending.filter(gap => gap.acceptsOrderHistory)
  const canUpload = historyGaps.length > 0
  const remainingGaps = result.pending.filter(gap => !gap.acceptsOrderHistory)
  const correctingStop = request.intent?.field === 'initialStop'
  const readFile = async (files: File[]) => {
    if (operation.current || !sessionValid || !canUpload || !files.length) return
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
  return <ModalShell title={correctingStop ? (saved ? '止损价已修正' : '止损价修正预览') : (saved ? '已自动补录' : '自动补录预览')} size="default"
    description={saved ? undefined : `范围内 ${request.rows.length} 条记录`}
    busy={Boolean(busy)} initialFocusSelector="[data-auto-repair-close]" returnFocusTo={returnFocusTo} onClose={onClose}
    onDropFiles={!saved && canUpload ? files => void readFile(files) : undefined}
    footer={<div className="assistant-preview-footer">
      {error && <InlineStatus tone="error" compact title={error} />}
      <div className="assistant-preview-actions">
        {saved ? <Button variant="primary" onClick={onClose}>完成</Button> : <>
          <Button variant="bordered" data-auto-repair-close="" disabled={Boolean(busy)} onClick={onClose}>关闭</Button>
          {sessionValid && selected.length > 0 && <DialogSaveButton busy={busy === 'saving'} disabled={Boolean(busy)}
            onClick={() => void save()}>{correctingStop ? `确认保存 ${selected.length} 笔` : `确认补录 ${selected.length} 条`}</DialogSaveButton>}
        </>}
      </div>
    </div>}>
    {saved ? <InlineStatus tone="success" compact title={correctingStop ? `已修正 ${saved} 笔交易的止损价。` : `已保存 ${saved} 条记录的补录项。`} />
      : !sessionValid ? <InlineStatus tone="warning" compact title="资料库已切换，请重新打开补录。" />
      : <div className="assistant-preview-body">
        {!canUpload && (!correctingStop || !result.previews.length) && <InlineStatus compact title={result.previews.length > 0
          ? `可补录 ${result.previews.length} 条记录`
          : correctingStop ? '当前没有可确认的止损价修正' : '当前没有可直接补录的字段'} />}
        {result.previews.length ? <div className="assistant-auto-list">
          {result.previews.map(item => <section key={item.before.id} className="assistant-repair-record">
            <header className="assistant-repair-record-head">
              <SelectionBox alwaysVisible checked={!excluded.has(item.before.id)} disabled={Boolean(busy)}
                label={item.before.ref + ' · ' + item.before.symbol} onToggle={() => setExcluded(previous => {
                  const next = new Set(previous)
                  if (next.has(item.before.id)) next.delete(item.before.id)
                  else next.add(item.before.id)
                  return next
                })} />
              <SymbolIcon symbol={item.before.symbol} overrides={symbolIcons} size={ICON_LG} />
              <h3>{item.before.ref} <span>{item.before.symbol}</span></h3>
            </header>
            <RepairChangeTable label={item.before.ref + ' 变更'} changes={item.changes} masked={masked} />
            <p className="assistant-repair-origin">{[...new Set(item.changes.map(change => change.source))].filter(Boolean).join(' · ')}
              {item.changesReview && <span>保存后回到待复盘</span>}</p>
          </section>)}
        </div> : null}
        {canUpload && <section className="assistant-repair-upload" aria-labelledby="assistant-repair-upload-title">
          <header>
            <FileSpreadsheet size={ICON_LG} aria-hidden />
            <h3 id="assistant-repair-upload-title">待核对的开仓订单</h3>
          </header>
          <ul className="assistant-repair-upload-gaps">
            {historyGaps.map(gap => <li key={gap.field + ':' + gap.detail}>
              <strong>{gap.refs.join('、')}</strong>
              <span>{gap.detail}</span>
            </li>)}
          </ul>
          <div className="assistant-repair-upload-actions">
            <input ref={chooser} type="file" accept=".csv,text/csv" hidden onChange={event => {
              const files = Array.from(event.target.files ?? [])
              event.target.value = ''
              void readFile(files)
            }} />
            <Button variant="bordered" size="sm" disabled={Boolean(busy)} onClick={() => chooser.current?.click()}>
              {busy === 'reading' ? '正在读取报表' : '补充 OANDA 合并 CSV'}
            </Button>
          {remainingGaps.length === 0 &&
              <Button size="sm" variant="ghost" onClick={onManual}>打开记录编辑</Button>}
          </div>
          {sourceError && <InlineStatus compact tone="error" title={sourceError} />}
        </section>}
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
        {remainingGaps.length > 0 && <details className="assistant-answer-evidence"
          open={correctingStop && !canUpload && !result.previews.length ? true : undefined}>
          <DisclosureSummary>{correctingStop ? '待核对' : '待补证据'}</DisclosureSummary>
          <div className="assistant-auto-gaps">
            {remainingGaps.map(gap => <section key={gap.field + ':' + gap.detail}>
              <h3>{gap.field}</h3>
              <p className="assistant-meta">{gap.detail}</p>
              <p className="assistant-meta">{gap.refs.join('、')}</p>
            </section>)}
            <Button size="sm" variant="ghost" onClick={onManual}>打开记录编辑</Button>
          </div>
        </details>}
      </div>}
  </ModalShell>
}
