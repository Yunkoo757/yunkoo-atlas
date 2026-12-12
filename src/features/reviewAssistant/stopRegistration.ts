import type { ReviewPriceEvidence } from './contracts'

export type StopRegistrationField = 'registered' | 'initial' | 'pips'

export function stopRegistrationField(question: string): StopRegistrationField | undefined {
  const asksForRegistration = /登(?:记|录)|录入|填写|填过|填了|填的|未填|没填|补填|记录|缺少|缺.*止损|止损.*缺|空白/.test(question)
  const asksForPresence = /哪(?:些|几|个|笔|条)|有没有|是否|没(?:有)?|未|缺|空|有无|补填|情况|清单|列出/.test(question)
  if (!/止损/.test(question) || !asksForRegistration || !asksForPresence) return undefined
  if (/点数|距离|ticks?|pips?/i.test(question)) return 'pips'
  return /初始|开仓时|入场时/.test(question) ? 'initial' : 'registered'
}

export function hasRequestedStop(prices: ReviewPriceEvidence, field: StopRegistrationField): boolean {
  return field === 'pips' ? prices.registeredChartTicks != null || prices.registeredStopPips != null || prices.quoteStopPoints?.registered != null
    : prices.initialStop !== null || (field === 'registered' && prices.recordedStop !== null)
}
