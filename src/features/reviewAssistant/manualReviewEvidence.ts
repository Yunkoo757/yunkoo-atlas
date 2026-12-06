import type { Trade } from '@/data/trades'
import { fmtMoney, fmtPrice } from '@/lib/format'
import { reviewNoteContent } from '@/lib/reviewCompletion'
import type { AssistantQuestionPlan } from './assistantQuestion'
import type { AssistantContext } from './conversationEvidence'
import type { ReviewAnswer, ReviewAnswerBlock, ReviewAnswerFact } from './contracts'
import { tradePriceEvidence } from './priceEvidence'
import { localReadinessAnswer, type ReadinessFilter } from './weeklyReviewQuestion'

/** 独立的资料整理动作可和只读核对共存，写入约束仍由工具和执行层校验。 */
export function requestsAtlasOperation(question: string): boolean {
  return /(?:加上?|添加|打上|标记为|移除|合并|修改|删除|重命名).{0,14}(?:标签|星标)|标签.{0,5}(?:去掉|移除|删除)|(?:新建|写|记).{0,8}随记|(?:整理|更新|保存).{0,10}(?:下周行动|周行动|手册)|移入回收站|记住.{0,12}规则|(?:记入|加入|写进).{0,8}手册/.test(question)
}

export function requestsSeparateOperation(question: string): boolean {
  return /[，,。；;、\n]|并|再|然后|同时/.test(question.trim().replace(/[。！？!?]+$/, '')) && requestsAtlasOperation(question)
}

export function requestedManualReview(plan: AssistantQuestionPlan): 'note' | 'screenshots' | undefined {
  if (requestsSeparateOperation(plan.question)) return undefined
  if (plan.topic.kind === 'readiness' && (plan.topic.filter === 'note' || plan.topic.filter === 'screenshots')) {
    return plan.topic.filter
  }
  if ((plan.topic.kind === 'repair' && plan.topic.intent.field === 'note') ||
      /复盘正文|起草.{0,8}复盘|复盘证据|(?:补写|代写|生成).{0,8}(?:复盘|案例正文)|复盘.{0,4}(?:写|填)/.test(plan.question)) return 'note'
  if (plan.scope.kind === 'record' && plan.topic.kind === 'general' &&
      /复盘|回看|分析|诊断|总结|当时.{0,8}(?:判断|怎么做)|哪里.{0,5}(?:出错|做错)/.test(plan.question) &&
      !/相似案例|同类案例|对比(?:其他|历史)|跨记录|(?:加|移除|删除|修改|重命名).{0,6}(?:标签|星标)/.test(plan.question)) return 'note'
  return undefined
}

export function buildManualReviewAnswer(context: AssistantContext, trades: readonly Trade[], filter: ReadinessFilter) {
  const [row] = context.records
  const subject = row && context.tradesByAlias[row.ref]
  if (!subject || (context.summary.type !== 'single-trade' && context.summary.type !== 'single-case')) {
    return { answer: localReadinessAnswer(context, filter) ??
      { blocks: [{ text: '请选择要核对的原记录。', evidence: [] }], actions: [] }, context }
  }

  const note = reviewNoteContent(subject.note)
  const original = subject.tradeKind === 'case'
    ? trades.find(trade => trade.id === subject.sourceTradeId && trade.tradeKind !== 'case' && !trade.deletedAt)
    : subject
  const tradesByAlias = { ...context.tradesByAlias }
  const originalRef = original && original.id !== subject.id ? 'review-original' : row.ref
  if (original) tradesByAlias[originalRef] = original
  if (!note.hasText) {
    const answer: ReviewAnswer = {
      reviewRecord: { alias: row.ref, original: originalRef, state: note.imageCount ? 'screenshots' : 'missing' },
      blocks: [{ text: note.imageCount ? '这条记录只有截图，请在原记录中补写你的判断。' : '这条记录还没有复盘正文。',
        verified: true, evidence: [...new Set([row.ref, originalRef])] }],
      actions: [],
    }
    return { answer, context: { ...context, tradesByAlias } }
  }

  const blocks: ReviewAnswerBlock[] = []
  const journal: ReviewAnswerFact[] = [
    ...(row.strategyName ? [{ label: '已登记策略', value: row.strategyName }] : []),
    ...(row.session ? [{ label: '已登记时段', value: row.session }] : []),
    ...(subject.mistakeTags.length ? [{ label: '已登记错因', value: subject.mistakeTags.join('、') }] : []),
  ]
  if (original) {
    const prices = tradePriceEvidence(original)
    if (prices.initialStop !== null) journal.push({ label: '登记初始止损', value: fmtPrice(prices.initialStop) })
    const settlement = original.settlement
    if (settlement) {
      const fills: ReviewAnswerFact[] = [
        ...(prices.brokerEntry === null ? [] : [{ label: '开仓成交均价', value: fmtPrice(prices.brokerEntry) }]),
        ...(prices.brokerExit === null ? [] : [{ label: '平仓成交均价', value: fmtPrice(prices.brokerExit) }]),
        ...(settlement.net == null ? [] : [{ label: '账单净盈亏', value: fmtMoney(settlement.net, settlement.currency), private: true }]),
        ...(settlement.commission == null ? [] : [{ label: '账单佣金', value: fmtMoney(settlement.commission, settlement.currency).replace(/^\+/, ''), private: true }]),
      ]
      if (fills.length) blocks.push({ title: settlement.source === 'oanda' ? 'OANDA 券商账单' : '券商结算记录',
        text: '', facts: fills, sourceRef: originalRef, verified: true, evidence: [originalRef] })
    }
  }
  if (journal.length) blocks.push({ title: 'Atlas 登记', text: '', facts: journal, sourceRef: row.ref, verified: true, evidence: [row.ref] })

  if (subject.tradeKind !== 'case') {
    const linked = trades.filter(trade => trade.tradeKind === 'case' && trade.sourceTradeId === subject.id && !trade.deletedAt)
      .sort((a, b) => (b.recordedAt ?? b.openedAt).localeCompare(a.recordedAt ?? a.openedAt)).slice(0, 3)
    for (const [index, item] of linked.entries()) {
      const alias = 'review-case-' + index
      tradesByAlias[alias] = item
      blocks.push({ title: '关联案例', text: '', sourceRef: alias, verified: true, evidence: [alias] })
    }
  }
  if (!blocks.length) blocks.push({ text: '原记录暂无可补充的成交、登记或关联案例证据。', verified: true, evidence: [row.ref] })
  const answer: ReviewAnswer = {
    reviewRecord: { alias: row.ref, original: originalRef, state: 'supplement' },
    blocks, actions: [], relatedEvidence: [...new Set([row.ref, originalRef])],
  }
  return { answer, context: { ...context, tradesByAlias } }
}
