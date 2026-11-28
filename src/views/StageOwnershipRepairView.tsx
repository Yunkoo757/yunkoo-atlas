import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { getJournalViewState } from '@/lib/journalQuickViews'
import { rememberableWorkspaceKind } from '@/lib/workspaceViews'
import { ArrowLeft, CheckCircle } from '@/icons/appIcons'
import { ICON_MD, ICON_SM } from '@/icons/iconSize'
import {
  listPendingStageOwnership,
  recommendStageBoundaryRepair,
  StageOwnershipRepairError,
  validatePendingStageOwnership,
  type AssignPendingStageOwnershipRequest,
  type PendingStageOwnershipItem,
  type RecommendedStageBoundaryRepair,
  type RollbackAssignedStageOwnershipRequest,
  type StageOwnershipRepairState,
} from '@/lib/stageOwnershipRepair'
import { saveRecommendedStageBoundaryRepair } from '@/lib/stageBoundaryCommit'
import { DurableStorePublishError } from '@/lib/committedPublish'
import { StorageRevisionConflictError } from '@/storage/adapter'
import { flushPersistNow } from '@/storage/persist'
import { useStore } from '@/store/useStore'
import { StageOwnershipRepairRow, type OwnershipDraft } from './StageOwnershipRepairRow'
import { StageOwnershipAutoRepair } from '@/components/StageOwnershipAutoRepair'
import './StageOwnershipRepairView.css'

type Feedback = { kind: 'error' | 'success' | 'progress'; message: string }
type PageStatus = { kind: 'error' | 'success'; message: string }

const OWNERSHIP_DRAFTS_KEY = 'trader-atlas:stage-ownership-drafts:v1'

function readOwnershipDrafts(): Record<string, OwnershipDraft> {
  if (typeof window === 'undefined') return {}
  try {
    const parsed = JSON.parse(window.localStorage.getItem(OWNERSHIP_DRAFTS_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, OwnershipDraft>
      : {}
  } catch {
    return {}
  }
}

function writeOwnershipDrafts(drafts: Record<string, OwnershipDraft>): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(OWNERSHIP_DRAFTS_KEY, JSON.stringify(drafts))
  } catch {
    // 草稿记忆失败不应阻止阶段归属保存。
  }
}

function useOwnershipState(): StageOwnershipRepairState {
  const liveStages = useStore((state) => state.liveStages)
  const currentLiveStageId = useStore((state) => state.currentLiveStageId)
  const trades = useStore((state) => state.trades)
  const weeklyReviews = useStore((state) => state.weeklyReviews)
  const weeklyRiskPreparations = useStore((state) => state.weeklyRiskPreparations)
  const riskPolicyVersions = useStore((state) => state.riskPolicyVersions)
  const monthlyRiskLimits = useStore((state) => state.monthlyRiskLimits)
  const riskOverrideEvents = useStore((state) => state.riskOverrideEvents)
  const display = useStore((state) => state.display)
  return useMemo(() => ({
    liveStages,
    currentLiveStageId,
    trades,
    weeklyReviews,
    weeklyRiskPreparations,
    riskPolicyVersions,
    monthlyRiskLimits,
    riskOverrideEvents,
    display,
  }), [
    currentLiveStageId,
    liveStages,
    monthlyRiskLimits,
    riskOverrideEvents,
    riskPolicyVersions,
    trades,
    weeklyReviews,
    weeklyRiskPreparations,
    display,
  ])
}

function domainFailureMessage(error: StageOwnershipRepairError): string {
  switch (error.code) {
    case 'stale-request': return '待整理项发生变化，请核对最新上下文后重试。'
    case 'target-stage-not-found': return '目标阶段已不存在，请重新选择。'
    case 'target-stage-invalid': return '请先核对实盘阶段的名称和日期。'
    case 'ownership-conflict': return '该阶段已有同周期记录，请先在对应阶段核对已有记录。'
    case 'relationship-conflict': return '关联记录与此阶段不一致，请核对记录详情后重新选择。'
    case 'dependency-pending': return '请先为关联记录选择阶段，再处理本条记录。'
    case 'invalid-weekly-period': return '请选择同一周的周一和周日。'
    case 'weekly-period-crosses-stage-boundary': return '请选择日期覆盖整周的阶段。'
    case 'recommended-repair-unavailable': return '推荐设置所依据的数据已经变化，请刷新后重新核对。'
    case 'missing-fingerprint': return '缺少待整理项校验信息，请刷新页面后重试。'
    case 'rollback-conflict': return '回滚目标已被其他操作修改，未覆盖最新资料；请重新打开应用核对资料库。'
    case 'already-assigned': return '该项目已在其他操作中完成归属，请刷新核对。'
    case 'entity-not-found': return '该项目已不存在，请刷新核对。'
    case 'wrong-entity-type': return '该项目类型已经变化，请刷新核对。'
    case 'paper-trade': return '模拟交易不属于实盘阶段，无法分配。'
    case 'invalid-ownership': return '请重新打开资料库后重试。'
  }
}

function itemKey(item: PendingStageOwnershipItem): string {
  return `${item.entityType}:${item.entityId}`
}

function itemDraftKey(item: PendingStageOwnershipItem): string {
  return `${itemKey(item)}:${item.fingerprint}`
}

export function StageOwnershipRepairView() {
  const origin = useLocation().state?.ownershipOrigin
  const fromWorkspace = typeof origin?.pathname === 'string' && origin.pathname.startsWith('/') &&
    !origin.pathname.startsWith('//') && rememberableWorkspaceKind(origin.pathname) === 'trade'

  const state = useOwnershipState()
  const { liveStages } = state
  const pending = useMemo(() => listPendingStageOwnership(state), [state])
  const assignOwnership = useStore((state) => state.assignPendingStageOwnership)
  const rollbackOwnership = useStore((state) => state.rollbackAssignedStageOwnership)
  const [sessionDrafts, setSessionDrafts] = useState<Record<string, OwnershipDraft>>({})
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({})
  const [openRecord, setOpenRecord] = useState<string | null>()
  const pageRef = useRef<HTMLDivElement>(null)
  const focusNext = useRef(false)
  const [drafts, setDrafts] = useState<Record<string, OwnershipDraft>>(readOwnershipDrafts)
  const [pageStatus, setPageStatus] = useState<PageStatus | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [savingItem, setSavingItem] = useState<PendingStageOwnershipItem | null>(null)
  const busyRef = useRef<string | null>(null)

  const stages = useMemo(
    () => [...liveStages].sort((left, right) => right.sequence - left.sequence),
    [liveStages],
  )

  const updateDraft = (item: PendingStageOwnershipItem, patch: OwnershipDraft) => {
    const row = itemKey(item)
    setSessionDrafts(current => ({ ...current, [row]: { ...current[row], ...patch } }))
    setFeedback(current => {
      const next = { ...current }
      delete next[row]
      return next
    })
    setDrafts((current) => {
      const key = itemDraftKey(item)
      const next = { ...current, [key]: { ...current[key], ...patch } }
      writeOwnershipDrafts(next)
      return next
    })
  }

  const clearDraft = (item: PendingStageOwnershipItem) => {
    setSessionDrafts(current => {
      const next = { ...current }
      delete next[itemKey(item)]
      return next
    })
    setDrafts((current) => {
      const next = { ...current }
      delete next[itemDraftKey(item)]
      writeOwnershipDrafts(next)
      return next
    })
  }

  async function save(item: PendingStageOwnershipItem, request: AssignPendingStageOwnershipRequest): Promise<void> {
    const key = itemKey(item)
    const { liveStageId } = request
    if (!liveStageId || busyRef.current) return
    busyRef.current = key
    setBusyKey(key)
    setSavingItem(item)
    setPageStatus(null)
    setFeedback((current) => ({ ...current, [key]: { kind: 'progress', message: '正在保存…' } }))
    let stageName = liveStageId
    let rollbackRequest: RollbackAssignedStageOwnershipRequest | null = null
    try {
      // 先把编辑器草稿和既有待保存状态冲洗进 Store/资料库；后续失败只会在最新
      // Store 上 CAS 反向修改本次目标的 ownership，不会用旧数组覆盖并发正文。
      await flushPersistNow()
      stageName = useStore.getState().liveStages.find((stage) => stage.id === liveStageId)?.name ?? liveStageId
      rollbackRequest = assignOwnership(request)
    } catch (error) {
      setFeedback((current) => ({
        ...current,
        [key]: {
          kind: 'error',
          message: error instanceof StageOwnershipRepairError
            ? domainFailureMessage(error)
            : error instanceof StorageRevisionConflictError
              ? '保存前同步发生冲突，阶段归属尚未修改；请核对后重试。'
              : '保存前同步失败，阶段归属尚未修改；请重试。',
        },
      }))
      busyRef.current = null
      setBusyKey(null)
      setSavingItem(null)
      return
    }

    try {
      await flushPersistNow()
      setPageStatus({ kind: 'success', message: `已归入「${stageName}」。` })
      focusNext.current = true
      clearDraft(item)
    } catch (saveError) {
      try {
        if (!rollbackRequest) throw new StageOwnershipRepairError('rollback-conflict', '缺少本次归属的回滚凭据')
        rollbackOwnership(rollbackRequest)
      } catch (rollbackError) {
        const recoveryMessage = rollbackError instanceof StageOwnershipRepairError
          ? domainFailureMessage(rollbackError)
          : '回滚目标已发生变化，未覆盖最新资料；请重新打开应用核对资料库。'
        setPageStatus({ kind: 'error', message: recoveryMessage })
        setFeedback((current) => ({
          ...current,
          [key]: {
            kind: 'error',
            message: recoveryMessage,
          },
        }))
        return
      }
      try {
        await flushPersistNow()
        setFeedback((current) => ({
          ...current,
          [key]: {
            kind: 'error',
            message: saveError instanceof StorageRevisionConflictError
              ? '阶段归属保存冲突，已恢复待整理状态；请核对后重试。'
              : '阶段归属保存失败，已恢复待整理状态；可以重试。',
          },
        }))
      } catch {
        setFeedback((current) => ({
          ...current,
          [key]: { kind: 'error', message: '阶段归属保存与回滚均失败，请重新打开应用核对资料库。' },
        }))
      }
    } finally {
      busyRef.current = null
      setBusyKey(null)
      setSavingItem(null)
    }
  }

  async function applyRecommendation(
    item: PendingStageOwnershipItem,
    recommendation: RecommendedStageBoundaryRepair,
  ): Promise<void> {
    const key = itemKey(item)
    if (busyRef.current) return
    busyRef.current = key
    setBusyKey(key)
    setSavingItem(item)
    setPageStatus(null)
    setFeedback((current) => ({ ...current, [key]: { kind: 'progress', message: '正在调整阶段日期…' } }))

    try {
      await saveRecommendedStageBoundaryRepair(recommendation)
      setPageStatus({
        kind: 'success',
        message: `阶段日期已调整，周复盘已归入「${recommendation.targetStageName}」。`,
      })
      focusNext.current = true
      clearDraft(item)
    } catch (error) {
      setFeedback((current) => ({
        ...current,
        [key]: {
          kind: 'error',
          message: error instanceof StageOwnershipRepairError
            ? domainFailureMessage(error)
            : error instanceof DurableStorePublishError
              ? error.message
              : error instanceof StorageRevisionConflictError
                ? '推荐修复发生同步冲突，请刷新后重新核对。'
                : '推荐修复保存失败，请重试。',
        },
      }))
    } finally {
      busyRef.current = null
      setBusyKey(null)
      setSavingItem(null)
    }
  }

  const displayedPending = savingItem && !pending.some((item) => itemKey(item) === itemKey(savingItem))
    ? [savingItem, ...pending]
    : pending

  const expandedKey = openRecord === null ? null
    : displayedPending.some(item => itemKey(item) === openRecord) ? openRecord
    : displayedPending[0] && itemKey(displayedPending[0])

  useEffect(() => {
    if (busyKey || !focusNext.current) return
    focusNext.current = false
    const root = pageRef.current
    const next = root?.querySelector<HTMLElement>('[data-stage-ownership-toggle][aria-expanded="true"], .stage-ownership-target [role="combobox"]')
    const focusTarget = next ?? root?.querySelector<HTMLElement>('h1')
    focusTarget?.focus()
  }, [busyKey])

  function validate(request: AssignPendingStageOwnershipRequest) {
    try {
      validatePendingStageOwnership(state, request)
    } catch (error) {
      if (error instanceof StageOwnershipRepairError) return domainFailureMessage(error)
      throw error
    }
  }

  return (
    <div ref={pageRef} className="settings-page settings-page--form stage-ownership-repair" data-stage-ownership-repair-view>
      <header className="settings-page-head">
        <Link className="settings-back-link"
          to={fromWorkspace ? { pathname: origin.pathname, search: origin.search } : '/settings/data'}
          state={fromWorkspace ? getJournalViewState(origin) : undefined} replace>
          <ArrowLeft size={ICON_SM} aria-hidden />
          {fromWorkspace ? `返回${origin.title || '交易日志'}` : '返回数据设置'}
        </Link>
        <div className="stage-ownership-title">
          <h1 className="settings-page-title" tabIndex={-1}>待归属记录</h1>
          {displayedPending.length > 0 && <span>{displayedPending.length} 条</span>}
        </div>
      </header>
      <StageOwnershipAutoRepair disabled={busyKey !== null} onBusyChange={busy => {
        busyRef.current = busy ? 'auto' : null
        setBusyKey(busyRef.current)
      }} />
      {pageStatus && (displayedPending.length > 0 || pageStatus.kind === 'error') && (
        <p className={`stage-ownership-page-status is-${pageStatus.kind}`} data-stage-ownership-page-status
          role={pageStatus.kind === 'error' ? 'alert' : 'status'}>{pageStatus.message}</p>
      )}
      {displayedPending.length === 0 ? (
        <div className="settings-card settings-row stage-ownership-empty" data-stage-ownership-empty role="status">
          <CheckCircle size={ICON_MD} aria-hidden /><span className="settings-row-title">所有记录已归属</span>
        </div>
      ) : (
        <section className="settings-card stage-ownership-list" aria-label="待归属记录">
          {displayedPending.map(item => {
            const key = itemKey(item)
            const single = displayedPending.length === 1
            const expanded = single || key === expandedKey
            return <StageOwnershipRepairRow key={key} item={item} stages={stages}
              single={single} expanded={expanded} busy={key === busyKey} locked={busyKey !== null}
              draft={{ ...drafts[itemDraftKey(item)], ...sessionDrafts[key] }} feedback={feedback[key]}
              recommendation={expanded && item.entityType === 'weekly-review' ? recommendStageBoundaryRepair(state, item.entityId) : null}
              onToggle={() => setOpenRecord(expanded ? null : key)} onDraft={patch => updateDraft(item, patch)}
              validate={validate} onSave={request => void save(item, request)}
              onAdjust={plan => void applyRecommendation(item, plan)} />
          })}
        </section>
      )}
    </div>
  )
}
