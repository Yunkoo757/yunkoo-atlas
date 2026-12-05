import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Check, Copy, Database, FileText, Image as ImageIcon, PencilLine, RotateCw, Sparkles } from 'lucide-react'
import { Link, type LinkProps } from 'react-router-dom'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { IconButton } from '@/components/ui/IconButton'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { Tooltip } from '@/components/ui/Tooltip'
import type { Trade } from '@/data/trades'
import { ICON_SM } from '@/icons/iconSize'
import type {
  RichReviewAnswer,
} from './agentContracts'
import type { AssistantTurn, ChosenAction, RequestStatus } from './useAssistantConversation'
import { AssistantRecordList } from './AssistantRecordList'
import { AssistantReadinessPanel } from './AssistantReadinessPanel'
import { repairRows, type RecordRepairRequest } from './recordRepair'
import { automaticRepairRows } from './automaticRepair'
import { AssistantAutofillReceipt } from './AssistantAutofillReceipt'
import {
  AssistantActionPlanCard, AssistantMetricChartCard,
} from './AssistantRichCards'
import type { AgentExecutionReceipt } from './agentActionPlan'
import { assistantLinksForAnswer, legacyAssistantReference, type AssistantNavigationData, type ResolvedAssistantLink } from './assistantNavigation'

type ReferenceLink = (target: Trade) => Pick<LinkProps, 'to' | 'state' | 'onClick'>
type InternalLink = (href: string) => Pick<LinkProps, 'to' | 'onClick'>

function ReferencePill({ token, label, link, wide = false }: {
  token: string
  label: string
  link: Pick<LinkProps, 'to' | 'state' | 'onClick'>
  wide?: boolean
}) {
  return (
    <Tooltip label={label} content={label} asChild>
      <Link {...link} className={'assistant-ref-pill' + (wide ? ' assistant-ref-pill-title' : '')} aria-label={label}>
        {wide ? <span>{token}</span> : token}<ArrowUpRight size={ICON_SM} aria-hidden />
      </Link>
    </Tooltip>
  )
}

function TradeRefPill({ token, target, referenceLink }: { token: string; target: Trade; referenceLink: ReferenceLink }) {
  const label = `打开${target.tradeKind === 'case' ? '案例' : '交易详情'} ${target.ref}`
  return <ReferencePill token={token} label={token === target.ref ? label : `${token}，${label}`} link={referenceLink(target)} />
}

function NavigationRefPill({ token, target, internalLink }: { token: string; target: ResolvedAssistantLink; internalLink: InternalLink }) {
  if (!target.href) return <>{token}（已不可用）</>
  return <ReferencePill token={token} label={`打开 ${target.label}`} link={internalLink(target.href)} wide />
}

function createInlineReader(
  trades: ReadonlyMap<string, Trade>, links: ReadonlyMap<string, ResolvedAssistantLink>,
  referenceLink: ReferenceLink, internalLink: InternalLink,
) {
  const byToken = new Map([...links].map(([token, target]) => [token.toUpperCase(), target]))
  const escaped = [...new Set([...trades.keys(), ...links.keys()])].sort((left, right) => right.length - left.length)
    .map(token => {
      const pattern = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return /^[\w-]+$/.test(token) ? `(?<![\\w-])${pattern}(?![\\w-])` : pattern
    })
  const matcher = new RegExp('(' + ['\\*\\*[^*\\n]+\\*\\*', '`[^`\\n]+`', '\\[\\[REF\\d+\\]\\]', ...escaped].join('|') + ')', 'gi')

  const read = (text: string): React.ReactNode[] => text.split(matcher).filter(Boolean).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{read(part.slice(2, -2))}</strong>
    const code = part.startsWith('`') && part.endsWith('`') ? part.slice(1, -1) : null
    const token = (code ?? part).toUpperCase()
    const trade = trades.get(token)
    if (trade) return <TradeRefPill key={index} token={code ?? part} target={trade} referenceLink={referenceLink} />
    const destination = byToken.get(token)
    if (destination) return <NavigationRefPill key={index} token={token.startsWith('[[') ? destination.label : code ?? part}
      target={destination} internalLink={internalLink} />
    if (/^\[\[REF\d+\]\]$/.test(token)) return '引用待核对'
    if (code !== null) return <code className="assistant-inline-code" key={index}>{code}</code>
    return part
  })
  return read
}

type RenderedBlock =
  | { kind: 'p'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }

function parseReadingBlocks(text: string): RenderedBlock[] {
  const chunks = text.split(/\n\s*\n/).filter(Boolean)
  const result: RenderedBlock[] = []
  for (const chunk of chunks) {
    const lines = chunk.split('\n').map(line => line.trim()).filter(Boolean)
    if (lines.length > 1 && lines.every(line => /^[-*•]\s+/.test(line))) {
      result.push({ kind: 'ul', items: lines.map(line => line.replace(/^[-*•]\s+/, '')) })
      continue
    }
    if (lines.length > 1 && lines.every(line => /^\d+[.、)]\s*/.test(line))) {
      result.push({ kind: 'ol', items: lines.map(line => line.replace(/^\d+[.、)]\s*/, '')) })
      continue
    }
    if (lines.length > 1 && lines.some(line => /^[-*•]\s+/.test(line) || /^\d+[.、)]\s+/.test(line))) {
      let currentList: { kind: 'ul' | 'ol'; items: string[] } | null = null
      const flushList = () => {
        if (currentList) {
          result.push(currentList)
          currentList = null
        }
      }
      for (const line of lines) {
        if (/^[-*•]\s+/.test(line)) {
          if (currentList?.kind !== 'ul') { flushList(); currentList = { kind: 'ul', items: [] } }
          currentList.items.push(line.replace(/^[-*•]\s+/, ''))
        } else if (/^\d+[.、)]\s+/.test(line)) {
          if (currentList?.kind !== 'ol') { flushList(); currentList = { kind: 'ol', items: [] } }
          currentList.items.push(line.replace(/^\d+[.、)]\s+/, ''))
        } else {
          flushList()
          result.push({ kind: 'p', text: line })
        }
      }
      flushList()
      continue
    }
    if (chunk.length < 145 || chunk.includes('\n')) {
      result.push({ kind: 'p', text: chunk })
      continue
    }
    const sentences = chunk.split(/(?<=[。！？])\s*(?=\S)/)
    let current = ''
    for (const sentence of sentences) {
      current += sentence
      if (current.length >= 95) {
        result.push({ kind: 'p', text: current })
        current = ''
      }
    }
    if (current) result.push({ kind: 'p', text: current })
  }
  return result
}

function formatTurnCopyText(turn: AssistantTurn, masked: boolean): string {
  const sections = turn.answer.blocks.map(block => {
    const lines: string[] = []
    if (block.title) lines.push(block.title)
    const source = block.sourceRef && turn.context.tradesByAlias[block.sourceRef]
    if (source) lines.push('来源 · ' + source.ref)
    if (block.text) lines.push(block.text)
    if (block.facts?.length) {
      lines.push(block.facts.map(fact => `${fact.label}：${fact.private && masked ? '••••' : fact.value}`).join(' | '))
    }
    return lines.join('\n')
  })
  const labels = new Map((turn.answer as RichReviewAnswer).rich?.navigation?.map(item => [item.token, item.label]))
  return sections.filter(Boolean).join('\n\n').replace(/\[\[(REF\d+)\]\]/gi, (_, token: string) =>
    labels.get(token.toUpperCase()) ?? '引用待核对')
}

export function AssistantThread({
  turns, chosen, waitingStatus, masked, applying, canAskAi, allTrades, referenceLink, internalLink, navigationData, expandedEvidence,
  onToggleEvidence, onEvidence, onReviewTrade, onDraft, onSendFollowUp, onRepair, onConfirmAutofill,
  onRegenerate, onPromoteToAi, onCancel,
  onExecuteActionPlan, onUndoActionPlan, onNavigateTradeId, onNavigateQuickNotes,
}: {
  turns: AssistantTurn[]
  chosen: ChosenAction | null
  waitingStatus?: Extract<RequestStatus, { kind: 'waiting' }>
  masked: boolean
  applying: boolean
  canAskAi: boolean
  allTrades: readonly Trade[]
  referenceLink: ReferenceLink
  internalLink: InternalLink
  navigationData: AssistantNavigationData
  expandedEvidence: ReadonlySet<string>
  onToggleEvidence(id: string, open: boolean): void
  onEvidence(trade: Trade, stopLineAt?: string | null): void
  onReviewTrade(trade: Trade): void
  onDraft(turn: AssistantTurn): void
  onSendFollowUp(question: string): void
  onRepair(request: RecordRepairRequest, trigger: HTMLElement): void
  onConfirmAutofill(turn: AssistantTurn): void
  onRegenerate(turn: AssistantTurn): void
  onPromoteToAi(turn: AssistantTurn): void
  onCancel(): void
  onExecuteActionPlan(turn: AssistantTurn, selectedIds: string[]): Promise<void>
  onUndoActionPlan(turn: AssistantTurn, receipt: AgentExecutionReceipt): Promise<void>
  onNavigateTradeId(tradeId: string): void
  onNavigateQuickNotes(noteId: string): void
}) {
  const latest = useRef<HTMLLIElement>(null)
  const end = useRef<HTMLLIElement>(null)
  const known = useRef(turns.length)
  const pendingKey = waitingStatus?.attempt.request.id
  const prevPendingKey = useRef(pendingKey)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copyTimer = useRef<number>()

  const targetById = useMemo(() => {
    const active = allTrades.filter(trade => trade.deletedAt === undefined)
    const caseBySource = new Map<string, Trade>()
    for (const trade of active) {
      if (trade.tradeKind !== 'case' || !trade.sourceTradeId) continue
      const existing = caseBySource.get(trade.sourceTradeId)
      if (!existing || (trade.recordedAt ?? trade.openedAt) > (existing.recordedAt ?? existing.openedAt)) {
        caseBySource.set(trade.sourceTradeId, trade)
      }
    }
    const targets = new Map<string, Trade>()
    for (const trade of active) {
      const linkedCase = trade.tradeKind === 'case' ? undefined : caseBySource.get(trade.id)
      targets.set(trade.id, linkedCase ?? trade)
    }
    return targets
  }, [allTrades])

  useLayoutEffect(() => {
    if (turns.length > known.current) latest.current?.scrollIntoView({ block: 'start', inline: 'nearest' })
    else if (pendingKey && pendingKey !== prevPendingKey.current) end.current?.scrollIntoView({ block: 'end', inline: 'nearest' })
    known.current = turns.length
    prevPendingKey.current = pendingKey
  }, [turns.length, pendingKey])

  const copyTurn = (turn: AssistantTurn) => {
    const text = formatTurnCopyText(turn, masked)
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(turn.id)
      window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopiedId(current => current === turn.id ? null : current), 1600)
    }).catch(() => {})
  }

  const isReplacing = Boolean(waitingStatus?.attempt.replaceTurnId)

  return <ol className="assistant-thread" aria-label="问答记录">
    {turns.map((turn, turnIndex) => {
      const isLast = turnIndex === turns.length - 1
      const isRegeneratingThis = waitingStatus?.attempt.replaceTurnId === turn.id
      const richAnswer = turn.answer as RichReviewAnswer
      const rich = richAnswer.rich
      const answerText = turn.answer.blocks.map(block => [block.title, block.text, ...(block.facts?.map(fact => fact.label) ?? [])].join(' ')).join('\n')
      const legacy = rich?.workbenchProposal && legacyAssistantReference(rich.workbenchProposal, answerText, navigationData)
      const inlineNavigation = assistantLinksForAnswer([...(rich?.navigation ?? []), ...(legacy ? [legacy] : [])], answerText, navigationData)
      const refs = [...new Set(turn.answer.blocks.flatMap(block => block.evidence))]
      const { topic, scope, refs: requested } = turn.plan
      const reviewRecord = turn.answer.reviewRecord
      const reviewOriginal = reviewRecord && turn.context.tradesByAlias[reviewRecord.original]
      const reviewTitle = reviewRecord?.state === 'supplement' ? '证据补充' : reviewRecord ? '待补复盘正文' : undefined
      const actions = scope.kind === 'week' ? turn.answer.actions : []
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
      const repair = !reviewRecord && !['note', 'screenshots'].includes(turn.readinessFilter ?? '') &&
        !(topic.kind === 'repair' && topic.intent.field === 'note') && rows.length && !(topic.kind === 'repair' && turn.autofill) && !turn.pendingAutofill?.length ? {
        rows,
        librarySession: scope.kind === 'week' ? scope.target.librarySession : scope.librarySession,
        intent: topic.kind === 'repair' ? topic.intent
          : stopRepair ? { field: topic.kind === 'stop-registration' && topic.field === 'pips' ? 'stopPips' as const : 'initialStop' as const,
              targetText: turn.question }
          : turn.readinessFilter === 'session' ? { field: 'session' as const, targetText: turn.question }
          : turn.readinessFilter === 'note' || turn.readinessFilter === 'screenshots' ? { field: 'note' as const, targetText: turn.question }
          : undefined,
      } : null
      const showFollowUps = !reviewRecord && isLast && !waitingStatus && followUps.length > 0
      const draftLabel = chosen?.turnId === turn.id ? '继续编辑草稿'
        : turn.answer.actions.length > 1 ? `查看 ${turn.answer.actions.length} 份行动草稿` : '查看行动草稿'
      const openTradeEvidence = (trade: Trade) => {
        const stopLineAt = turn.context.records.find(row => row.displayRef === trade.ref)?.stopLineAt
        onEvidence(trade, stopLineAt)
      }
      return <li className="assistant-turn" key={turn.id} ref={isLast ? latest : undefined}>
        <p className="assistant-user-message">{turn.question}</p>
        {isRegeneratingThis && waitingStatus ? (
          <StreamingBubble status={waitingStatus} onCancel={onCancel} />
        ) : <>
          {turn.autofill && <AssistantAutofillReceipt receipt={turn.autofill} />}
          <section className="assistant-answer"
            aria-label={reviewTitle ?? (turn.source === 'atlas' ? 'Atlas 核算' : 'AI 诊断回答')}>
            <div className="assistant-answer-reading">
              <header className="assistant-answer-header">
                <h3>{reviewTitle ?? (turn.source === 'atlas' ? '核对结果' : '诊断结论')}</h3>
                <div className="assistant-answer-meta-bar">
                  <p className="assistant-answer-source">
                    <span>{turn.source === 'atlas' ? 'Atlas 核算'
                      : rich?.actionPlan || rich?.toolSteps?.length ? 'Atlas Agent'
                        : turn.answer.blocks.some(block => block.verified) ? 'Atlas 证据 · AI' : 'AI 诊断'}</span>
                    {rich?.attachedImageCount ? (
                      <span className="assistant-vision-tag"><ImageIcon size={ICON_SM} aria-hidden />已看图 {rich.attachedImageCount} 张</span>
                    ) : null}
                    {turn.scopeHint && <span>{turn.scopeHint}</span>}
                  </p>
                  <div className="assistant-answer-tools">
                    {!reviewRecord && turn.readinessFilter !== 'note' && turn.readinessFilter !== 'screenshots' && turn.source === 'atlas' && canAskAi && !waitingStatus && (
                      <IconButton size="sm" label="改用 AI Agent 处理此问题" tooltip="改用 AI 处理"
                        onClick={() => onPromoteToAi(turn)}>
                        <Sparkles size={ICON_SM} aria-hidden />
                      </IconButton>
                    )}
                    <IconButton size="sm" label={copiedId === turn.id ? '已复制结论' : '复制结论'}
                      tooltip={copiedId === turn.id ? '已复制' : '复制'}
                      onClick={() => copyTurn(turn)}>
                      {copiedId === turn.id ? <Check size={ICON_SM} aria-hidden /> : <Copy size={ICON_SM} aria-hidden />}
                    </IconButton>
                    {isLast && turn.source === 'deepseek' && !waitingStatus && (
                      <IconButton size="sm" label="重新生成回答" tooltip="重新生成"
                        onClick={() => onRegenerate(turn)}>
                        <RotateCw size={ICON_SM} aria-hidden />
                      </IconButton>
                    )}
                  </div>
                </div>
              </header>
              {rich?.toolSteps && rich.toolSteps.length > 0 && (
                <p className="assistant-tool-trace">
                  <Database size={ICON_SM} aria-hidden />
                  <span>已调用 Atlas 工具：{rich.toolSteps.join(' · ')}</span>
                </p>
              )}
              <div className="assistant-answer-content">
                {turn.answer.blocks.map((block, index) => {
                  const blockTargets = new Map<string, Trade>()
                  for (const alias of block.evidence) {
                    const cited = turn.context.tradesByAlias[alias]
                    const target = cited && targetById.get(cited.id)
                    if (target) blockTargets.set(cited.ref.toUpperCase(), target)
                  }
                  const source = block.sourceRef && turn.context.tradesByAlias[block.sourceRef]
                  const inline = createInlineReader(blockTargets, inlineNavigation.links, referenceLink, internalLink)
                  return <div className="assistant-answer-block" key={index} data-text-selectable="true">
                    {block.title && <h4 className="assistant-answer-title">
                      {inline(block.title)}
                      {source && <> <TradeRefPill token={source.ref} target={source} referenceLink={referenceLink} /></>}
                    </h4>}
                    {parseReadingBlocks(block.text).map((item, idx) => {
                      if (item.kind === 'ul') {
                        return <ul className="assistant-answer-list" key={idx}>
                          {item.items.map((entry, i) => <li key={i}>{inline(entry)}</li>)}
                        </ul>
                      }
                      if (item.kind === 'ol') {
                        return <ol className="assistant-answer-list" key={idx}>
                          {item.items.map((entry, i) => <li key={i}>{inline(entry)}</li>)}
                        </ol>
                      }
                      return <p key={idx}>{inline(item.text)}</p>
                    })}
                    {block.facts?.length ? <dl className="assistant-facts">
                      {block.facts.map((fact, index) => <div key={index}>
                        <dt>{inline(fact.label)}</dt><dd>{fact.private && masked ? '••••' : fact.value}</dd>
                      </div>)}
                    </dl> : null}
                  </div>
                })}
                {inlineNavigation.requested.length > 0 && <p className="assistant-inline-destinations">
                  {inlineNavigation.requested.map(target => <NavigationRefPill key={target.href} token={target.label}
                    target={target} internalLink={internalLink} />)}
                </p>}
                {reviewRecord && reviewRecord.state !== 'supplement' && reviewOriginal && (
                  <p><Link className="assistant-ref-pill" {...referenceLink(reviewOriginal)}>
                    {reviewOriginal.tradeKind === 'case' ? '打开案例' : '打开原交易'} {reviewOriginal.ref}
                    <ArrowUpRight size={ICON_SM} aria-hidden />
                  </Link></p>
                )}
              </div>
            </div>
            {rich?.charts?.map((chart, idx) => (
              <AssistantMetricChartCard key={`${chart.dimension}-${idx}`} chart={chart} masked={masked} />
            ))}
            {rich?.actionPlan && (
              <AssistantActionPlanCard
                key={rich.actionPlan.id}
                plan={rich.actionPlan}
                receipt={rich.executionReceipt}
                busy={applying}
                onExecute={selectedIds => onExecuteActionPlan(turn, selectedIds)}
                onUndo={receipt => onUndoActionPlan(turn, receipt)}
                onNavigateTrade={onNavigateTradeId}
                onNavigateQuickNotes={onNavigateQuickNotes}
              />
            )}
            {turn.pendingAutofill && turn.pendingAutofill.length > 0 && (
              <div className="assistant-pending-autofill">
                <InlineStatus compact tone="neutral"
                  title={`可从已核对开仓订单补录 ${turn.pendingAutofill.length} 笔止损点数`}
                  detail={turn.pendingAutofill.slice(0, 3).map(item => `${item.before.ref} → ${item.changes[0]?.after ?? ''}`).join('、')
                    + (turn.pendingAutofill.length > 3 ? ' 等' : '')}
                  action={<div className="assistant-pending-autofill-actions">
                    <Button size="sm" variant="bordered" disabled={applying}
                      onClick={event => onRepair({
                        librarySession: scope.kind === 'week' ? scope.target.librarySession : scope.librarySession,
                        rows: turn.pendingAutofill!.map(item => ({ id: item.before.id, gaps: [] })),
                        intent: { field: 'stopPips', targetText: turn.question },
                      }, event.currentTarget)}>
                      预览明细
                    </Button>
                    <Button size="sm" variant="primary" disabled={applying}
                      onClick={() => onConfirmAutofill(turn)}>
                      {applying ? '补录中…' : `确认补录 ${turn.pendingAutofill.length} 笔`}
                    </Button>
                  </div>} />
              </div>
            )}
            {turn.readinessFilter && <AssistantReadinessPanel context={turn.context} filter={turn.readinessFilter}
              open={expandedEvidence.has(`readiness:${turn.id}`)}
              onToggle={open => onToggleEvidence(`readiness:${turn.id}`, open)} onTrade={onReviewTrade} />}
            {!reviewRecord && <References refs={evidence} records={turn.context.tradesByAlias}
              open={expandedEvidence.has(turn.id)} onToggle={open => onToggleEvidence(turn.id, open)}
              onEvidence={openTradeEvidence} />}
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
              {showFollowUps && <div className="assistant-follow-ups" aria-label="建议追问">
                <p className="assistant-follow-ups-label"><Sparkles size={ICON_SM} aria-hidden />继续追问</p>
                <ul>
                  {followUps.slice(0, 2).map(prompt => <li key={prompt}>
                    <Button size="sm" variant="ghost" aria-label={`直接追问：${prompt}`} onClick={() => onSendFollowUp(prompt)}>
                      <span>{prompt}</span><ArrowUpRight size={ICON_SM} aria-hidden />
                    </Button>
                  </li>)}
                </ul>
              </div>}
            </footer>}
          </section>
        </>}
      </li>
    })}
    {waitingStatus && !isReplacing && (
      <li ref={end} className="assistant-turn">
        <p className="assistant-user-message">{waitingStatus.attempt.question}</p>
        <StreamingBubble status={waitingStatus} onCancel={onCancel} />
      </li>
    )}
  </ol>
}

function StreamingBubble({ status, onCancel }: {
  status: Extract<RequestStatus, { kind: 'waiting' }>
  onCancel(): void
}) {
  const heading = status.toolStepLabel
    ? status.toolStepLabel
    : status.streamPhase === 'streaming' && status.streamText
      ? '正在整理诊断…'
      : 'AI 正在思考与核对数据…'

  return <section className="assistant-answer assistant-answer-streaming" aria-live="polite" aria-label="AI 正在回答">
    <div className="assistant-answer-reading">
      <header className="assistant-answer-header">
        <h3 className="assistant-streaming-title">
          <span className="assistant-streaming-dot" aria-hidden />
          {heading}
        </h3>
        <Button size="sm" variant="bordered" onClick={onCancel}>取消</Button>
      </header>
      {status.streamText ? (
        <div className="assistant-answer-content assistant-streaming-preview">
          {parseReadingBlocks(status.streamText).map((item, idx) => {
            if (item.kind === 'ul') {
              return <ul className="assistant-answer-list" key={idx}>
                {item.items.map((entry, i) => <li key={i}>{entry}</li>)}
              </ul>
            }
            if (item.kind === 'ol') {
              return <ol className="assistant-answer-list" key={idx}>
                {item.items.map((entry, i) => <li key={i}>{entry}</li>)}
              </ol>
            }
            return <p key={idx}>{item.text}</p>
          })}
        </div>
      ) : (
        <div className="assistant-streaming-skeleton" aria-hidden>
          <span />
          <span />
        </div>
      )}
    </div>
  </section>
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
