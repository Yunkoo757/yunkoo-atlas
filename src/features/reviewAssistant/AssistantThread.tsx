import { useLayoutEffect, useRef } from 'react'
import { ArrowUpRight, FileText, PencilLine } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import type { Trade } from '@/data/trades'
import { ICON_SM } from '@/icons/iconSize'
import type { AssistantTurn, ChosenAction } from './useAssistantConversation'
import { AssistantRecordList } from './AssistantRecordList'
import { AssistantReadinessPanel } from './AssistantReadinessPanel'
import { repairRows, type RecordRepairRequest } from './recordRepair'
import { automaticRepairRows } from './automaticRepair'
import { AssistantAutofillReceipt } from './AssistantAutofillReceipt'

function inlineEmphasis(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*)/g).filter(Boolean).map((part, index) =>
    part.startsWith('**') && part.endsWith('**') ? <strong key={index}>{part.slice(2, -2)}</strong> : part)
}

function readingParagraphs(text: string): string[] {
  return text.split(/\n\s*\n/).flatMap(part => {
    if (part.length < 145 || part.includes('\n')) return [part]
    const sentences = part.split(/(?<=[。！？])\s*(?=\S)/)
    const paragraphs: string[] = []
    let current = ''
    for (const sentence of sentences) {
      current += sentence
      if (current.length >= 95) { paragraphs.push(current); current = '' }
    }
    if (current) paragraphs.push(current)
    return paragraphs
  }).filter(Boolean)
}

export function AssistantThread({
  turns, chosen, pendingQuestion, masked, expandedEvidence, onToggleEvidence, onEvidence, onReviewTrade, onDraft, onQuestion, onRepair,
}: {
  turns: AssistantTurn[]
  chosen: ChosenAction | null
  pendingQuestion?: string
  masked: boolean
  expandedEvidence: ReadonlySet<string>
  onToggleEvidence(id: string, open: boolean): void
  onEvidence(trade: Trade, stopLineAt?: string | null): void
  onReviewTrade(trade: Trade): void
  onDraft(turn: AssistantTurn): void
  onQuestion(question: string): void
  onRepair(request: RecordRepairRequest, trigger: HTMLElement): void
}) {
  const latest = useRef<HTMLLIElement>(null)
  const end = useRef<HTMLLIElement>(null)
  const known = useRef(turns.length)
  const pending = useRef(pendingQuestion)
  useLayoutEffect(() => {
    if (turns.length > known.current) latest.current?.scrollIntoView({ block: 'start', inline: 'nearest' })
    else if (pendingQuestion && pendingQuestion !== pending.current) end.current?.scrollIntoView({ block: 'end', inline: 'nearest' })
    known.current = turns.length
    pending.current = pendingQuestion
  }, [turns.length, pendingQuestion])
  return <ol className="assistant-thread" aria-label="问答记录">
    {turns.map((turn, turnIndex) => {
      const isLast = turnIndex === turns.length - 1
      const refs = [...new Set(turn.answer.blocks.flatMap(block => block.evidence))]
      const { topic, scope, refs: requested } = turn.plan
      const actions = scope.kind === 'workbench' ? [] : turn.answer.actions
      const evidence = [...new Set([...refs, ...(turn.answer.relatedEvidence ?? []), ...actions.flatMap(action => action.evidence)])]
      const leadRecord = refs.map(ref => turn.context.tradesByAlias[ref]).find(Boolean)
      const followUps = turn.answer.followUps?.length ? turn.answer.followUps : leadRecord
        ? [`对照 ${leadRecord.ref} 的执行证据，哪里最值得复盘？`]
        : []
      const hasActions = actions.length > 0
      const missingStopRefs = turn.context.stopRegistration?.missing.map(item => item.displayRef) ?? []
      const stopRepair = topic.kind === 'stop-registration' && (requested.length || missingStopRefs.length)
      const rows = topic.kind === 'repair' && !topic.intent.value ? automaticRepairRows(turn.context, requested)
        : turn.readinessFilter || topic.kind === 'repair' || stopRepair
          ? repairRows(turn.context, stopRepair && !requested.length ? missingStopRefs : requested,
            topic.kind === 'repair', turn.readinessFilter) : []
      const repair = rows.length && !(topic.kind === 'repair' && turn.autofill) ? { rows, librarySession: scope.kind === 'week' ? scope.target.librarySession : scope.librarySession,
        intent: topic.kind === 'repair' ? topic.intent
          : stopRepair ? { field: topic.kind === 'stop-registration' && topic.field === 'pips' ? 'stopPips' as const : 'initialStop' as const,
              targetText: turn.question }
          : turn.readinessFilter === 'session' ? { field: 'session' as const, targetText: turn.question }
          : turn.readinessFilter === 'note' || turn.readinessFilter === 'screenshots' ? { field: 'note' as const, targetText: turn.question }
          : undefined } : null
      const showFollowUps = isLast && !pendingQuestion && followUps.length > 0
      const draftLabel = chosen?.turnId === turn.id ? '继续编辑草稿'
        : turn.answer.actions.length > 1 ? `查看 ${turn.answer.actions.length} 份行动草稿` : '查看行动草稿'
      return <li className="assistant-turn" key={turn.id} ref={isLast ? latest : undefined}>
        <p className="assistant-user-message">{turn.question}</p>
        {turn.autofill && <AssistantAutofillReceipt receipt={turn.autofill} />}
        <section className="assistant-answer"
          aria-label={turn.source === 'atlas' ? 'Atlas 核算' : 'DeepSeek 回答'}>
          <div className="assistant-answer-reading">
            <header className="assistant-answer-header">
              <h3>{turn.source === 'atlas' ? '核对结果' : '诊断结论'}</h3>
              <p className="assistant-answer-source">
                <span>{turn.source === 'atlas' ? 'Atlas 核算'
                  : turn.answer.blocks.some(block => block.verified) ? 'Atlas 证据 · DeepSeek' : 'DeepSeek'}</span>
                {turn.scopeHint && <span>{turn.scopeHint}</span>}
              </p>
            </header>
            <div className="assistant-answer-content">
              {turn.answer.blocks.map((block, index) => <div className="assistant-answer-block" key={index} data-text-selectable="true">
                {block.title && <h4 className="assistant-answer-title">{block.title}</h4>}
                {readingParagraphs(block.text).map((paragraph, index) => <p key={index}>{inlineEmphasis(paragraph)}</p>)}
                {block.facts?.length ? <dl className="assistant-facts">
                  {block.facts.map((fact, index) => <div key={index}>
                    <dt>{fact.label}</dt><dd>{fact.private && masked ? '••••' : fact.value}</dd>
                  </div>)}
                </dl> : null}
              </div>)}
            </div>
          </div>
          {turn.readinessFilter && <AssistantReadinessPanel context={turn.context} filter={turn.readinessFilter}
            open={expandedEvidence.has(`readiness:${turn.id}`)}
            onToggle={open => onToggleEvidence(`readiness:${turn.id}`, open)} onTrade={onReviewTrade} />}
          <References refs={evidence} records={turn.context.tradesByAlias}
            open={expandedEvidence.has(turn.id)} onToggle={open => onToggleEvidence(turn.id, open)}
            onEvidence={trade => onEvidence(trade, turn.context.records.find(row => row.displayRef === trade.ref)?.stopLineAt)} />
          {(repair || hasActions || showFollowUps) && <footer className="assistant-answer-footer">
            {repair && <div className="assistant-draft-entry">
              <h4><PencilLine size={ICON_SM} aria-hidden />{repair.rows.length} 条可核对</h4>
              <Button size="sm" variant="bordered" onClick={event => onRepair(repair, event.currentTarget)}>
                {repair.intent?.value ? '查看已带入的值' : '自动补录'}
              </Button>
            </div>}
            {hasActions && <div className="assistant-draft-entry">
              <h4><FileText size={ICON_SM} aria-hidden />{turn.answer.actions[0].rule === 'stop-line' ? '停做线行动' : '行动草稿'}</h4>
              <Button size="sm" variant="bordered" aria-label={draftLabel} onClick={() => onDraft(turn)}>
                {chosen?.turnId === turn.id ? '继续编辑' : '查看草稿'}
              </Button>
            </div>}
            {showFollowUps && <details className="assistant-follow-ups" onToggle={event => {
              if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }}>
              <DisclosureSummary>建议追问</DisclosureSummary>
              <ul>
                {followUps.slice(0, 2).map(prompt => <li key={prompt}>
                  <Button size="sm" aria-label={`填入提问：${prompt}`} onClick={() => onQuestion(prompt)}>
                    <span>{prompt}</span><ArrowUpRight size={ICON_SM} aria-hidden />
                  </Button>
                </li>)}
              </ul>
            </details>}
          </footer>}
        </section>
      </li>
    })}
    {pendingQuestion && <li ref={end} className="assistant-turn"><p className="assistant-user-message">{pendingQuestion}</p></li>}
  </ol>
}

function References({ refs, records, open, onToggle, onEvidence }: {
  refs: string[]
  records: Readonly<Record<string, Trade>>
  open: boolean
  onToggle(open: boolean): void
  onEvidence(trade: Trade): void
}) {
  const trades = refs.flatMap(ref => records[ref] ? [records[ref]] : [])
  const allCases = trades.every(trade => trade.tradeKind === 'case')
  const mixed = !allCases && trades.some(trade => trade.tradeKind === 'case')
  return trades.length > 0 && <details className="assistant-answer-evidence" open={open}
    onToggle={event => onToggle(event.currentTarget.open)}>
    <DisclosureSummary>
      {allCases ? '案例证据' : mixed ? '引用记录' : '交易证据'} <span>{trades.length} {allCases || mixed ? '条' : '笔'}</span>
    </DisclosureSummary>
    <AssistantRecordList trades={trades} onEvidence={onEvidence} />
  </details>
}
