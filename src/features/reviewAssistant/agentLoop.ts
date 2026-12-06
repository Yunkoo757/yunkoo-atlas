import { requestedRecordRefs, type ReviewAnswer, type ReviewAnswerBlock, type ReviewProposedAction } from './contracts'
import { AGENT_MESSAGE_LIMIT, AGENT_STEP_TOOL_CALL_LIMIT } from './agentContracts'
import type {
  AgentContentPart, AgentExecutionMode, AgentMessage, AgentStepRequest, AgentStepResponse, AgentThinkingMode, RichReviewAnswer,
} from './agentContracts'
import type { AssistantContext, AssistantScope } from './conversationEvidence'
import {
  ASSISTANT_AGENT_TOOLS, executeAssistantTool, TOOL_STEP_LABELS,
  type ToolExecutionEnv, type ToolExecutionSideEffects,
} from './assistantTools'
import { executeAgentActionPlan, type AgentActionPlan, type AgentExecutionReceipt } from './agentActionPlan'
import { buildTraderMemorySummary } from './traderMemory'
import { hasStopLineEvidence, stopLineDraft } from './stopLinePolicy'
import { answerDirectAgentMetric, filterModelFinancialClaims } from './verifiedAgentFacts'
import { isReadOnlyAssistantRequest } from './assistantBatchIntent'
import type { AssistantQuestionFocus } from './assistantQuestion'
import { missingPlannedOperations } from './assistantBatchIntent'
import { requestsAtlasOperation, requestsSeparateOperation } from './manualReviewEvidence'
import { DurableStorePublishError } from '@/lib/committedPublish'
import { assistantMarkdownSections } from './assistantMarkdown'
import { weekEndFor } from '@/data/weeklyReviews'
import { acknowledgeFeedback, feedbackModelInstructions, feedbackOpening, matchedFeedbackOpening, type FeedbackCitation } from './feedbackMemory'

const MAX_TOOL_ROUNDS = 10
const SAMPLE_RECORDS_MAX_CHARS = 9000
const SELECTED_REF_SAMPLE_SIZE = 8

export interface AgentLoopParams {
  requestId: string
  question: string
  scopeLabel: string
  context: AssistantContext
  scope?: AssistantScope
  focus?: Pick<AssistantQuestionFocus, 'facets' | 'symbols'>
  history: { question: string; answer: string }[]
  customPrompt?: string
  playbook?: string
  visionImages?: string[]
  thinkingMode?: AgentThinkingMode
  executionMode?: AgentExecutionMode
  feedback?: readonly FeedbackCitation[]
  env: ToolExecutionEnv
  callStep: (step: AgentStepRequest) => Promise<AgentStepResponse>
  onProgress: (label: string) => void
  isAborted: () => boolean
}

function tryParseStructuredReply(raw: string): {
  blocks?: { title?: string; text: string; evidence?: string[] }[]
  actions?: { action: string; criteria: string; evidence?: string[] }[]
  followUps?: string[]
  appliedFeedback?: unknown
} | null {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim()
  const candidate = fenced ?? trimmed
  if (!candidate.startsWith('{')) return null
  try {
    const parsed = JSON.parse(candidate) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.blocks)) return null
    const blocks = parsed.blocks.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const obj = item as Record<string, unknown>
      if (typeof obj.text !== 'string' || !obj.text.trim()) return []
      return [{
        ...(typeof obj.title === 'string' && obj.title.trim() ? { title: obj.title.trim().slice(0, 70) } : {}),
        text: obj.text.trim().slice(0, 2600),
        evidence: Array.isArray(obj.evidence) ? obj.evidence.filter((x): x is string => typeof x === 'string') : [],
      }]
    })
    if (!blocks.length) return null
    const actions = Array.isArray(parsed.actions) ? parsed.actions.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const obj = item as Record<string, unknown>
      if (typeof obj.action !== 'string' || !obj.action.trim() || typeof obj.criteria !== 'string' || !obj.criteria.trim()) return []
      return [{
        action: obj.action.trim().slice(0, 500),
        criteria: obj.criteria.trim().slice(0, 500),
        evidence: Array.isArray(obj.evidence) ? obj.evidence.filter((x): x is string => typeof x === 'string') : [],
      }]
    }).slice(0, 3) : []
    const followUps = Array.isArray(parsed.followUps)
      ? parsed.followUps.filter((x): x is string => typeof x === 'string' && Boolean(x.trim()) && x.trim().length <= 100).map(x => x.trim()).slice(0, 2)
      : undefined
    return { blocks, actions, followUps, appliedFeedback: parsed.appliedFeedback }
  } catch {
    return null
  }
}

function parsePlainMarkdownToBlocks(raw: string, hasPlan: boolean): ReviewAnswerBlock[] {
  const cleaned = raw.trim()
  if (!cleaned) return [{ text: hasPlan ? '已核对本次操作范围。' : '这次没有返回可核对的结论，可以重新提问。', evidence: [] }]
  if (/^(?:```(?:json)?\s*)?\{\s*"(?:blocks|actions|followUps)"/i.test(cleaned)) {
    return [{ text: '回复未完整返回，可以重新生成。', evidence: [] }]
  }
  return assistantMarkdownSections(cleaned.slice(0, 16000)).map(text => ({ text, evidence: [] }))
}

/** 运行多步自主规划 + 17 项全应用工具 + 执行计划聚合 Agent 循环 */
export async function runReviewAgentLoop(params: AgentLoopParams): Promise<{
  answer: RichReviewAnswer
  mergedContext: AssistantContext
}> {
  const {
    requestId, question, scopeLabel, context, scope, history, customPrompt, playbook, visionImages,
    thinkingMode = 'fast', executionMode = 'confirm', env, callStep, onProgress, isAborted, feedback = [],
  } = params

  if (isAborted()) throw new Error('已取消本次提问。')
  const exact = !visionImages?.length ? answerDirectAgentMetric(question, context) : undefined
  if (exact) return { answer: { blocks: [exact], actions: [] }, mergedContext: context }

  const offeredRecords: AssistantContext['records'] = []
  let sampleChars = 2
  for (const record of context.records.slice(0, 14)) {
    const chars = JSON.stringify(record).length + 1
    if (sampleChars + chars > SAMPLE_RECORDS_MAX_CHARS) continue
    offeredRecords.push(record)
    sampleChars += chars
  }
  const scopedEnv: ToolExecutionEnv = scope?.kind === 'week'
    ? { ...env, readScope: { stageId: scope.target.stageId, fromDay: scope.target.weekStart,
        toDay: weekEndFor(scope.target.weekStart), symbol: scope.symbol || undefined, facets: params.focus?.facets, symbols: params.focus?.symbols } }
    : scope?.kind === 'workbench' && scope.visibleIds
      ? { ...env, readScope: { recordIds: (context.auditedTrades?.map(trade => trade.id) ?? scope.visibleIds) } }
      : scope?.kind === 'record' ? { ...env, readScope: { recordIds: [scope.tradeId] } } : { ...env }
  const selectedOnly = /勾选|选中/.test(question) && scope?.kind === 'workbench'
  scopedEnv.writePolicy = {
    readOnly: Boolean(feedback.length) || isReadOnlyAssistantRequest(question),
    selectedOnly,
    requiresResultSet: selectedOnly && !requestedRecordRefs(question).length,
    globalTagChanges: /标签库|全库|全局|(?:全部|所有)记录.{0,8}标签/.test(question),
  }

  const memorySummary = buildTraderMemorySummary({
    trades: env.trades,
    strategies: env.strategies,
    weeklyReviews: env.weeklyReviews,
    stageId: scopedEnv.readScope?.stageId ?? env.stageId,
    currentTradingDayKey: env.currentTradingDayKey,
    startHour: env.startHour,
    playbook,
  })

  const selectedIds = new Set(env.selectedIds ?? [])
  const visibleIds = scopedEnv.readScope?.recordIds && new Set(scopedEnv.readScope.recordIds)
  const selectedRefs: string[] = []
  let selectedCount = 0
  if (selectedIds.size) {
    for (const trade of env.trades) {
      if (trade.deletedAt || !selectedIds.has(trade.id) || (visibleIds && !visibleIds.has(trade.id))) continue
      selectedCount++
      if (selectedRefs.length < SELECTED_REF_SAMPLE_SIZE && trade.ref.length <= 80) selectedRefs.push(trade.ref)
    }
  }

  const readOnly = scopedEnv.writePolicy.readOnly
  const tools = readOnly ? ASSISTANT_AGENT_TOOLS.filter(tool =>
    !tool.function.name.startsWith('plan_') && (!feedback.length || tool.function.name !== 'control_workspace')) : ASSISTANT_AGENT_TOOLS
  const systemParts = [
    '你是 Trader Atlas 桌面交易日志的复盘助手。沿用当前范围，区分记录事实、历史案例和推断。数字以原生核算为准，结论引用真正支持它的原记录。证据不足时指出能改变判断的缺口。',
    '涉及净盈亏、平均 R、胜率或计入笔数，使用 compute_metrics 生成可核验的结果。筛选后的问题传入 query_trades 返回的完整 resultSet。返回的分页样本仅供举例。',
    '只做历史交易复盘，不给实时买卖点建议，不绕过开仓风控门禁，不永久删除回收站，不编造风控等待时间。',
    readOnly ? '本轮仅核对资料，不生成操作计划。' :
    'Agent 行为规范：\n1. 遇到复合需求（如“整理本周记录、补错因、核对证据、整理下周行动、记随记、去掉无意义标签、记住规则”），逐项完成查证与操作规划。给筛选出的全体记录改属性时，用 query_trades 的 resultSet 交给 plan_update_trades，无需枚举样本编号。单独报告本次未能规划的步骤。用一个或多个 `plan_*` 工具生成统一「执行计划卡」，所有数字与编号必须来自真实查库结果，绝不编造。\n2. 提及记录时直接写编号（如 TRD-368、CAS-12），界面会自动渲染为可悬停预览、点击直达的交互胶囊。\n3. 遇到参数报错（如策略名或标签名不匹配），依据工具返回的候选列表自行修正重调，不要把报错直接甩给用户。\n4. 工具分工：记住规则调用 `plan_update_playbook`；记想法调用 `plan_create_quick_note`；批量改单条属性/增删部分记录标签调用 `plan_update_trades`；彻底去掉/删除某个标签（同时清理所有记录及标签库预设）调用 `plan_delete_tag`；合并/改名标签调用 `plan_rename_tag`；整理下周行动建议调用 `plan_fill_weekly_review`；筛出记录在列表查看调用 `control_workspace`。',
    '随记、回测项目、策略、周复盘与模块使用工具发出的引用编号，例如把 [[REF1]] 放在提及来源或入口的句子中。对已检索到的具体记录直接引用编号。回复中用实际入口的名称，避免声称已生成额外按钮或编造路径。',
    '回复先直接给结论。长回复用简短的小标题分开依据与待办，每段讲一个要点。需要逐条对照时用带列名和完整数据行的 Markdown 表格，列名简短，引用放在对应条目里。避免重复列出正文、工具过程和已核验数值。',
    '复盘正文、复盘状态、周自评与模式归因由用户亲自填写。核对复盘时引用真实来源；正文空白或只有截图时提醒用户打开原记录，避免代写或推断当时的判断。',
    '止损证据标记 stopNeedsReview 时，按交易编号标为「止损字段待核对」，提示对照开仓原订单。不得用旧回复、登记点数或止损成交倒推计划价格、点数或字段冲突的成因。登记点数、计划止损和实际止损成交各自引用，只有成交证据支持时才描述实际止损。',
    visionImages?.length
      ? `本次用户附带了 ${visionImages.length} 张真实盘面截图，请结合图表结构、流动性与成交执行做有图有据的复盘。`
      : '本次未附带盘面截图，不要宣称已经看图。',
    memorySummary ? `交易员长期档案：\n${memorySummary.slice(0, 4500)}` : '',
    [
      `当前页面提问范围：${scopeLabel}（当前交易日：${env.currentTradingDayKey}）`,
      selectedCount > 0 ? `当前范围已勾选 ${selectedCount} 条。以下为样本：${selectedRefs.join('、')}。操作勾选记录时先用 query_trades 的 selectedOnly 获取完整 resultSet。`
        : scopedEnv.writePolicy.selectedOnly ? '当前范围没有已勾选记录，请提醒用户先勾选。' : '',
      `当前权限模式：${executionMode === 'auto-light' ? '高效模式（L1 轻量可逆操作自动执行并附带撤销回执；L2 操作需确认）' : '确认模式（所有写操作均汇总至执行计划卡待确认）'}`,
      `默认上下文摘要：${JSON.stringify(context.summary)}`,
      `范围内代表性样本（共 ${context.eligibleCount} 条，当前列出 ${offeredRecords.length} 条）：${JSON.stringify(offeredRecords)}`,
    ].filter(Boolean).join('\n'),
    customPrompt ? `用户自定义诊断偏好：\n${customPrompt}` : '',
    feedbackModelInstructions(feedback),
    readOnly ? '完成查证后简要回答，并把来源编号写在相应结论旁。' : '完成所有必要的查库和 `plan_*` 规划后，用清晰简洁的中文总结你的发现与已规划好的操作。如需给出单条周复盘行动草稿或追问建议，可返回 JSON：{"blocks":[{"title":"结论","text":"正文","evidence":["TRD-368"]}],"actions":[{"action":"行动","criteria":"验收标准","evidence":["TRD-368"]}],"followUps":["直接可发送的追问"]}。若已通过 `plan_*` 工具生成执行计划，actions 保持空数组避免重复。',
    feedback.length ? '本次最终回复使用 JSON 对象 {"blocks":[{"text":"结论正文","evidence":[]}],"appliedFeedback":["M1"]}。只写实际采用的反馈编号，未采用时用空数组。' : '',
  ].filter(Boolean)

  const userContent: string | AgentContentPart[] = visionImages?.length
    ? [
        { type: 'text', text: question },
        ...visionImages.map(url => ({ type: 'image_url' as const, image_url: { url, detail: 'auto' as const } })),
      ]
    : question

  const messages: AgentMessage[] = [
    { role: 'system', content: systemParts.join('\n\n') },
    ...history.flatMap(turn => [
      { role: 'user' as const, content: turn.question },
      { role: 'assistant' as const, content: turn.answer },
    ]),
    { role: 'user', content: userContent },
  ]

  const sideEffects: ToolExecutionSideEffects = { charts: [], actionItems: [], referencedTrades: [] }
  const allowedTools = new Set(tools.map(tool => tool.function.name))
  const toolSteps: string[] = []
  const seenSignatures = new Set<string>()
  let finalText = ''
  const unresolvedFailures = new Map<string, { label: string; reason: string; round: number }>()

  let requestedCompletion = false
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    if (isAborted()) throw new Error('已取消本次提问。')
    const allowTools = round < MAX_TOOL_ROUNDS - 1 && messages.length + AGENT_STEP_TOOL_CALL_LIMIT + 1 <= AGENT_MESSAGE_LIMIT
    const step = await callStep({
      id: requestId,
      messages,
      tools: allowTools ? tools : undefined,
      maxTokens: thinkingMode === 'deep' ? 3600 : 2800,
      thinkingMode,
    })
    if (isAborted()) throw new Error('已取消本次提问。')

    if (!step.toolCalls.length || !allowTools) {
      const missing = missingPlannedOperations(question, sideEffects.actionItems)
      if (!readOnly && missing.length && allowTools && !requestedCompletion && round + 2 < MAX_TOOL_ROUNDS && !feedback.length) {
        requestedCompletion = true
        messages.push({ role: 'user', content: '请补全原请求中的剩余操作：' + missing.join('、') + '。仅规划缺失项。' })
        continue
      }
      finalText = step.content
      if (step.toolCalls.length || !allowTools) unresolvedFailures.set('tool_limit', {
        label: '本轮工具调用已到上限', reason: '请核对已生成的计划，剩余步骤可以分开继续。', round,
      })
      break
    }

    const toolCalls = step.toolCalls.slice(0, AGENT_STEP_TOOL_CALL_LIMIT)
    if (toolCalls.length < step.toolCalls.length) unresolvedFailures.set('parallel_limit', {
      label: '部分并行调用尚未完成', reason: '请核对已生成的计划，再补充剩余操作。', round,
    })
    messages.push({
      role: 'assistant',
      content: step.content || null,
      tool_calls: toolCalls,
    })

    for (const call of toolCalls) {
      const signature = `${call.function.name}:${call.function.arguments}`
      const label = TOOL_STEP_LABELS[call.function.name] ?? call.function.name
      toolSteps.push(label)
      onProgress(`第 ${round + 1} 步 · 正在${label}…`)
      let output: string
      if (!allowedTools.has(call.function.name)) {
        output = JSON.stringify({ error: '当前请求不能使用这个工具。' })
      } else if (seenSignatures.has(signature)) {
        output = JSON.stringify({ error: '重复调用了相同参数的工具，请基于已有结果继续下一步或直接总结回复。' })
      } else {
        seenSignatures.add(signature)
        try {
          output = executeAssistantTool(call.function.name, call.function.arguments, scopedEnv, sideEffects)
        } catch {
          output = JSON.stringify({ error: '当前步骤无法读取对应资料，请核对范围和记录后重试。' })
        }
      }
      if (output.startsWith('{"error":')) {
        const failure = JSON.parse(output) as { error: string }
        unresolvedFailures.set(call.function.name, { label, reason: failure.error, round })
      } else {
        const previousFailure = unresolvedFailures.get(call.function.name)
        if (previousFailure && previousFailure.round < round) unresolvedFailures.delete(call.function.name)
      }
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: output,
      })
    }
  }

  // 合并工具查到的交易到别名表
  const mergedTradesByAlias: Record<string, typeof context.tradesByAlias[string]> = { ...context.tradesByAlias }
  const aliasByDisplayRef = new Map<string, string>()
  for (const [alias, trade] of Object.entries(mergedTradesByAlias)) {
    aliasByDisplayRef.set(trade.ref.toUpperCase(), alias)
  }
  let nextIdx = Object.keys(mergedTradesByAlias).length + 1
  const registerTrade = (trade: typeof context.tradesByAlias[string]) => {
    const key = trade.ref.toUpperCase()
    if (aliasByDisplayRef.has(key)) return aliasByDisplayRef.get(key)!
    const alias = `T${nextIdx++}`
    mergedTradesByAlias[alias] = trade
    aliasByDisplayRef.set(key, alias)
    return alias
  }
  const offeredAliases = new Set(offeredRecords.map(row => row.ref))
  for (const trade of sideEffects.referencedTrades) offeredAliases.add(registerTrade(trade))

  const resolveRefs = (rawRefs: string[] | undefined, text: string): string[] => {
    const out: string[] = []
    const add = (token: string) => {
      const upper = token.toUpperCase()
      const alias = mergedTradesByAlias[token] ? token : aliasByDisplayRef.get(upper)
      if (alias && offeredAliases.has(alias) && !out.includes(alias) && out.length < 12) out.push(alias)
    }
    for (const r of rawRefs ?? []) add(r)
    for (const ref of requestedRecordRefs(text)) add(ref)
    return out
  }

  const parsed = tryParseStructuredReply(finalText)
  const reportedFeedback = acknowledgeFeedback(feedback, parsed?.appliedFeedback)
  let blocks: ReviewAnswerBlock[]
  let actions: ReviewProposedAction[] = []
  let followUps: string[] | undefined

  if (parsed?.blocks?.length) {
    blocks = parsed.blocks.map(b => ({
      ...(b.title ? { title: b.title } : {}),
      text: b.text,
      evidence: resolveRefs(b.evidence, `${b.title ?? ''} ${b.text}`),
    }))
    actions = (parsed.actions ?? []).map(a => ({
      action: a.action,
      criteria: a.criteria,
      evidence: resolveRefs(a.evidence, `${a.action} ${a.criteria}`),
    }))
    followUps = parsed.followUps
  } else {
    blocks = parsePlainMarkdownToBlocks(finalText, sideEffects.actionItems.length > 0).map(b => ({
      ...b,
      evidence: resolveRefs([], `${b.title ?? ''} ${b.text}`),
    }))
  }
  const openings = feedback.map(item => ({ item, opening: feedbackOpening(item) }))
  const verifiedOpening = openings.flatMap(({ opening }) => opening ? [opening] : [])
    .map(opening => matchedFeedbackOpening(blocks[0]?.text ?? '', opening)).find(Boolean)
  blocks = blocks.map((block, index) => filterModelFinancialClaims(block, offeredRecords, index === 0 ? verifiedOpening : undefined))

  if (hasStopLineEvidence(context.summary) && /停做线|连亏|重进/.test(question) && actions.length) {
    const stopRefs = context.records.filter(r => r.afterStop).map(r => r.ref).slice(0, 8)
    actions = [stopLineDraft(stopRefs)]
  }

  // 组装统一执行计划卡；若用户选择「高效模式」且本次计划全部为 L1 轻量可逆项，则自动执行并附带一键撤销回执
  let actionPlan: AgentActionPlan | undefined
  let executionReceipt: AgentExecutionReceipt | undefined
  if (sideEffects.actionItems.length > 0) {
    actionPlan = {
      id: `plan-${requestId}`,
      librarySession: env.librarySession,
      items: sideEffects.actionItems,
    }
    const allLight = actionPlan.items.every(item => item.risk === 'L1')
    const missing = missingPlannedOperations(question, sideEffects.actionItems)
    if (missing.length) {
      blocks = [{ title: '计划仍有漏项', text: '尚未规划' + missing.join('、') + '。已准备的操作可在计划中查看。', evidence: [], verified: true }]
    }
    if (executionMode === 'auto-light' && allLight && !missing.length && !unresolvedFailures.size && !(requestsSeparateOperation(question) && /核对|复盘正文|找出|筛出|筛选|随记|下周行动|手册/.test(question))) {
      try {
        onProgress(`正在自动执行 ${actionPlan.items.length} 项轻量操作…`)
        executionReceipt = await executeAgentActionPlan(
          actionPlan,
          actionPlan.items.map(i => i.id),
          { autoExecuted: true, currentPlaybook: playbook },
        )
      } catch (error) {
        if (error instanceof DurableStorePublishError) throw error
        blocks.push({ text: error instanceof Error ? error.message : '自动执行未完成，请检查计划后重试。', evidence: [] })
      }
    }
  }

  if (!executionReceipt && (readOnly || requestsAtlasOperation(question))) {
    const reportsWrite = /(?:已(?:经)?(?:为.*)?(?:保存|写入|修改|删除|新建|添加|补录|打上)|执行成功|已处理|已完成)/
    blocks = blocks.map(block => ({
      ...block, title: block.title && !reportsWrite.test(block.title) ? block.title : undefined,
      text: block.text.split(/(?<=[。！？])|\n/).filter(line => !reportsWrite.test(line)).join('').trim(),
    })).filter(block => block.text || block.facts?.length)
    if (readOnly && !blocks.length) blocks.push({ text: '本次仅核对资料。', verified: true, evidence: [] })
    else if (!readOnly && !actionPlan) blocks.push({ text: '本轮没有生成可执行的修改。', verified: true, evidence: [] })
    else if (actionPlan && !blocks.length) blocks.push({ text: '已核对本次操作范围。', verified: true, evidence: [] })
  }

  const failures = [...unresolvedFailures.values()]
  if (failures.length) blocks.push({
    title: actionPlan ? '部分步骤尚未完成' : '本轮有步骤未完成',
    text: failures.slice(0, 4).map(failure => `${failure.label}。 ${failure.reason}`).join('\n'),
    evidence: [],
    verified: true,
  })
  if (sideEffects.metricBlocks?.length) blocks.push(...sideEffects.metricBlocks.slice(-4))

  const appliedFeedback = openings.filter(({ item, opening }) => opening
    ? matchedFeedbackOpening(blocks[0]?.text ?? '', opening)
    : reportedFeedback.includes(item)).map(({ item }) => item)
  const answer: RichReviewAnswer = {
    blocks,
    actions: actionPlan ? [] : actions,
    ...(followUps?.length ? { followUps } : {}),
    ...(appliedFeedback.length ? { appliedFeedback } : {}),
    ...(feedback.length ? { feedbackContext: true } : {}),
    rich: {
      ...(toolSteps.length ? { toolSteps: [...new Set(toolSteps)] } : {}),
      ...(sideEffects.charts.length ? { charts: sideEffects.charts } : {}),
      ...(sideEffects.navigation?.length ? { navigation: sideEffects.navigation } : {}),
      ...(visionImages?.length ? { attachedImageCount: visionImages.length } : {}),
      ...(actionPlan ? { actionPlan } : {}),
      ...(executionReceipt ? { executionReceipt } : {}),
    },
  }

  return {
    answer: answer as ReviewAnswer,
    mergedContext: { ...context, tradesByAlias: mergedTradesByAlias },
  }
}
