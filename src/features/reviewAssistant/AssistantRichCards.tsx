import { useRef, useState } from 'react'
import { BarChart3, BookmarkPlus, CheckCircle2, ExternalLink, FileEdit, Filter, ListChecks, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { DialogSaveButton } from '@/components/ui/DialogSaveButton'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { ICON_SM } from '@/icons/iconSize'
import { fmtMoney, fmtR } from '@/lib/format'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { flushPersistNow } from '@/storage/persist'
import { useStore } from '@/store/useStore'
import type {
  AssistantMetricChart, AssistantNoteDraftProposal, AssistantWorkbenchProposal,
} from './agentContracts'
import type { AgentActionPlan, AgentExecutionReceipt } from './agentActionPlan'
import { RECORD_ACTION_SAVED } from './contracts'

function markdownToSimpleHtml(markdown: string): string {
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const inline = (s: string) => escape(s).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  const blocks = markdown.trim().split(/\n\s*\n/).filter(Boolean)
  return blocks.map(block => {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean)
    if (lines.length === 1 && /^#{1,3}\s+/.test(lines[0])) {
      return `<h3>${inline(lines[0].replace(/^#{1,3}\s+/, ''))}</h3>`
    }
    if (lines.every(l => /^[-*•]\s+/.test(l))) {
      return `<ul>${lines.map(l => `<li>${inline(l.replace(/^[-*•]\s+/, ''))}</li>`).join('')}</ul>`
    }
    if (lines.every(l => /^\d+[.、)]\s*/.test(l))) {
      return `<ol>${lines.map(l => `<li>${inline(l.replace(/^\d+[.、)]\s*/, ''))}</li>`).join('')}</ol>`
    }
    return `<p>${lines.map(inline).join('<br>')}</p>`
  }).join('\n')
}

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

export function AssistantWorkbenchCard({ proposal, onApply }: {
  proposal: AssistantWorkbenchProposal
  onApply(proposal: AssistantWorkbenchProposal): void
}) {
  return (
    <div className="assistant-draft-entry">
      <h4>
        <Filter size={ICON_SM} aria-hidden />
        {proposal.label}（{proposal.matchedCount} 条）
      </h4>
      <Button size="sm" variant="bordered" onClick={() => onApply(proposal)}>
        <ExternalLink size={ICON_SM} aria-hidden />在工作台打开
      </Button>
    </div>
  )
}

export function AssistantNoteDraftCard({ draft, onOpen }: {
  draft: AssistantNoteDraftProposal
  onOpen(draft: AssistantNoteDraftProposal): void
}) {
  return (
    <div className="assistant-draft-entry">
      <h4>
        {draft.kind === 'review-case' ? <BookmarkPlus size={ICON_SM} aria-hidden /> : <FileEdit size={ICON_SM} aria-hidden />}
        {draft.kind === 'review-case' ? `案例草稿 · ${draft.tradeRef}` : `复盘正文初稿 · ${draft.tradeRef}`}
      </h4>
      <Button size="sm" variant="primary" onClick={() => onOpen(draft)}>
        预览并写入
      </Button>
    </div>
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
  onNavigateQuickNotes?(): void
}) {
  const [checkedIds, setCheckedIds] = useState<string[]>(() => plan.items.map(item => item.id))
  const [localBusy, setLocalBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)

  const toggleItem = (id: string) => {
    setCheckedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  }

  const handleRun = async () => {
    if (running.current || busy || !checkedIds.length) return
    running.current = true
    setLocalBusy(true)
    setError('')
    try {
      await onExecute(checkedIds)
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
              <Button size="sm" variant="bordered" disabled={disabled} onClick={onNavigateQuickNotes}>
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

  const l2Count = plan.items.filter(item => item.risk === 'L2').length
  const compactCollapse = plan.items.length > 2

  return (
    <section className="assistant-rich-card assistant-action-plan" aria-label="Agent 执行计划">
      <header className="assistant-plan-header">
        <h4>
          <ListChecks size={ICON_SM} aria-hidden />
          执行计划（{plan.items.length} 项）
        </h4>
        <span className="assistant-meta">
          {l2Count > 0 ? `含 ${l2Count} 项需确认` : '均为轻量可逆操作'}
        </span>
      </header>
      <ul className="assistant-plan-list">
        {plan.items.map(item => {
          const checked = checkedIds.includes(item.id)
          const isTrash = item.payload.kind === 'move_to_trash'
          const riskLabel = isTrash ? '移入回收站' : item.risk === 'L1' ? '轻量可逆' : '需确认'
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
              <label className="assistant-plan-item-head">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggleItem(item.id)}
                />
                <span className="assistant-plan-item-title">{item.title}</span>
                <span className="assistant-plan-badge" data-risk={isTrash ? 'trash' : item.risk}>
                  {riskLabel}
                </span>
              </label>
              <p className="assistant-plan-item-summary">{item.summary}</p>
              {diffBody && (compactCollapse || item.diffs.length > 2 ? (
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
      <footer className="assistant-plan-footer">
        <span className="assistant-meta">支持执行后整批撤销</span>
        <Button
          size="sm"
          variant="primary"
          disabled={disabled || checkedIds.length === 0}
          onClick={() => void handleRun()}
        >
          {localBusy ? '正在执行…' : `执行已选 ${checkedIds.length} 项`}
        </Button>
      </footer>
    </section>
  )
}

export function AssistantNoteDraftModal({ draft, onClose, onNavigateTrade }: {
  draft: AssistantNoteDraftProposal
  onClose(): void
  onNavigateTrade?(tradeId: string): void
}) {
  const [markdown, setMarkdown] = useState(draft.noteMarkdown)
  const [applyTags, setApplyTags] = useState(Boolean(draft.suggestedTags?.length || draft.suggestedMistakeTags?.length))
  const [busy, setBusy] = useState(false)
  const [savedId, setSavedId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const running = useRef(false)

  const isCase = draft.kind === 'review-case'

  const handleConfirm = async () => {
    if (running.current || !markdown.trim()) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      const state = useStore.getState()
      const target = state.trades.find(t => t.id === draft.tradeId && !t.deletedAt)
      if (!target) throw new Error('原记录已不存在，请刷新后重试。')
      const htmlBlock = markdownToSimpleHtml(markdown)
      if (isCase) {
        const created = state.createReviewCaseFromTrade(target.id)
        if (created.status !== 'created') throw new Error('当前记录无法提炼为案例。')
        const caseId = created.reviewCase.id
        const caseNote = `<h2>${draft.title}</h2>\n${htmlBlock}`
        state.updateNote(caseId, caseNote)
        if (applyTags && (draft.suggestedTags?.length || draft.suggestedMistakeTags?.length)) {
          state.updateTradeData(caseId, {
            ...(draft.suggestedTags?.length ? { tags: [...new Set([...(created.reviewCase.tags ?? []), ...draft.suggestedTags])] } : {}),
            ...(draft.suggestedMistakeTags?.length ? { mistakeTags: [...new Set([...(created.reviewCase.mistakeTags ?? []), ...draft.suggestedMistakeTags])] } : {}),
          })
        }
        await flushPersistNow()
        setSavedId(caseId)
      } else {
        const nextNote = target.note.trim() ? `${target.note}\n${htmlBlock}` : htmlBlock
        state.updateNote(target.id, nextNote)
        if (applyTags && (draft.suggestedTags?.length || draft.suggestedMistakeTags?.length)) {
          state.updateTradeData(target.id, {
            ...(draft.suggestedTags?.length ? { tags: [...new Set([...(target.tags ?? []), ...draft.suggestedTags])] } : {}),
            ...(draft.suggestedMistakeTags?.length ? { mistakeTags: [...new Set([...(target.mistakeTags ?? []), ...draft.suggestedMistakeTags])] } : {}),
          })
        }
        await flushPersistNow()
        window.dispatchEvent(new CustomEvent(RECORD_ACTION_SAVED, { detail: target.id }))
        setSavedId(target.id)
      }
    } catch (err) {
      setError(userFacingErrorMessage(err, '写入草稿失败，请重试。'))
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return (
    <ModalShell
      size="default"
      title={savedId ? (isCase ? '已创建案例' : '已写入复盘正文') : (isCase ? '预览提炼案例' : '预览复盘正文初稿')}
      description={isCase ? `源自 ${draft.tradeRef} · 将新建一条关联案例` : `追加至 ${draft.tradeRef} 的复盘正文末尾`}
      busy={busy}
      onClose={onClose}
      footer={
        <div className="assistant-preview-footer">
          {error && <InlineStatus tone="error" compact title={error} />}
          <div className="assistant-preview-actions">
            {savedId ? (
              <>
                {onNavigateTrade && (
                  <Button variant="bordered" onClick={() => { onNavigateTrade(savedId); onClose() }}>
                    打开查看
                  </Button>
                )}
                <Button variant="primary" onClick={onClose}>完成</Button>
              </>
            ) : (
              <>
                <Button variant="bordered" disabled={busy} onClick={onClose}>取消</Button>
                <DialogSaveButton busy={busy} disabled={!markdown.trim()} onClick={() => void handleConfirm()}>
                  {busy ? '正在写入…' : isCase ? '确认创建案例' : '确认追加正文'}
                </DialogSaveButton>
              </>
            )}
          </div>
        </div>
      }
    >
      {savedId ? (
        <InlineStatus tone="success" compact title={isCase ? '已将草稿保存为新案例（支持撤销）。' : '已追加到该交易正文末尾（支持 ⌘Z 撤销）。'} />
      ) : (
        <div className="assistant-preview-body">
          <div className="assistant-draft">
            <label>
              <span>正文内容（可直接微调）</span>
              <textarea
                rows={10}
                value={markdown}
                maxLength={3200}
                disabled={busy}
                onChange={event => setMarkdown(event.target.value)}
              />
            </label>
          </div>
          {(draft.suggestedTags?.length || draft.suggestedMistakeTags?.length) ? (
            <label className="assistant-check">
              <input
                type="checkbox"
                checked={applyTags}
                disabled={busy}
                onChange={event => setApplyTags(event.target.checked)}
              />
              <span>
                同步补充建议标签：
                {[
                  ...(draft.suggestedTags ?? []),
                  ...(draft.suggestedMistakeTags ?? []).map(t => `错因:${t}`),
                ].join('、')}
              </span>
            </label>
          ) : null}
        </div>
      )}
    </ModalShell>
  )
}
