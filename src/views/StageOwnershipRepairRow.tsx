import { useId } from 'react'
import { Button } from '@/components/ui/Button'
import { Chip } from '@/components/ui/Chip'
import { DatePicker } from '@/components/ui/DatePicker'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { Select } from '@/components/ui/Select'
import { DisclosureIcon } from '@/icons/StateIcons'
import { ICON_SM } from '@/icons/iconSize'
import type { LiveStage } from '@/lib/liveStages'
import { isCanonicalWeeklyReviewPeriod, stageContainsWeeklyReviewPeriod } from '@/lib/weeklyReviewPeriod'
import {
  STAGE_OWNERSHIP_ENTITY_LABELS,
  type AssignPendingStageOwnershipRequest,
  type PendingStageOwnershipItem,
  type RecommendedStageBoundaryRepair,
} from '@/lib/stageOwnershipRepair'

export type OwnershipDraft = {
  liveStageId?: string
  weeklyPeriod?: { weekStart: string; weekEnd: string }
}

type Props = {
  item: PendingStageOwnershipItem
  stages: LiveStage[]
  draft: OwnershipDraft
  single: boolean
  expanded: boolean
  busy: boolean
  locked: boolean
  feedback?: { kind: 'error' | 'success' | 'progress'; message: string }
  recommendation: RecommendedStageBoundaryRepair | null
  onToggle: () => void
  onDraft: (patch: OwnershipDraft) => void
  validate: (request: AssignPendingStageOwnershipRequest) => string | undefined
  onSave: (request: AssignPendingStageOwnershipRequest) => void
  onAdjust: (plan: RecommendedStageBoundaryRepair) => void
}

export function StageOwnershipRepairRow({
  item, stages, draft, single, expanded, busy, locked, feedback, recommendation,
  onToggle, onDraft, validate, onSave, onAdjust,
}: Props) {
  const id = useId()
  const kind = STAGE_OWNERSHIP_ENTITY_LABELS[item.entityType]
  const name = `${kind} ${item.title}`
  const header = <>
    <Chip size="sm" variant="soft">{kind}</Chip>
    <strong className="settings-row-title">{item.title}</strong>
    {item.summary && <span className="stage-ownership-meta" title={item.summary}>{item.summary}</span>}
  </>
  const period = item.requiresWeeklyPeriodCorrection ? draft.weeklyPeriod : item.weeklyPeriod
  const complete = !!period?.weekStart && !!period.weekEnd
  const canonical = complete && isCanonicalWeeklyReviewPeriod(period.weekStart, period.weekEnd)
  const target = stages.find(stage => stage.id === draft.liveStageId)
  const archive = !!item.archiveOriginalWeek && !!period && (!target || !stageContainsWeeklyReviewPeriod(target, period.weekStart, period.weekEnd))
  const request: AssignPendingStageOwnershipRequest = {
    entityType: item.entityType,
    entityId: item.entityId,
    expectedFingerprint: item.fingerprint,
    liveStageId: draft.liveStageId ?? '',
    ...(item.requiresWeeklyPeriodCorrection ? { correctedWeeklyPeriod: period } : {}),
    ...(archive ? { archiveOriginalWeek: true } : {}),
  }
  const ready = Boolean(request.liveStageId) && (!item.requiresWeeklyPeriodCorrection || complete)
  const validation = expanded && !locked && ready ? validate(request) : undefined
  const invalidWeek = item.requiresWeeklyPeriodCorrection && complete && !canonical
  const fieldError = invalidWeek ? '请选择同一周的周一和周日。' : validation
  const stage = target ?? (stages.length === 1 ? stages[0] : undefined)
  let rangeHint = '归档会保留复盘原日期和各阶段的起止日。'
  if (stage && period) {
    if (stage.startsOn > period.weekStart) rangeHint = `阶段始于 ${stage.startsOn}，归档只影响这条复盘。`
    else if (stage.endsOn && stage.endsOn < period.weekEnd) rangeHint = `阶段止于 ${stage.endsOn}，归档只影响这条复盘。`
  }
  const message = fieldError ?? feedback?.message ?? (archive ? rangeHint : undefined)
  const error = Boolean(fieldError) || feedback?.kind === 'error'
  const help = message ? `${id}-feedback` : undefined

  return <article className="stage-ownership-row" data-stage-ownership-id={item.entityId}
    data-stage-ownership-type={item.entityType} aria-busy={busy || undefined}>
    <h2 className="stage-ownership-heading">
      {single ? <span className="stage-ownership-identity">{header}</span> : (
        <button type="button" className="stage-ownership-toggle" data-stage-ownership-toggle
          aria-expanded={expanded} aria-controls={id} disabled={locked} onClick={onToggle}>
          {header}<DisclosureIcon size={ICON_SM} expanded={expanded} />
        </button>
      )}
    </h2>
    <div id={id} className="stage-ownership-body" hidden={!expanded}>
      {expanded && <>
        {item.requiresWeeklyPeriodCorrection && (
          <fieldset className="stage-ownership-period">
            <legend>修正周区间</legend>
            {(['weekStart', 'weekEnd'] as const).map((field) => {
              const start = field === 'weekStart'
              const label = start ? '周一' : '周日'
              return <label key={field} className="stage-ownership-date-field">
                <span>{label}</span>
                <DatePicker className={start ? 'stage-ownership-week-start' : 'stage-ownership-week-end'}
                  ariaLabel={`为 ${name} 选择${label}`} ariaDescribedBy={help}
                  ariaInvalid={Boolean(invalidWeek)} required disabled={locked} value={period?.[field] ?? ''}
                  onValueChange={value => onDraft({ weeklyPeriod: { weekStart: period?.weekStart ?? '', weekEnd: period?.weekEnd ?? '', [field]: value } })} />
              </label>
            })}
          </fieldset>
        )}
        <div className="stage-ownership-form">
          <span className="stage-ownership-field-label">归属阶段</span>
          <Select className="stage-ownership-target" ariaLabel={`为 ${name} 选择目标阶段`}
            ariaDescribedBy={help} ariaInvalid={Boolean(validation)} value={target?.id ?? ''}
            placeholder="选择实盘阶段" disabled={locked}
            options={stages.map(stage => ({
              value: stage.id, label: stage.name + (stage.status === 'current' ? '（当前）' : ''),
              disabled: canonical && !item.archiveOriginalWeek && !stageContainsWeeklyReviewPeriod(stage, period.weekStart, period.weekEnd),
            }))}
            onValueChange={liveStageId => onDraft({ liveStageId })} />
          <Button variant="primary" busy={busy} disabled={locked || !ready || !!fieldError}
            data-stage-ownership-save onClick={() => onSave(request)}>
            {archive ? '按原日期归档' : '确认归属'}
          </Button>
        </div>
        {message && <p id={help} className={`stage-ownership-feedback${error ? ' is-error' : ''}`}
          role={error ? 'alert' : 'status'}>{message}</p>}
        <details className="stage-ownership-details">
          <DisclosureSummary>记录详情</DisclosureSummary>
          <dl className="stage-ownership-context">
            {item.context.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            {item.source && <div><dt>{item.source.label}</dt><dd>{[item.source.reference, item.source.title].filter(Boolean).join(' · ') || item.source.id}</dd></div>}
            {item.reference === item.entityId && <div><dt>记录编号</dt><dd><code>{item.reference}</code></dd></div>}
          </dl>
        </details>
        {recommendation && <details className="stage-ownership-adjust" data-stage-ownership-recommendation>
          <DisclosureSummary>调整阶段日期并归档</DisclosureSummary>
          <div className="stage-ownership-preview">
            <dl className="stage-ownership-context">
              <div><dt>{recommendation.targetStageName} · 开始日</dt><dd>{recommendation.targetStageStartBefore} → {recommendation.targetStageStartAfter}</dd></div>
              <div><dt>{recommendation.previousStageName} · 结束日</dt><dd>{recommendation.previousStageEndBefore} → {recommendation.previousStageEndAfter}</dd></div>
            </dl>
            <p>本周归入「{recommendation.targetStageName}」{recommendation.affectedTradeIds.length ? `，另有 ${recommendation.affectedTradeIds.length} 条记录随之调整` : ''}。</p>
            <Button variant="bordered" disabled={locked} data-stage-ownership-apply-recommended onClick={() => onAdjust(recommendation)}>确认调整并归档</Button>
          </div>
        </details>}
      </>}
    </div>
  </article>
}
