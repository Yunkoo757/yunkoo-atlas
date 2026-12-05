import { createQuickNote, type QuickNote } from '@/data/quickNotes'
import type { Conviction, MissReason, ReviewStatus, Trade, TradeSide } from '@/data/trades'
import { createWeeklyReview, formatWeeklyReviewRange, weekEndFor, type WeeklyReview } from '@/data/weeklyReviews'
import { commitTagLibraryChange } from '@/lib/commitTagLibraryChange'
import { commitSnapshotBatch, DurableStorePublishError } from '@/lib/committedPublish'
import { previewTagRename } from '@/lib/tagLibrary'
import type { TagKind } from '@/lib/tags'
import { stageContainsWeeklyReviewPeriod } from '@/lib/weeklyReviewPeriod'
import { flushStorageBeforeCutover } from '@/storage/cutover'
import { flushPersistNow } from '@/storage/persist'
import { getStorage } from '@/storage/provider'
import { getJournalBridge } from '@/storage/runtime'
import { pickPersisted } from '@/storage/snapshotProjection'
import { capturePersistedStateRevision, hasSamePersistedStateRevision } from '@/store/persistedRevision'
import { useStore } from '@/store/useStore'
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
}

export interface AgentActionPlan {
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

/** 执行用户已选的 Agent 操作，并记录本批可撤销的变更。 */
export async function executeAgentActionPlan(
  plan: AgentActionPlan,
  selectedIds: readonly string[],
  options: { autoExecuted?: boolean; currentPlaybook?: string } = {},
): Promise<AgentExecutionReceipt> {
  const stateBefore = useStore.getState()
  if (stateBefore.librarySession !== plan.librarySession) {
    throw new Error('资料库已切换，请重新生成执行计划。')
  }
  const chosenSet = new Set(selectedIds)
  const items = plan.items.filter(item => chosenSet.has(item.id))
  if (!items.length) throw new Error('请至少勾选一项要执行的操作。')

  const rollback: NonNullable<AgentExecutionReceipt['rollback']> = { deltas: [] }
  let undoStart = agentUndoState(stateBefore)
  const recordUndoSegment = () => {
    const end = agentUndoState(useStore.getState())
    rollback.deltas.push(agentUndoDelta(undoStart, end))
    undoStart = end
  }

  const summaryLines: string[] = []
  const createdTradeIds: string[] = []
  const createdQuickNoteIds: string[] = []
  const touchedNoteTradeIds: string[] = []
  let storeMutated = false

  for (const item of items) {
    const state = useStore.getState()
    if (state.librarySession !== plan.librarySession) throw new Error('资料库已切换，请重新生成执行计划。')
    const payload = item.payload

    if (payload.kind === 'update_trades') {
      let updatedCount = 0
      for (const id of payload.tradeIds) {
        const trade = state.trades.find(t => t.id === id && !t.deletedAt)
        if (!trade) continue
        const patch: Record<string, unknown> = {}
        if (payload.patch.session !== undefined) patch.session = payload.patch.session
        if (payload.patch.timeframe !== undefined) patch.timeframe = payload.patch.timeframe
        if (payload.patch.strategyId !== undefined) patch.strategyId = payload.patch.strategyId
        if (payload.patch.psychology !== undefined) patch.psychology = payload.patch.psychology
        if (payload.patch.conviction !== undefined) patch.conviction = payload.patch.conviction
        if (payload.patch.reviewStatus !== undefined) patch.reviewStatus = payload.patch.reviewStatus
        if (payload.patch.addTags?.length || payload.patch.removeTags?.length) {
          patch.tags = mergeTags(trade.tags, payload.patch.addTags, payload.patch.removeTags)
        }
        if (payload.patch.addMistakeTags?.length || payload.patch.removeMistakeTags?.length) {
          patch.mistakeTags = mergeTags(trade.mistakeTags, payload.patch.addMistakeTags, payload.patch.removeMistakeTags)
        }
        if (Object.keys(patch).length > 0) {
          state.updateTradeData(id, patch)
          storeMutated = true
        }
        if (payload.patch.starred !== undefined && trade.tradeKind !== 'case') {
          const isNow = useStore.getState().isStarred(id)
          if (isNow !== payload.patch.starred) {
            state.toggleStar(id)
            storeMutated = true
          }
        }
        if (payload.patch.focusCase !== undefined && trade.tradeKind === 'case') {
          const isNow = useStore.getState().isCaseFocused(id)
          if (isNow !== payload.patch.focusCase) {
            state.toggleCaseFocus(id)
            storeMutated = true
          }
        }
        updatedCount++
      }
      summaryLines.push(`${item.title}（已更新 ${updatedCount} 条）`)
      continue
    }

    if (payload.kind === 'append_trade_note') {
      const trade = state.trades.find(t => t.id === payload.tradeId && !t.deletedAt)
      if (!trade) throw new Error(`记录 ${payload.tradeRef} 已不存在。`)
      const html = markdownToSafeHtml(payload.noteMarkdown)
      const nextNote = trade.note.trim() ? `${trade.note}\n${html}` : html
      state.updateNote(trade.id, nextNote)
      if (payload.addTags?.length || payload.addMistakeTags?.length) {
        state.updateTradeData(trade.id, {
          ...(payload.addTags?.length ? { tags: mergeTags(trade.tags, payload.addTags) } : {}),
          ...(payload.addMistakeTags?.length ? { mistakeTags: mergeTags(trade.mistakeTags, payload.addMistakeTags) } : {}),
        })
      }
      touchedNoteTradeIds.push(trade.id)
      storeMutated = true
      summaryLines.push(`已追加复盘正文至 ${payload.tradeRef}`)
      continue
    }

    if (payload.kind === 'create_trade') {
      const nowIso = new Date().toISOString()
      const newId = crypto.randomUUID()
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
        note: payload.noteMarkdown ? markdownToSafeHtml(payload.noteMarkdown) : '',
        activities: [{ id: crypto.randomUUID(), kind: 'create', timestamp: nowIso }],
      }
      const res = state.upsertTrade(newTrade)
      if (res !== 'updated') throw new Error(`无法创建记录 ${ref}（受阶段或风控限制）。`)
      createdTradeIds.push(newId)
      storeMutated = true
      summaryLines.push(`已创建 ${ref}（${newTrade.symbol} · ${payload.status === 'missed' ? '错过机会' : '计划中'}）`)
      continue
    }

    if (payload.kind === 'create_case') {
      const created = state.createReviewCaseFromTrade(payload.sourceTradeId)
      if (created.status !== 'created') throw new Error(`记录 ${payload.sourceRef} 无法提炼为案例。`)
      const caseId = created.reviewCase.id
      state.updateNote(caseId, `<h2>${payload.title}</h2>\n${markdownToSafeHtml(payload.noteMarkdown)}`)
      if (payload.addTags?.length || payload.addMistakeTags?.length) {
        state.updateTradeData(caseId, {
          ...(payload.addTags?.length ? { tags: mergeTags(created.reviewCase.tags, payload.addTags) } : {}),
          ...(payload.addMistakeTags?.length ? { mistakeTags: mergeTags(created.reviewCase.mistakeTags, payload.addMistakeTags) } : {}),
        })
      }
      createdTradeIds.push(caseId)
      storeMutated = true
      summaryLines.push(`已提炼新案例 ${created.reviewCase.ref}（源自 ${payload.sourceRef}）`)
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
      const htmlAdd = payload.contentMarkdown ? markdownToSafeHtml(payload.contentMarkdown) : ''
      const nextContent = htmlAdd
        ? (base.contentHtml.trim() ? `${base.contentHtml}\n${htmlAdd}` : htmlAdd)
        : base.contentHtml
      const updated: WeeklyReview = {
        ...base,
        contentHtml: nextContent,
        ...(payload.executionScore !== undefined ? { executionScore: payload.executionScore } : {}),
        ...(payload.riskScore !== undefined ? { riskScore: payload.riskScore } : {}),
        ...(payload.emotionScore !== undefined ? { emotionScore: payload.emotionScore } : {}),
        ...(payload.strengthTags?.length ? { strengthTags: mergeTags(base.strengthTags, payload.strengthTags) } : {}),
        ...(payload.mistakeTags?.length ? { mistakeTags: mergeTags(base.mistakeTags, payload.mistakeTags) } : {}),
        ...(payload.commitmentText !== undefined ? { commitmentText: payload.commitmentText } : {}),
        ...(payload.commitmentCriteria !== undefined ? { commitmentCriteria: payload.commitmentCriteria } : {}),
        updatedAt: new Date().toISOString(),
      }
      state.upsertWeeklyReview(updated)
      storeMutated = true
      summaryLines.push(`已填充 ${formatWeeklyReviewRange(payload.weekStart)} 周复盘草稿`)
      continue
    }

    if (payload.kind === 'create_quick_note') {
      const note = createQuickNote(new Date())
      const fullNote: QuickNote = {
        ...note,
        title: payload.title.trim().slice(0, 80),
        titleMode: 'manual',
        contentHtml: markdownToSafeHtml(payload.contentMarkdown),
        pinned: Boolean(payload.pinned),
      }
      state.upsertQuickNote(fullNote)
      createdQuickNoteIds.push(fullNote.id)
      storeMutated = true
      summaryLines.push(`已新建随记「${fullNote.title}」`)
      continue
    }

    if (payload.kind === 'rename_tag') {
      const preview = previewTagRename(useStore.getState(), payload.tagKind, payload.from, payload.to)
      await commitTagLibraryChange({ type: 'rename', preview }, plan.librarySession)
      rollback.hasTagRename = true
      undoStart = agentUndoState(useStore.getState())
      summaryLines.push(`已合并/重命名标签「${payload.from} → ${payload.to}」`)
      continue
    }

    if (payload.kind === 'delete_tag') {
      const targetName = payload.tag.trim()
      let clearedTrades = 0
      if (payload.removeFromTrades) {
        const field = payload.tagKind === 'mistake' ? 'mistakeTags' : 'tags'
        const targetSet = new Set(payload.affectedTradeIds)
        for (const trade of useStore.getState().trades) {
          if (trade.deletedAt) continue
          if (targetSet.size > 0 && !targetSet.has(trade.id)) continue
          const currentTags = trade[field] ?? []
          if (!currentTags.some(t => t.trim() === targetName)) continue
          const nextTags = currentTags.filter(t => t.trim() !== targetName)
          useStore.getState().updateTradeData(trade.id, { [field]: nextTags })
          clearedTrades++
          storeMutated = true
        }
      }
      if (payload.removeFromPresets) {
        if (payload.tagKind === 'mistake') {
          useStore.getState().removeMistakeTagPreset(targetName)
        } else {
          useStore.getState().removeTagPreset(targetName)
        }
        storeMutated = true
      }
      const parts: string[] = []
      if (payload.removeFromTrades) parts.push(`已从 ${clearedTrades} 条记录移除`)
      if (payload.removeFromPresets) parts.push('已从标签库预设删除')
      summaryLines.push(`标签「${targetName}」：${parts.join('，') || '已完成清理'}`)
      continue
    }

    if (payload.kind === 'move_to_trash') {
      state.removeTrades(payload.tradeIds)
      storeMutated = true
      summaryLines.push(`已将 ${payload.tradeRefs.join('、')} 移入回收站（可随时恢复）`)
      continue
    }

    if (payload.kind === 'update_playbook') {
      const api = getJournalBridge()?.reviewAssistant
      if (!api?.savePlaybook) throw new Error('当前环境无法保存交易系统手册。')
      recordUndoSegment()
      const settings = await api.getSettings()
      if (!settings.ok) throw new Error(settings.error)
      const prev = settings.value.playbook?.trim() ?? ''
      const expected = rollback.playbook?.after ?? options.currentPlaybook?.trim() ?? ''
      if (prev !== expected || useStore.getState().librarySession !== plan.librarySession) {
        throw new Error('交易系统手册或资料库已变化，请重新预览。')
      }
      const nextText = payload.mode === 'replace'
        ? payload.content.trim()
        : (prev ? `${prev}\n${payload.content.trim()}` : payload.content.trim())
      const reply = await api.savePlaybook(nextText)
      if (!reply.ok) throw new Error(reply.error)
      rollback.playbook = { before: rollback.playbook?.before ?? prev, after: nextText }
      undoStart = agentUndoState(useStore.getState())
      summaryLines.push(payload.mode === 'replace' ? '已更新交易系统手册（Playbook）' : '已将新规则记入交易系统手册（Playbook）')
      continue
    }
  }

  if (!rollback.hasTagRename) recordUndoSegment()
  if (storeMutated) {
    await flushPersistNow()
    if (typeof window !== 'undefined') {
      for (const id of touchedNoteTradeIds) {
        window.dispatchEvent(new CustomEvent(RECORD_ACTION_SAVED, { detail: id }))
      }
    }
  }

  return {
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
        const reply = await savePlaybook(playbook.before)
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
        const recovered = await savePlaybook(playbook.after)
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
