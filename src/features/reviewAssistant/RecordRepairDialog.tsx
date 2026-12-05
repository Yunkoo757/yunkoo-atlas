import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DialogSaveButton } from '@/components/ui/DialogSaveButton'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { Select } from '@/components/ui/Select'
import type { Trade } from '@/data/trades'
import { fmtPrice } from '@/lib/format'
import { usesBtcQuotePoints } from '@/lib/stopDistance'
import { normalizeSession, SESSION_PRESETS } from '@/lib/tradeView'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { useStore } from '@/store/useStore'
import { REVIEW_GAP_LABELS } from './contracts'
import { tradePriceEvidence } from './priceEvidence'
import {
  currentRepairGaps, planRecordRepair, saveRecordRepair, suggestedRepairField,
  type RecordRepairPreview, type RecordRepairRequest,
} from './recordRepair'
import { RECORD_REPAIR_LABELS, type RecordRepairField } from './recordRepairIntent'

function allowedFields(trade?: Trade) {
  return (Object.keys(RECORD_REPAIR_LABELS) as RecordRepairField[]).filter(field =>
    field !== 'initialStop' || (trade?.tradeKind !== 'case' && trade?.status !== 'missed'))
}

export function RecordRepairDialog({ request, returnFocusTo, onClose, onOriginal }: {
  request: RecordRepairRequest
  returnFocusTo?: HTMLElement | null
  onClose(): void
  onOriginal(trade: Trade): void
}) {
  const trades = useStore(state => state.trades)
  const strategies = useStore(state => state.strategies)
  const librarySession = useStore(state => state.librarySession)
  const masked = useStore(state => state.display.privacyMode)
  const tradeById = new Map(trades.filter(trade => !trade.deletedAt).map(trade => [trade.id, trade]))
  const candidates = request.rows.flatMap(row => tradeById.has(row.id) ? [tradeById.get(row.id)!] : [])
  const initial = candidates[0]
  const [tradeId, setTradeId] = useState(initial?.id ?? '')
  const trade = candidates.find(item => item.id === tradeId)
  const fields = allowedFields(trade)
  const [field, setField] = useState<RecordRepairField>(() => {
    const requested = request.intent?.field
    return requested && fields.includes(requested) ? requested : suggestedRepairField(initial ? currentRepairGaps(initial, trades) : [])
  })
  const [input, setInput] = useState(() => {
    if (request.intent?.field !== field || !request.intent.value) return ''
    if (field === 'session') return normalizeSession(request.intent.value) ?? ''
    if (field === 'strategy') return strategies.find(item => item.id === request.intent?.value || item.name === request.intent?.value)?.id ?? ''
    return request.intent.value
  })
  const [preview, setPreview] = useState<RecordRepairPreview | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const fieldId = useId()
  const errorId = useId()
  const formId = useId()
  const chosenLabel = RECORD_REPAIR_LABELS[field]
  const gaps = trade ? currentRepairGaps(trade, trades) : []
  const unavailable = !trade || librarySession !== request.librarySession
  const prices = trade && field === 'initialStop' ? tradePriceEvidence(trade) : null
  const edit = (next: RecordRepairField) => {
    setField(next)
    setInput('')
    setPreview(null)
    setSaved(false)
    setError('')
  }
  const selectTrade = (id: string) => {
    setTradeId(id)
    const next = tradeById.get(id)
    edit(suggestedRepairField(next ? currentRepairGaps(next, trades) : []))
  }
  const showPreview = () => {
    if (!trade || unavailable) return
    setError('')
    try {
      setPreview(planRecordRepair(trade, librarySession, field, input, strategies))
    } catch (cause) {
      setError(userFacingErrorMessage(cause, '无法生成改动预览。'))
      document.getElementById(fieldId)?.focus()
    }
  }
  const save = async () => {
    if (!preview || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      await saveRecordRepair(preview)
      setSaved(true)
    } catch (cause) {
      setError(userFacingErrorMessage(cause, '保存失败，请重新核对。'))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  const selectOptions = field === 'session'
    ? SESSION_PRESETS.map(preset => ({ value: preset.value, label: preset.label }))
    : strategies.map(strategy => ({ value: strategy.id, label: strategy.name }))
  if ((field === 'session' || field === 'strategy') && input && !selectOptions.some(option => option.value === input)) {
    selectOptions.push({ value: input, label: input })
  }
  return <ModalShell title={saved ? '已保存改动' : preview ? '预览记录改动' : '补录与修正'} size="default"
    description={trade ? `${trade.ref} · ${trade.symbol}` : undefined}
    initialFocusSelector={preview ? '[data-record-repair-back]' : undefined}
    busy={busy} returnFocusTo={returnFocusTo ?? undefined} onClose={onClose}
    footer={<div className="assistant-preview-footer">
      {preview && error && <InlineStatus tone="error" compact title={error} />}
      <div className="assistant-preview-actions">
        {saved ? <>
          <Button variant="bordered" onClick={() => edit(field)}>继续补录</Button>
          <Button variant="primary" onClick={onClose}>完成</Button>
        </> : preview ? <>
          <Button variant="bordered" data-record-repair-back="" disabled={busy} onClick={() => { setPreview(null); setError('') }}>返回填写</Button>
          <DialogSaveButton busy={busy} onClick={() => void save()}>确认保存</DialogSaveButton>
        </> : <>
          <Button variant="bordered" onClick={onClose}>取消</Button>
          <Button variant="primary" type="submit" form={formId} disabled={unavailable || !input.trim()}>预览改动</Button>
        </>}
      </div>
    </div>}>
    {saved ? <InlineStatus tone="success" compact title={`${trade?.ref ?? preview?.before.ref} 的${chosenLabel}已保存。`} />
      : preview ? <div className="assistant-preview-body">
        {preview.noteAddition && <section className="assistant-preview-field">
          <h3>追加到复盘正文末尾</h3>
          <p className="assistant-preview-addition assistant-repair-note">{preview.noteAddition}</p>
        </section>}
        {preview.changes.map(change => <section className="assistant-preview-field" key={change.label}>
          <h3>{change.label}</h3>
          <dl className="assistant-facts">
            <div><dt>原值</dt><dd>{masked && change.label === '登记仓位' ? '••••' : change.before}</dd></div>
            <div><dt>保存后</dt><dd>{masked && change.label === '登记仓位' ? '••••' : change.after}</dd></div>
          </dl>
        </section>)}
        {preview.changesReview && <InlineStatus compact title="确认后，这条记录将回到待复盘。" />}
      </div> : unavailable ? <InlineStatus tone="warning" compact title="记录已移动或资料库已切换，请重新打开补录。" />
        : <form id={formId} className="assistant-repair-form" onSubmit={event => { event.preventDefault(); showPreview() }}>
          {candidates.length > 1 && <Select ariaLabel="补录记录" value={tradeId}
            options={candidates.map(item => ({ value: item.id, label: `${item.ref} · ${item.symbol}` }))}
            onValueChange={selectTrade} />}
          {gaps.length > 0 && <p className="assistant-meta">{gaps.map(gap => REVIEW_GAP_LABELS[gap]).join(' · ')}</p>}
          <Select ariaLabel="补录字段" value={field}
            options={fields.map(option => ({ value: option, label: RECORD_REPAIR_LABELS[option] }))}
            onValueChange={next => edit(next as RecordRepairField)} />
          {prices && <p className="assistant-meta">按原计划填写初始止损价。
            {prices.brokerStopExit !== null && ` 券商止损成交价 ${fmtPrice(prices.brokerStopExit)} 可用来核对执行。`}</p>}
          {field === 'stopPips' && <p className="assistant-meta">
            {trade && usesBtcQuotePoints(trade.settlement?.symbol ?? trade.symbol) ? 'BTC 报价每变动 1 为 1 点。' : '填写日志登记的 pips 数值。'}
          </p>}
          {field === 'note' ? <label htmlFor={fieldId}>
            <span>追加正文</span>
            <textarea id={fieldId} rows={4} maxLength={2400} value={input} aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined} placeholder="写下当时的判断或现在复盘的发现"
              onChange={event => { setInput(event.target.value); setError('') }} />
          </label> : field === 'strategy' || field === 'session'
            ? <Select ariaLabel={chosenLabel} value={input} options={selectOptions}
              ariaInvalid={Boolean(error)} ariaDescribedBy={error ? errorId : undefined}
              onValueChange={next => {setInput(next); setError('')}} />
            : <label htmlFor={fieldId}>
              <span>{chosenLabel}</span>
              <input id={fieldId} inputMode={field === 'timeframe' ? 'text' : 'decimal'} value={input}
                maxLength={field === 'timeframe' ? 20 : undefined}
                aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
                onChange={event => { setInput(event.target.value); setError('') }} />
            </label>}
          {error && <div id={errorId}><InlineStatus tone="error" compact title={error} /></div>}
          {gaps.some(gap => gap === 'missingOpenTime' || gap === 'missingCloseTime' || gap === 'pendingResult') &&
            <Button size="sm" variant="ghost" onClick={() => trade && onOriginal(trade)}>在交易详情核对成交时间与结果</Button>}
        </form>}
  </ModalShell>
}
