import { createQuickNote, type QuickNote } from '@/data/quickNotes'
import type { Conviction, MissReason, ReviewStatus, Trade, TradeSide } from '@/data/trades'
import { createWeeklyReview, formatWeeklyReviewRange, weekEndFor, type WeeklyReview } from '@/data/weeklyReviews'
import { commitSnapshotBatch, DurableStorePublishError } from '@/lib/committedPublish'
import { applyTagRename, previewTagRename, renameTagsInUndoHistory } from '@/lib/tagLibrary'
import type { TagKind } from '@/lib/tags'
import { stageContainsWeeklyReviewPeriod } from '@/lib/weeklyReviewPeriod'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { flushPersistNow } from '@/storage/persist'
import { getStorage } from '@/storage/provider'
import { getJournalBridge } from '@/storage/runtime'
import { pickPersisted } from '@/storage/snapshotProjection'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { stageStoreChanges, useStore } from '@/store/useStore'
import { PERSISTED_STATE_REFERENCE_KEYS } from '@/storage/persistedKeys'
import { plainDataEqual } from '@/lib/plainData'
import {timingOwnershipIndex} from './orderTimingReview'
import { historicalRuleResolver } from './systemRules'
import { timingSourceKey } from './entryTiming'
import { PLAYBOOK_LIMIT } from './agentContracts'
import { RECORD_ACTION_SAVED } from './contracts'
import { agentUndoDelta, agentUndoState, applyAgentUndo, type AgentUndoDelta } from './agentUndo'

export type AgentActionRiskLevel = 'L1' | 'L2'

export interface AgentActionDiffLine {
  label: string
  before?: string
  after: string
}

export type AgentActionPayload =
  | {
      kind: 'update_trades'
      tradeIds: string[]
      tradeRefs: string[]
      patch: {
        session?: string
        timeframe?: string
        strategyId?: string
        psychology?: string
        conviction?: Conviction
        reviewStatus?: ReviewStatus
        addTags?: string[]
        removeTags?: string[]
        addMistakeTags?: string[]
        removeMistakeTags?: string[]
        starred?: boolean
        focusCase?: boolean
      }
    }
  | {
      kind: 'append_trade_note'
      tradeId: string
      tradeRef: string
      noteMarkdown: string
      addTags?: string[]
      addMistakeTags?: string[]
    }
  | {
      kind: 'create_trade'
      symbol: string
      side: TradeSide
      status: 'planned' | 'missed'
      strategyId: string
      session?: string
      timeframe?: string
      missReason?: MissReason
      noteMarkdown?: string
      tags?: string[]
      mistakeTags?: string[]
    }
  | {
      kind: 'create_case'
      sourceTradeId: string
      sourceRef: string
      title: string
      noteMarkdown: string
      addTags?: string[]
      addMistakeTags?: string[]
    }
  | {
      kind: 'fill_weekly_review'
      weekStart: string
      stageId: string
      contentMarkdown?: string
      executionScore?: number
      riskScore?: number
      emotionScore?: number
      strengthTags?: string[]
      mistakeTags?: string[]
      commitmentText?: string
      commitmentCriteria?: string
    }
  | {
      kind: 'create_quick_note'
      title: string
      contentMarkdown: string
      pinned?: boolean
    }
  | {
      kind: 'rename_tag'
      tagKind: TagKind
      from: string
      to: string
    }
  | {
      kind: 'delete_tag'
      tagKind: TagKind
      tag: string
      removeFromTrades: boolean
      removeFromPresets: boolean
      affectedTradeIds: string[]
    }
  | {
      kind: 'move_to_trash'
      tradeIds: string[]
      tradeRefs: string[]
    }
  | {
      kind: 'update_playbook'
      mode: 'append' | 'replace'
      content: string
    }

export interface AgentActionItem {
  id: string
  risk: AgentActionRiskLevel
  title: string
  summary: string
  diffs: AgentActionDiffLine[]
  payload: AgentActionPayload
  timingSources?: Record<string, string>
}

export interface AgentActionPlan {
  timingOwnership?: Record<string,string>
  timingInstants?: Record<string,string>
  timingVersions?: Record<string,string>
  timingRuleVersion?: string
  id: string
  librarySession: number
  items: AgentActionItem[]
}

export interface AgentExecutionReceipt {
  planId: string
  librarySession: number
  executedIds: string[]
  executedCount: number
  autoExecuted: boolean
  undone: boolean
  summaryLines: string[]
  createdTradeIds: string[]
  createdQuickNoteIds: string[]
  /** 仅保存本轮涉及变更前的回滚状态，不持久化进 localStorage */
  rollback?: {
    deltas: AgentUndoDelta[]
    playbook?: { before: string; after: string }
    hasTagRename?: boolean
  }
}

export function markdownToSafeHtml(markdown: string): string {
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

export const MANUAL_REVIEW_MESSAGE = '复盘正文、复盘状态和周自评需要在原记录中由你填写。'

export function agentReviewWriteBlocked(payload: AgentActionPayload): boolean {
  switch (payload.kind) {
    case 'append_trade_note':
    case 'create_case':
      return true
    case 'create_trade':
      return payload.noteMarkdown !== undefined
    case 'update_trades':
      return payload.patch.reviewStatus !== undefined
    case 'fill_weekly_review':
      return payload.contentMarkdown !== undefined || payload.executionScore !== undefined ||
        payload.riskScore !== undefined || payload.emotionScore !== undefined ||
        payload.strengthTags !== undefined || payload.mistakeTags !== undefined
    default:
      return false
  }
}

function nextLiveTradeRef(trades: readonly Trade[]): string {
  let max = 0
  for (const trade of trades) {
    const m = /^TRD-(\d+)$/i.exec(trade.ref)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `TRD-${max + 1}`
}

function mergeTags(existing: readonly string[] | undefined, add?: readonly string[], remove?: readonly string[]): string[] {
  const removed = new Set((remove ?? []).map(t => t.trim()).filter(Boolean))
  const base = (existing ?? []).filter(t => !removed.has(t.trim()))
  const merged = [...base]
  for (const tag of add ?? []) {
    const clean = tag.trim()
    if (clean && !merged.includes(clean)) merged.push(clean)
  }
  return merged
}

const completedPlans = new Map<string, AgentExecutionReceipt>()
let executionQueue: Promise<unknown> = Promise.resolve()

/** 同一计划串行执行。耐久提交之前，所有业务写入在独立 Store 中完成。 */
export function executeAgentActionPlan(
  plan: AgentActionPlan,
  selectedIds: readonly string[],
  options: { autoExecuted?: boolean; currentPlaybook?: string } = {},
): Promise<AgentExecutionReceipt> {
  const run = executionQueue.then(async () => {
    const state = useStore.getState()
    if (state.librarySession !== plan.librarySession) throw new Error('资料库已切换，请重新生成执行计划。')
    const key = JSON.stringify([plan.librarySession, plan.id, [...new Set(selectedIds)].sort()])
    const previous = completedPlans.get(key)
    if (previous) return previous
    const result = await commitAgentPlan(plan, selectedIds, options)
    completedPlans.set(key, result)
    if (completedPlans.size > 100) completedPlans.delete(completedPlans.keys().next().value!)
    return result
  })
  executionQueue = run.catch(() => {})
  return run
}

function prepareAgentPlan(
  plan: AgentActionPlan,
  selectedIds: readonly string[],
  options: { autoExecuted?: boolean; currentPlaybook?: string },
  stateBefore: ReturnType<typeof useStore.getState>,
) {
  if (stateBefore.librarySession !== plan.librarySession) throw new Error('资料库已切换，请重新生成执行计划。')
  const chosenSet = new Set(selectedIds)
  const items = plan.items.filter(item => chosenSet.has(item.id))
  if (!items.length) throw new Error('请至少勾选一项要执行的操作。')
  if (items.some(item => agentReviewWriteBlocked(item.payload))) throw new Error(MANUAL_REVIEW_MESSAGE)
  if (items.some(item => item.timingSources)) {
    const current = new Map(stateBefore.trades.filter(row => !row.deletedAt).map(row => [row.id, row]))
    for (const item of items) {
      for (const [id, key] of Object.entries(item.timingSources ?? {})) {
        const row = current.get(id)
        if (!row || timingSourceKey(row) !== key) throw new Error('交易或原图已变化，请重新调查后再执行。')
      }
    }
  }
  const staged = stageStoreChanges(stateBefore)
  const rollback: NonNullable<AgentExecutionReceipt['rollback']> = { deltas: [] }
  const summaryLines: string[] = []
  const createdTradeIds: string[] = []
  const createdQuickNoteIds: string[] = []
  const expectedPlaybook = options.currentPlaybook?.trim() ?? ''
  let nextPlaybook = expectedPlaybook

  for (const item of items) {
    const state = staged.getState()
    const payload = item.payload
    const creationId = 'assistant:' + plan.id + ':' + item.id

    if (payload.kind === 'update_trades') {
      const ids = new Set(payload.tradeIds)
      const patches = new Map<string, Parameters<typeof state.updateTradeData>[1]>()
      const starredIds = new Set(state.starredIds)
      const { addTags, removeTags, addMistakeTags, removeMistakeTags, starred, focusCase, ...fields } = payload.patch
      let unchanged = 0
      let skipped = ids.size
      let changed = 0
      const focused = new Map<string, boolean>()
      for (const trade of state.trades) {
        if (!ids.has(trade.id) || trade.deletedAt) continue
        skipped--
        const patch = {
          ...fields,
          ...(addTags?.length || removeTags?.length ? { tags: mergeTags(trade.tags, addTags, removeTags) } : {}),
          ...(addMistakeTags?.length || removeMistakeTags?.length
            ? { mistakeTags: mergeTags(trade.mistakeTags, addMistakeTags, removeMistakeTags) } : {}),
        }
        const fieldsChanged = Object.entries(patch).some(([key, value]) => !plainDataEqual(value, trade[key as keyof Trade]))
        const starChanged = starred !== undefined && trade.tradeKind !== 'case' && starredIds.has(trade.id) !== starred
        const focusChanged = focusCase !== undefined && trade.tradeKind === 'case' && Boolean(trade.isFocusCase) !== focusCase
        if (fieldsChanged) patches.set(trade.id, patch)
        if (starChanged) {
          if (starred) starredIds.add(trade.id)
          else starredIds.delete(trade.id)
        }
        if (focusChanged) focused.set(trade.id, focusCase)
        if (fieldsChanged || starChanged || focusChanged) changed++
        else unchanged++
      }
      if (patches.size) state.updateTradeFields(patches)
      if (focused.size) staged.setState(current => ({ trades: current.trades.map(trade => focused.has(trade.id)
        ? { ...trade, isFocusCase: focused.get(trade.id) } : trade) }))
      if (!plainDataEqual([...starredIds], state.starredIds)) staged.setState({ starredIds: [...starredIds] })
      summaryLines.push(`${item.title}（已修改 ${changed} 条 · 无需修改 ${unchanged} 条 · 已跳过 ${skipped} 条）`)
      continue
    }

    if (payload.kind === 'create_trade') {
      const nowIso = new Date().toISOString()
      const newId = creationId
      if (state.trades.some(trade => trade.id === newId)) {
        createdTradeIds.push(newId)
        summaryLines.push('交易记录已保存，跳过重复创建。')
        continue
      }
      if (payload.status !== 'planned' && payload.status !== 'missed') throw new Error('只能创建计划或错过机会。')
      const ref = nextLiveTradeRef(state.trades)
      const newTrade: Trade = {
        id: newId,
        ref,
        tradeKind: 'live',
        liveStageId: state.currentLiveStageId,
        symbol: payload.symbol.trim().toUpperCase(),
        side: payload.side,
        status: payload.status,
        conviction: 'medium',
        reviewStatus: 'unreviewed',
        reviewCategory: 'normal',
        strategyId: payload.strategyId,
        entry: 0,
        exit: null,
        size: 0,
        stopLoss: null,
        initialStopLoss: null,
        pnl: null,
        rMultiple: null,
        openedAt: nowIso,
        closedAt: null,
        ...(payload.session ? { session: payload.session } : {}),
        ...(payload.timeframe ? { timeframe: payload.timeframe } : {}),
        ...(payload.status === 'missed' && payload.missReason ? { missReason: payload.missReason } : {}),
        tags: payload.tags ?? [],
        mistakeTags: payload.mistakeTags ?? [],
        note: '',
        activities: [{ id: crypto.randomUUID(), kind: 'create', timestamp: nowIso }],
      }
      const res = state.upsertTrade(newTrade)
      if (res !== 'updated') throw new Error(`无法创建记录 ${ref}（受阶段或风控限制）。`)
      createdTradeIds.push(newId)
      summaryLines.push(`已创建 ${ref}（${newTrade.symbol} · ${payload.status === 'missed' ? '错过机会' : '计划中'}）`)
      continue
    }

    if (payload.kind === 'fill_weekly_review') {
      const existing = state.weeklyReviews.find(r => r.weekStart === payload.weekStart && r.liveStageId === payload.stageId && !r.legacyPeriodQuarantine)
      if (existing?.status === 'completed') throw new Error('本周复盘已完成，请重新打开后再更新草稿。')
      if (!existing) {
        const stage = state.liveStages.find(s => s.id === payload.stageId)
        if (!stage || !stageContainsWeeklyReviewPeriod(stage, payload.weekStart, weekEndFor(payload.weekStart))) {
          throw new Error(`周次 ${formatWeeklyReviewRange(payload.weekStart)} 跨实盘阶段边界，请先在周期复盘确认归属。`)
        }
      }
      const base = existing ?? createWeeklyReview(payload.weekStart, payload.stageId)
      const updated: WeeklyReview = {
        ...base,
        ...(payload.commitmentText !== undefined ? { commitmentText: payload.commitmentText } : {}),
        ...(payload.commitmentCriteria !== undefined ? { commitmentCriteria: payload.commitmentCriteria } : {}),
        updatedAt: new Date().toISOString(),
      }
      state.upsertWeeklyReview(updated)
      summaryLines.push(`已填充 ${formatWeeklyReviewRange(payload.weekStart)} 周复盘草稿`)
      continue
    }

    if (payload.kind === 'create_quick_note') {
      if (state.quickNotes.some(note => note.id === creationId)) {
        createdQuickNoteIds.push(creationId)
        summaryLines.push('随记已保存，跳过重复创建。')
        continue
      }
      const note = { ...createQuickNote(new Date()), id: creationId }
      const fullNote: QuickNote = {
        ...note,
        title: payload.title.trim().slice(0, 80),
        titleMode: 'manual',
        contentHtml: markdownToSafeHtml(payload.contentMarkdown),
        pinned: Boolean(payload.pinned),
      }
      state.upsertQuickNote(fullNote)
      createdQuickNoteIds.push(fullNote.id)
      summaryLines.push(`已新建随记「${fullNote.title}」`)
      continue
    }

    if (payload.kind === 'rename_tag') {
      const preview = previewTagRename(state, payload.tagKind, payload.from, payload.to)
      staged.setState({
        ...applyTagRename(state, preview, new Date().toISOString()),
        undoStack: renameTagsInUndoHistory(state.undoStack, preview),
        redoStack: renameTagsInUndoHistory(state.redoStack, preview),
      })
      rollback.hasTagRename = true
      summaryLines.push(`已合并/重命名标签「${payload.from} → ${payload.to}」`)
      continue
    }

    if (payload.kind === 'delete_tag') {
      const targetName = payload.tag.trim()
      const field = payload.tagKind === 'mistake' ? 'mistakeTags' : 'tags'
      const targets = new Set(payload.affectedTradeIds)
      const patches = new Map<string, Parameters<typeof state.updateTradeData>[1]>()
      if (payload.removeFromTrades) {
        for (const trade of state.trades) {
          if (trade.deletedAt || !targets.has(trade.id) || !trade[field].some(tag => tag.trim() === targetName)) continue
          patches.set(trade.id, { [field]: trade[field].filter(tag => tag.trim() !== targetName) })
        }
        state.updateTradeFields(patches)
      }
      if (payload.removeFromPresets) {
        if (payload.tagKind === 'mistake') state.removeMistakeTagPreset(targetName)
        else state.removeTagPreset(targetName)
      }
      summaryLines.push(`标签「${targetName}」已从 ${patches.size} 条记录移除${payload.removeFromPresets ? '，已清理标签预设' : ''}。`)
      continue
    }

    if (payload.kind === 'move_to_trash') {
      const result = state.removeTrades(payload.tradeIds)
      summaryLines.push(`已将 ${result?.trades.length ?? 0} 条记录移入回收站。`)
      continue
    }

    if (payload.kind === 'update_playbook') {
      const content = payload.content.trim()
      if (payload.mode === 'replace') nextPlaybook = content
      else if (!('\n' + nextPlaybook + '\n').includes('\n' + content + '\n')) {
        nextPlaybook = nextPlaybook ? nextPlaybook + '\n' + content : content
      }
      if (nextPlaybook.length > PLAYBOOK_LIMIT) throw new Error(`交易系统手册最多 ${PLAYBOOK_LIMIT} 字。`)
      summaryLines.push('已更新交易系统手册。')
    }
  }

  const next = staged.getState()
  const changedKeys = [...PERSISTED_STATE_REFERENCE_KEYS, 'undoStack', 'redoStack'] as const
  const patch = Object.fromEntries(changedKeys.filter(key => stateBefore[key] !== next[key]).map(key => [key, next[key]]))
  const writesPlaybook = items.some(item => item.payload.kind === 'update_playbook')
  if (!rollback.hasTagRename) rollback.deltas.push(agentUndoDelta(agentUndoState(stateBefore), agentUndoState(next)))
  if (writesPlaybook && expectedPlaybook !== nextPlaybook) rollback.playbook = { before: expectedPlaybook, after: nextPlaybook }

  const receipt: AgentExecutionReceipt = {
    planId: plan.id,
    librarySession: plan.librarySession,
    executedIds: items.map(i => i.id),
    executedCount: items.length,
    autoExecuted: Boolean(options.autoExecuted),
    undone: false,
    summaryLines,
    createdTradeIds,
    createdQuickNoteIds,
    rollback,
  }
  return { patch, receipt, writesPlaybook, expectedPlaybook, nextPlaybook }
}

async function commitAgentPlan(
  plan: AgentActionPlan, selectedIds: readonly string[], options: { autoExecuted?: boolean; currentPlaybook?: string },
): Promise<AgentExecutionReceipt> {
  const api = getJournalBridge()?.reviewAssistant
  if (!getJournalBridge() && typeof indexedDB === 'undefined') {
    const prepared = prepareAgentPlan(plan, selectedIds, options, useStore.getState())
    if (prepared.writesPlaybook) throw new Error('当前环境无法保存交易系统手册。')
    useStore.setState(prepared.patch)
    return prepared.receipt
  }
  let writtenPlaybook: { before: string; after: string } | undefined
  try {
    const { receipt } = await commitSnapshotBatch({
      source: 'ReviewAssistant', beforeCommit: flushStorageBeforeCutover, persist: snapshot => getStorage().saveSnapshot(snapshot),
    }, async writer => {
      if (plan.timingVersions) {
        const versions = await api?.listSystemRules?.()
        if (!versions?.ok) throw new Error('无法核实历史规则，请重新调查。')
        const resolve = historicalRuleResolver(versions.value)
        const rows = useStore.getState().trades
        const ownership=timingOwnershipIndex(rows)
        for (const item of plan.items.filter(item => selectedIds.includes(item.id))) {
          for (const id of Object.keys(item.timingSources ?? {})) {
            const trade = rows.find(row => row.id === id)
            if (trade && (plan.timingOwnership ? ownership(trade).key !== plan.timingOwnership[id] : ownership(trade).competing)) throw new Error('同品种订单归属已变化，请重新调查。')
            if (!trade || !plan.timingVersions[id] || resolve(plan.timingInstants?.[id] ?? trade.openedAt).version?.id !== plan.timingVersions[id]) throw new Error('本笔交易适用的历史规则已变化，请重新调查。')
          }
        }
      } else if (plan.timingRuleVersion) {
        const current = await api?.readSystemRules?.()
        if (!current?.ok || current.value?.id !== plan.timingRuleVersion) {
          throw new Error('调查使用的交易系统版本已变化或无法读取，请重新核对再执行。')
        }
      }
      const revision = capturePersistedStateRevision()
      const { patch, receipt, writesPlaybook, expectedPlaybook, nextPlaybook } = prepareAgentPlan(plan, selectedIds, options, revision.state)
      const verifyRevision = () => {
        const latest = capturePersistedStateRevision()
        return latest.state.librarySession === plan.librarySession && hasSamePersistedStateRevision(revision, latest)
      }
      if (writesPlaybook) {
        if (!api?.savePlaybook) throw new Error('当前环境无法保存交易系统手册。')
        const settings = await api.getSettings()
        if (!settings.ok) throw new Error(settings.error)
        const actual = settings.value.playbook?.trim() ?? ''
        if (!verifyRevision() || (actual !== expectedPlaybook && actual !== nextPlaybook)) {
          throw new Error('交易系统手册或资料库已变化，请重新预览。')
        }
        if (actual === nextPlaybook) delete receipt.rollback?.playbook
        else {
          const saved = await api.savePlaybook(nextPlaybook, actual)
          if (!saved.ok) throw new Error(saved.error)
          writtenPlaybook = { before: actual, after: nextPlaybook }
        }
      }
      if (!verifyRevision()) throw new Error('资料已变化，请重新查看执行计划。')
      if (Object.keys(patch).length) {
        await writer.commit(pickPersisted({ ...revision.state, ...patch }, revision.shortcutBindings))
        if (!verifyRevision()) {
          const latest = capturePersistedStateRevision()
          await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
          throw new Error('保存期间资料已变化，请重新查看执行计划。')
        }
        writer.publish(() => useStore.setState(patch))
      }
      return { result: { receipt } }
    })
    return receipt
  } catch (error) {
    if (writtenPlaybook && api?.savePlaybook && !(error instanceof DurableStorePublishError)) {
      const restored = await api.savePlaybook(writtenPlaybook.before, writtenPlaybook.after)
      if (!restored.ok) throw new Error('交易系统手册需要核对，请先查看设置中已保存的规则。')
    }
    throw error
  }
}

/** 先核对本批改动的值，其他记录和字段继续使用当前值。 */
export async function undoAgentActionPlan(receipt: AgentExecutionReceipt): Promise<void> {
  if (!receipt.rollback) throw new Error('该历史批次不支持撤销（已超出本次运行会话）。')
  if (receipt.rollback.hasTagRename) {
    throw new Error('含全局标签合并的批次请在设置页标签库中核对或通过备份恢复。')
  }
  if (receipt.undone) return
  const { deltas, playbook } = receipt.rollback
  const restore = (state: ReturnType<typeof useStore.getState>) => {
    if (state.librarySession !== receipt.librarySession) throw new Error('资料库已切换，无法撤销该批次。')
    return applyAgentUndo(agentUndoState(state), deltas)
  }
  const bridge = getJournalBridge()
  if (!bridge) {
    if (playbook) throw new Error('当前环境无法撤销交易系统手册。')
    useStore.setState(restore(useStore.getState()))
    await flushPersistNow()
    return
  }
  const storage = getStorage()
  const api = bridge.reviewAssistant
  const savePlaybook = api?.savePlaybook
  let playbookReverted = false
  try {
    await commitSnapshotBatch({
      source: 'ReviewAssistant', beforeCommit: flushStorageBeforeCutover, persist: snapshot => storage.saveSnapshot(snapshot),
    }, async writer => {
      const revision = capturePersistedStateRevision()
      const next = restore(revision.state)
      if (playbook) {
        if (!api || !savePlaybook) throw new Error('当前环境无法撤销交易系统手册。')
        const settings = await api.getSettings()
        if (!settings.ok) throw new Error(settings.error)
        if ((settings.value.playbook?.trim() ?? '') !== playbook.after) throw new Error('交易系统手册后来有改动，请手动核对。')
        if (!hasSamePersistedStateRevision(revision, capturePersistedStateRevision())) throw new Error('资料已变化，请重新核对。')
        const reply = await savePlaybook(playbook.before, playbook.after)
        if (!reply.ok) throw new Error(reply.error)
        playbookReverted = true
      }
      await writer.commit(pickPersisted({ ...revision.state, ...next }, revision.shortcutBindings))
      const latest = capturePersistedStateRevision()
      if (!hasSamePersistedStateRevision(revision, latest)) {
        await writer.compensate(pickPersisted(latest.state, latest.shortcutBindings))
        throw new Error('保存期间资料已变化，请重新核对。')
      }
      writer.publish(() => useStore.setState(next))
      return { result: {} }
    })
  } catch (error) {
    if (playbook && api && savePlaybook && playbookReverted && !(error instanceof DurableStorePublishError)) {
      const currentSettings = await api.getSettings()
      if (currentSettings.ok && (currentSettings.value.playbook?.trim() ?? '') === playbook.before) {
        const recovered = await savePlaybook(playbook.after, playbook.before)
        if (!recovered.ok) throw new Error('撤销未能完整保存，请在设置中核对交易系统手册。')
      }
    }
    throw error
  }
  for (const id of new Set(deltas.flatMap(delta => delta.trades
    .filter(change => change.before?.note !== change.after?.note && change.before && change.after)
    .map(change => change.id)))) {
    window.dispatchEvent(new CustomEvent(RECORD_ACTION_SAVED, { detail: id }))
  }
}
