import { timingSourceKey } from './entryTiming'
import type { ReviewAnswer } from './contracts'
import { countInQuestion } from './cohortReview'
import { reviewNoteContent } from '@/lib/reviewCompletion'
import { isExecutedClosed } from '@/lib/tradeStatus'
import type { Trade } from '@/data/trades'
import type { AgentActionItem, AgentActionPayload } from './agentActionPlan'
import { requestsSeparateOperation } from './manualReviewEvidence'
import type { RichReviewAnswer } from './agentContracts'
import { executeAssistantTool, type ToolExecutionEnv, type ToolExecutionSideEffects } from './assistantTools'
import type { AssistantQuestionPlan } from './assistantQuestion'
import type { AssistantContext } from './conversationEvidence'

/** 常见的「找缺项并加标签」整句直达完整本地结果。其他组合交给模型规划。 */
export function planMissingReviewTag(question: AssistantQuestionPlan, context: AssistantContext, env: ToolExecutionEnv): RichReviewAnswer | undefined {
  const match = /^(?:请|帮我)?\s*(?:找出|筛出|筛选|看看)(本周|这周|上周|当前列表|当前范围|当前勾选)\s*(?:所有|全部)?\s*缺(?:少)?(复盘正文|截图)的(?:已平仓)?(?:交易|记录|案例)[，, ]*(?:并|再)?(?:给它们|给这些记录|把它们)?(?:都)?(?:加上|添加|打上)\s*[“「"『]([^”」"』\n]{1,32})[”」"』]\s*(?:标签)?(?:[，, ]+正文我(?:自己|亲自)写)?[。！!]?$/u.exec(question.question)
  if (!match) return undefined
  const [, target, gap, tag] = match
  const selected = target === '当前勾选' ? new Set(env.selectedIds ?? []) : null
  if (selected && !selected.size) return {
    blocks: [{ text: '请先勾选要整理的记录。', evidence: [], verified: true }], actions: [],
  }
  const targetScope = question.scope
  const scoped = new Map<string, Trade>((context.auditedTrades ?? []).map(trade => [trade.id, trade]))
  if (targetScope.kind === 'week') {
    for (const row of context.weeklyReadiness?.rows ?? []) {
      if (!row.provisional) scoped.set(row.trade.id, row.trade)
    }
  }
  const missing = [...scoped.values()].filter(trade => {
    if (selected && !selected.has(trade.id)) return false
    if (question.question.includes('已平仓') && !isExecutedClosed(trade.status)) return false
    const note = reviewNoteContent(trade.note)
    return gap === '复盘正文' ? !note.hasText : note.imageCount === 0
  })
  const effects = localEffects(missing)
  const sampleIds = new Set(missing.slice(0, 8).map(trade => trade.id))
  const aliases = Object.keys(context.tradesByAlias).filter(key => sampleIds.has(context.tradesByAlias[key].id))
  const proposal = missing.length && JSON.parse(executeAssistantTool(
    'plan_update_trades', JSON.stringify({ resultSet: 'LOCAL', addTags: [tag] }), env, effects,
  ))
  return {
    blocks: [{ text: proposal
      ? proposal.error ?? `找到 ${missing.length} 条缺少${gap}的记录，已准备标签修改。`
      : `当前范围没有缺少${gap}的匹配记录。`, verified: true, evidence: aliases }],
    actions: [],
    ...localPlan(effects, env),
  }
}

export function planTimingMarks(question: string, conflictIds: string[], env: ToolExecutionEnv,
  source?: { drill?: ReviewAnswer['timingDrill']; byAlias: AssistantContext['tradesByAlias']; timingSources?: Record<string,string>; starredIds: readonly string[] }): RichReviewAnswer | undefined {
  const clauses = question.trim().replace(/[。！!]$/u, '').split(/\s*(?:[，,；;。]\s*(?:再|并且|同时|并)?|并且|同时|并把|并给)\s*/u)
  const tagRequest = /^(?:请|帮我)?(?:把|给|将)?(?:刚才|上面|刚刚)?(?:的)?(?:那|这)?([两一二三四五六七八九十\d]+|几|些)?笔(?:时序冲突|挂早|提前挂单)?(?:的)?(?:记录|交易)?(?:都)?(?:标出来|做个标记|(?:加上?|打上|添加)[「“"]([^」”"\n]{1,32})[」”"]标签|(?:加上?|打上|添加)([\p{L}\d]{1,12})标签)$/u.exec(clauses[0])
  if (!tagRequest || clauses.length > 2) return
  const starRequest = clauses[1] && /^(?:给|把|将)?(?:其中)?第([两一二三四五六七八九十\d]+)笔(?:记录|交易)?(?:加入星标|加上星标|加星标|标星)$/u.exec(clauses[1])
  if (clauses.length === 2 && !starRequest) return
  const answer = (text: string): RichReviewAnswer => ({blocks:[{text,evidence:[],verified:true}],actions:[]})
  if (source?.drill && source.drill.focus !== 'conflict' && !/时序冲突|挂早|提前挂单/u.test(clauses[0])) {
    return answer('刚才查看的是调查中的另一组记录。要标记挂早的交易，请明确指定「时序冲突的交易」。')
  }
  const remaining = new Map(env.trades.filter(t => !t.deletedAt).map(t => [t.id, t]))
  const rows = conflictIds.flatMap(id => remaining.get(id) ?? [])
  const count = tagRequest[1] && countInQuestion(tagRequest[1])
  if (!rows.length || rows.length !== conflictIds.length || (typeof count === 'number' && count !== rows.length)) {
    return answer('上次调查中可标记的时序冲突共有 ' + rows.length + ' 笔，请核对数量和原记录。')
  }
  if (source && rows.some(row => !source.byAlias[row.ref] || (source.timingSources?.[row.id] ?? timingSourceKey(source.byAlias[row.ref])) !== timingSourceKey(row))) {
    return answer('上次调查的交易或原图已变化，请重新核对时序后再标记。')
  }
  const ordinal = starRequest ? countInQuestion(starRequest[1]) : undefined
  const star = ordinal ? rows[ordinal - 1] : undefined
  if (starRequest && (!star || star.tradeKind === 'case')) return answer('这组交易中没有可按该序号加星标的交易，请核对记录。')
  const tag = tagRequest[2] ?? tagRequest[3] ?? '挂单提前'
  const targets = rows.filter(t => !t.tags.includes(tag))
  const effects = localEffects(targets)
  const add = (records: Trade[], patch: { addTags: string[] } | { starred: true }) => {
    effects.resultSets!.set('LOCAL', records)
    const result = JSON.parse(executeAssistantTool('plan_update_trades', JSON.stringify({resultSet:'LOCAL', ...patch}), env, effects))
    if (!result.error) {
      const item = effects.actionItems.at(-1)!
      item.timingSources = Object.fromEntries(records.map(row => [row.id, timingSourceKey(row)]))
    }
    return result.error as string | undefined
  }
  if (targets.length) {
    const error = add(targets, {addTags:[tag]})
    if (error) return answer(error)
  }
  if (star && !source?.starredIds.includes(star.id)) {
    const error = add([star], {starred:true})
    if (error) return answer(error)
  }
  if (!effects.actionItems.length) return answer('这些记录已经有「' + tag + '」标签。' + (star ? star.ref + ' 已有星标。' : ''))
  const refs = rows.map(t => t.ref).join('、')
  return {...answer(`时序冲突的 ${rows.length} 笔：${refs}。标签「${tag}」${targets.length ? '待添加 ' + targets.length + ' 笔' : '已齐全'}。` +
    (star ? `第 ${ordinal} 笔 ${star.ref} ${source?.starredIds.includes(star.id) ? '已有星标' : '待加星标'}。` : '')), ...localPlan(effects, env)}
}

function localEffects(rows: Trade[] = []): ToolExecutionSideEffects {
  return { charts: [], referencedTrades: [], actionItems: [], resultSets: new Map([['LOCAL', rows]]) }
}

function localPlan(effects: ToolExecutionSideEffects, env: ToolExecutionEnv): Pick<RichReviewAnswer, 'rich'> {
  if (!effects.actionItems.length) return {}
  return { rich: { actionPlan: { id: 'plan-' + crypto.randomUUID(), librarySession: env.librarySession, items: effects.actionItems } } }
}

export function usesSelectedRecords(question: string) {
  return /勾选|选中/.test(question) && !/未勾选|未选中|没(?:有)?勾选|取消勾选|全选|反选|勾选.{0,8}(?:以外|之外)/.test(question)
}

export function isReadOnlyAssistantRequest(question: string) {
  return /^(?:请)?\s*(?:只|仅)(?:想)?(?:看|查|检查|核对)|(?:先不(?:要)?|别|不要|无需|不用)(?:自动|直接|帮我|给我|先){0,3}(?:补录|补上|补进去|保存|写入|修改|填写|更新)/.test(question)
}

const noteClarifier = '要记成随记的是哪段想法？可以直接发我原文。'
const ruleClarifier = '以后需要遵循哪条规则？可以直接发我规则原文。'

// 只接受能完整解析的独立子句，避免把后续要求当作随记正文。
export function planRecordOperations(question: string, trade: Trade, env: ToolExecutionEnv): RichReviewAnswer | undefined {
  const parts = question.replace(/[。！!]+$/u, '').split(/(?:[。；;，,]\s*(?:然后|并且|同时|并|再)?|然后|并且|同时|并把|并给)/u)
  const effects = localEffects([trade])
  const labels: string[] = []
  for (const part of parts) {
    const clause = part.trim().replace(/^(?:请|帮我|再)/u, '')
    const tag = /^(?:给|把)?(?:这笔|当前记录)(?:交易)?(?:加上|添加|打上)[「“『"]([^」”』"\n]{1,32})[」”』"]标签$/u.exec(clause)
    const star = /^(?:把|给)?(?:这笔|当前记录)(?:交易)?(加入|加上|取消|移除)星标$/u.exec(clause)
    const note = /^新建(?:一条)?随记[：:]?\s*(.+)$/u.exec(clause)
    let result: string
    if (tag || star) {
      const patch = tag ? { addTags: [tag[1]] } : { starred: /加入|加上/.test(star![1]) }
      result = executeAssistantTool('plan_update_trades', JSON.stringify({ resultSet: 'LOCAL', ...patch }), env, effects)
    } else if (note) {
      result = executeAssistantTool('plan_create_quick_note', JSON.stringify({ title: '盘后随记', contentMarkdown: note[1] }), env, effects)
    } else return undefined
    if (JSON.parse(result).error) return undefined
    const item = effects.actionItems.at(-1)
    if (item && (tag || star)) item.title = trade.ref + ' · ' + item.diffs.map(diff => diff.label + ' ' + diff.after).join('、')
    labels.push(clause)
  }
  return { blocks: [{ text: '已准备' + labels.length + '项操作。' + labels.join('；'), verified: true, evidence: [] }], actions: [], ...localPlan(effects, env) }
}

export function planNamedAssistantOperation(
  question: string, env: ToolExecutionEnv, previousUserQuestion?: string, previousAnswer?: string,
): RichReviewAnswer | undefined {
  const answer = (text: string, effects: ToolExecutionSideEffects = localEffects()): RichReviewAnswer =>
    ({ blocks: [{ text, verified: true, evidence: [] }], actions: [], ...localPlan(effects, env) })
  const plan = (tool: string, args: object, text: string, effects = localEffects()) => {
    const result = JSON.parse(executeAssistantTool(tool, JSON.stringify(args), env, effects))
    return answer(result.error ?? text, effects)
  }
  const selectedTag = /^(?:请|帮我)?\s*把(?:当前)?勾选(?:的)?(?:记录|交易|案例)上(?:的)?[“「"『]([^”」"』]+)[”」"』](错因)?标签(?:去掉|移除|删除)[。！!]?$/.exec(question)
  const libraryTag = /^(?:请|帮我)?\s*(?:从|在)(?:全局)?标签库(?:中|里)?(?:删除|移除)[“「"『]([^”」"』]+)[”」"』](错因|普通)?(?:标签)?[。！!]?$/.exec(question)
  if (selectedTag) {
    const [, tag, mistag] = selectedTag
    const selected = new Set(env.selectedIds ?? [])
    const rows = env.trades.filter(trade => !trade.deletedAt && selected.has(trade.id))
    if (!rows.length) return answer('请先勾选要移除标签的记录。')
    const normal = rows.filter(trade => trade.tags.includes(tag))
    const mistake = rows.filter(trade => trade.mistakeTags.includes(tag))
    if (!mistag && normal.length && mistake.length) return answer(`勾选记录里同时有普通和错因标签「${tag}」，请指定要移除哪一种。`)
    const targets = mistag || !normal.length ? mistake : normal
    if (!targets.length) return answer(`勾选记录中没有匹配的标签「${tag}」。`)
    const patch = targets === mistake ? { removeMistakeTags: [tag] } : { removeTags: [tag] }
    return plan('plan_update_trades', { resultSet: 'LOCAL', ...patch },
      `已准备移除 ${targets.length} 条勾选记录上的标签「${tag}」。`, localEffects(targets))
  }
  if (libraryTag) {
    const [, tag, kind] = libraryTag
    return plan('plan_delete_tag', { tag, ...(kind && { tagKind: kind === '错因' ? 'mistake' : 'normal' }) },
      `请核对标签「${tag}」的全库影响范围。`)
  }

  const note = /^(?:请|帮我)?\s*(?:记(?:成)?一?条?随记|新建(?:一条)?随记)[：:]\s*(.+)$/s.exec(question)
  const rule = /^(?:请|帮我)?\s*(?:记住(?:这条)?规则|(?:把|将)(?:这条)?规则(?:记入|加到)手册)[：:]\s*(.+)$/s.exec(question)
  const notesFromContext = /^(?:请|帮我)?\s*把(?:这个|刚才的|上面那个)想法记成随记[。！!]?$/.test(question)
  const ruleFromContext = /^(?:以后|今后)复盘都?按这条规则提醒我[。！!]?$/.test(question)
  if ((note || rule) && /(?:[。；;，,]\s*(?:然后|再|并|同时)?|然后|同时)(?:给|把|将)?(?:这笔|当前记录|它).{0,12}(?:标签|星标)/u.test(question)) return undefined
  if (note || notesFromContext) {
    const content = note?.[1] ?? /^(?:我的)?想法[：:]\s*(.+)$/s.exec(previousUserQuestion ?? '')?.[1]
    if (!content?.trim()) return answer(noteClarifier)
    return plan('plan_create_quick_note', { title: '盘后随记', contentMarkdown: content }, '已准备新建随记。')
  }
  if (rule || ruleFromContext) {
    const content = rule?.[1] ?? /^(?:我的)?规则[：:]\s*(.+)$/s.exec(previousUserQuestion ?? '')?.[1]
    if (!content?.trim()) return answer(ruleClarifier)
    return plan('plan_update_playbook', { mode: 'append', content }, '已准备将这条规则追加到交易系统手册。')
  }
  const suppliedNote = /^(?:我的)?想法[：:]\s*(.+)$/s.exec(question)?.[1]
  const suppliedRule = /^(?:我的)?规则[：:]\s*(.+)$/s.exec(question)?.[1]
  const plainContinuation = !/[？?]|多少|什么|哪[些笔条个]|怎么|如何|有无|有没有/.test(question) &&
    !/^(?:不(?:用了|用|要)|取消|算了|帮我|请|只看|查|打开|对比|统计|切换|核对|检查|看一下|分析|列出|找出|筛出|盘点)/.test(question)
  if (previousAnswer === noteClarifier && (suppliedNote || (!suppliedRule && plainContinuation))) {
    return plan('plan_create_quick_note', { title: '盘后随记', contentMarkdown: suppliedNote ?? question }, '已准备新建随记。')
  }
  if (previousAnswer === ruleClarifier && (suppliedRule || (!suppliedNote && plainContinuation))) {
    return plan('plan_update_playbook', { mode: 'append', content: suppliedRule ?? question }, '已准备将这条规则追加到交易系统手册。')
  }
  return undefined
}

const namedGoals: ReadonlyArray<[RegExp, AgentActionPayload['kind']]> = [
  [/(?:新建|记成|写成|记)(?:一条)?随记/u, 'create_quick_note'],
  [/(?:整理|更新|保存).{0,8}下周行动/u, 'fill_weekly_review'],
  [/(?:追加|记入|加入|写进).{0,6}手册/u, 'update_playbook'],
  [/(?:从|在)(?:全局)?标签库.{0,5}(?:删除|移除)/u, 'delete_tag'],
]

export function missingPlannedOperations(question: string, items: readonly AgentActionItem[]): string[] {
  if (!requestsSeparateOperation(question)) return []
  const missing = new Set<string>()
  for (const [pattern, kind] of namedGoals) {
    const match = pattern.exec(question)
    if (match && !items.some(item => item.payload.kind === kind)) missing.add(match[0])
  }
  const patches = items.flatMap(({ payload }) => payload.kind === 'update_trades' ? [payload.patch] : [])
  for (const star of question.matchAll(/(加入|加上|取消|移除)星标/gu)) {
    if (!patches.some(patch => patch.starred === /加入|加上/.test(star[1]))) missing.add(star[0])
  }
  for (const tag of question.matchAll(/(?:加上|添加|打上)[「“『"]([^」”』"]+)[」”』"]标签/gu)) {
    if (!patches.some(patch => patch.addTags?.includes(tag[1]))) missing.add(tag[0])
  }
  return [...missing]
}
