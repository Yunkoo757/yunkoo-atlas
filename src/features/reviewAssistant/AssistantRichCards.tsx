import { useRef, useState } from 'react'
import { BarChart3, CheckCircle2, ExternalLink, ListChecks, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { SelectionBox } from '@/components/ui/SelectionBox'
import { ICON_SM } from '@/icons/iconSize'
import { fmtMoney, fmtR } from '@/lib/format'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import type {
  AssistantMetricChart,
} from './agentContracts'
import { agentReviewWriteBlocked, MANUAL_REVIEW_MESSAGE, type AgentActionPlan, type AgentExecutionReceipt } from './agentActionPlan'

export function AssistantMetricChartCard({ chart, masked }: {
  chart: AssistantMetricChart
  masked: boolean
}) {
  const maxAbs = Math.max(
    1,
    ...chart.items.map(item => Math.abs(item.netUsd ?? item.averageR ?? item.winRate ?? 0)),
  )
  return (
    <section className="assistant-rich-card" aria-label={chart.title}>
      <header className="assistant-rich-card-head">
        <h4><BarChart3 size={ICON_SM} aria-hidden />{chart.title}</h4>
      </header>
      <ul className="assistant-metric-bars">
        {chart.items.map(item => {
          const basis = item.netUsd ?? item.averageR ?? item.winRate ?? 0
          const ratio = Math.min(100, Math.max(8, Math.round((Math.abs(basis) / maxAbs) * 100)))
          const tone = basis > 0 ? 'pos' : basis < 0 ? 'neg' : 'neutral'
          return (
            <li key={item.label} className="assistant-metric-bar-row">
              <div className="assistant-metric-bar-meta">
                <span className="assistant-metric-bar-label">{item.label} <small>{item.count} 笔</small></span>
                <span className="assistant-metric-bar-values">
                  {item.winRate !== null && <span>{item.winRate}%</span>}
                  {item.averageR !== null && <span>{fmtR(item.averageR)}</span>}
                  {item.netUsd !== null && <strong data-tone={tone}>{fmtMoney(item.netUsd, 'USD', masked)}</strong>}
                </span>
              </div>
              <div className="assistant-metric-bar-track" aria-hidden>
                <span className={`assistant-metric-bar-fill is-${tone}`} style={{ inlineSize: `${ratio}%` }} />
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function AssistantActionPlanCard({
  plan,
  receipt,
  busy,
  onExecute,
  onUndo,
  onNavigateTrade,
  onNavigateQuickNotes,
}: {
  plan: AgentActionPlan
  receipt?: AgentExecutionReceipt
  busy: boolean
  onExecute(selectedIds: string[]): Promise<void>
  onUndo(receipt: AgentExecutionReceipt): Promise<void>
  onNavigateTrade?(tradeId: string): void
  onNavigateQuickNotes?(noteId: string): void
}) {
  const permitted = plan.items.filter(item => !agentReviewWriteBlocked(item.payload))
  const [checkedIds, setCheckedIds] = useState<string[]>(() => permitted.filter(item =>
    item.payload.kind !== 'move_to_trash' && item.payload.kind !== 'delete_tag',
  ).map(item => item.id))
  const executableIds = permitted.filter(item => checkedIds.includes(item.id)).map(item => item.id)
  const blockedCount = plan.items.length - permitted.length
  const [localBusy, setLocalBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)

  const toggleItem = (id: string) => {
    setCheckedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  }

  const handleRun = async () => {
    if (running.current || busy || !executableIds.length) return
    running.current = true
    setLocalBusy(true)
    setError('')
    try {
      await onExecute(executableIds)
    } catch (err) {
      setError(userFacingErrorMessage(err, '执行计划失败，请检查后重试。'))
    } finally {
      running.current = false
      setLocalBusy(false)
    }
  }

  const handleUndo = async () => {
    if (running.current || busy || !receipt) return
    running.current = true
    setLocalBusy(true)
    setError('')
    try {
      await onUndo(receipt)
    } catch (err) {
      setError(userFacingErrorMessage(err, '撤销失败，请手动检查相关记录。'))
    } finally {
      running.current = false
      setLocalBusy(false)
    }
  }

  const disabled = busy || localBusy

  if (receipt) {
    const canUndo = Boolean(receipt.rollback && !receipt.rollback.hasTagRename && !receipt.undone)
    return (
      <section className="assistant-rich-card assistant-action-plan" aria-label="执行结果回执">
        <header className="assistant-plan-header">
          <h4>
            {receipt.undone
              ? <RotateCcw size={ICON_SM} aria-hidden />
              : <CheckCircle2 size={ICON_SM} className="assistant-plan-ok-icon" aria-hidden />}
            {receipt.undone
              ? '已撤销本次批次'
              : receipt.autoExecuted
                ? `已自动执行 ${receipt.executedCount} 项轻量操作`
                : `已执行 ${receipt.executedCount} 项操作`}
          </h4>
          {receipt.autoExecuted && !receipt.undone && (
            <span className="assistant-plan-badge">轻量自动</span>
          )}
        </header>
        {receipt.summaryLines.length > 0 && (
          <ul className="assistant-plan-summary-list">
            {receipt.summaryLines.map((line, index) => <li key={index}>{line}</li>)}
          </ul>
        )}
        {error && <InlineStatus tone="error" compact title={error} />}
        {(!receipt.undone && (canUndo || receipt.createdTradeIds.length > 0 || receipt.createdQuickNoteIds.length > 0)) && (
          <footer className="assistant-plan-footer">
            {receipt.createdTradeIds.length > 0 && onNavigateTrade && (
              <Button size="sm" variant="bordered" disabled={disabled} onClick={() => onNavigateTrade(receipt.createdTradeIds[0])}>
                <ExternalLink size={ICON_SM} aria-hidden />查看新建记录
              </Button>
            )}
            {receipt.createdQuickNoteIds.length > 0 && onNavigateQuickNotes && (
              <Button size="sm" variant="bordered" disabled={disabled} onClick={() => onNavigateQuickNotes(receipt.createdQuickNoteIds[0])}>
                <ExternalLink size={ICON_SM} aria-hidden />打开随记
              </Button>
            )}
            {canUndo && (
              <Button size="sm" variant="bordered" disabled={disabled} onClick={() => void handleUndo()}>
                <RotateCcw size={ICON_SM} aria-hidden />{localBusy ? '撤销中…' : '一键整批撤销'}
              </Button>
            )}
          </footer>
        )}
      </section>
    )
  }

  const l2Count = permitted.filter(item => item.risk === 'L2').length
  const compactCollapse = plan.items.length > 2

  return (
    <section className="assistant-rich-card assistant-action-plan" aria-label="Agent 执行计划">
      <header className="assistant-plan-header">
        <h4>
          <ListChecks size={ICON_SM} aria-hidden />
          执行计划（{plan.items.length} 项）
        </h4>
        <span className="assistant-meta">
          {blockedCount ? `${blockedCount} 项已拦截` : l2Count > 0 ? `含 ${l2Count} 项需确认` : '均为轻量可逆操作'}
        </span>
      </header>
      <ul className="assistant-plan-list">
        {plan.items.map(item => {
          const blocked = agentReviewWriteBlocked(item.payload)
          const checked = executableIds.includes(item.id)
          const isTrash = item.payload.kind === 'move_to_trash'
          const riskLabel = blocked ? '由你手动填写' : isTrash ? '移入回收站' : item.risk === 'L1' ? '轻量可逆' : '需确认'
          const diffBody = item.diffs.length > 0 ? (
            <dl className="assistant-plan-diffs">
              {item.diffs.map((diff, idx) => (
                <div key={idx}>
                  <dt>{diff.label}</dt>
                  <dd>
                    {diff.before ? <><span className="assistant-plan-before">{diff.before}</span> → </> : null}
                    <span className="assistant-plan-after">{diff.after}</span>
                  </dd>
                </div>
              ))}
            </dl>
          ) : null

          return (
            <li key={item.id} className="assistant-plan-item">
              <header className="assistant-plan-item-head">
                <SelectionBox
                  checked={checked}
                  disabled={disabled || blocked}
                  label={item.title}
                  alwaysVisible
                  onToggle={() => toggleItem(item.id)}
                />
                <span className="assistant-plan-item-title">{item.title}</span>
                <span className="assistant-plan-badge" data-risk={isTrash ? 'trash' : item.risk}>
                  {riskLabel}
                </span>
              </header>
              {!blocked && <p className="assistant-plan-item-summary">{item.summary}</p>}
              {!blocked && diffBody && (compactCollapse || item.diffs.length > 2 ? (
                <details className="assistant-plan-details">
                  <DisclosureSummary>查看 {item.diffs.length} 项变更明细</DisclosureSummary>
                  {diffBody}
                </details>
              ) : diffBody)}
            </li>
          )
        })}
      </ul>
      {error && <InlineStatus tone="error" compact title={error} />}
      {blockedCount > 0 && <InlineStatus tone="info" compact title={MANUAL_REVIEW_MESSAGE} />}
      {permitted.length > 0 && <footer className="assistant-plan-footer">
        <span className="assistant-meta">{permitted.some(item => item.payload.kind === 'rename_tag' && executableIds.includes(item.id))
          ? '含全局标签合并，执行后需到标签库核对' : '支持执行后整批撤销'}</span>
        <Button
          size="sm"
          variant="primary"
          disabled={disabled || executableIds.length === 0}
          onClick={() => void handleRun()}
        >
          {localBusy ? '正在执行…' : `执行已选 ${executableIds.length} 项`}
        </Button>
      </footer>}
    </section>
  )
}
