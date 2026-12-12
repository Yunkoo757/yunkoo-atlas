export const RECORD_REPAIR_LABELS = {
  note: '复盘正文', stopPips: '初始止损距离', initialStop: '初始止损价', session: '交易时段', timeframe: '交易周期',
  strategy: '策略', position: '登记仓位',
} as const

export type RecordRepairField = keyof typeof RECORD_REPAIR_LABELS

export interface RecordRepairIntent {
  field?: RecordRepairField
  value?: string
  targetText: string
}

const repairVerb = '(?:补(?:齐|全|录|写|上|进去|一下|登(?:记)?|(?:到|进)(?:日志|案例|记录|复盘)|(?=$|[吗么吧呢？！。?!\\s]))|录入|填写|填上|填进去|修正|更正|修改|改成|调成|改为|设为)'
const repairRequest = new RegExp(`^(?:先|自动)?${repairVerb}|(?:帮我|给我|请|(?<!不)能(?:不能|否)?|可以|直接).{0,24}${repairVerb}|^把.{1,100}${repairVerb}`, 's')
const declinedRepair = new RegExp(`(?:不要|不用|别|无需|不必|先不)(?:自动|再|帮我|给我|直接|先|\\s){0,5}${repairVerb}`, 's')

export function parseRecordRepair(question: string): RecordRepairIntent | undefined {
  const valueMatch = /(改成|调成|改为|设为|修正为|写为|填为|[:：])\s*(.+)$/s.exec(question)
  const lead = valueMatch?.index != null ? question.slice(0, valueMatch.index) : question
  const command = valueMatch && !/[:：]/.test(valueMatch[1]) ? lead + valueMatch[1] : lead
  if (declinedRepair.test(command) ||
    /^(?:哪些|哪几笔|哪笔|看看|怎么|如何|为什么|为啥).{0,28}(?:补|修改|修正|录入)/.test(command) ||
    /(?:为什么|为何|原因|分析|诊断|怎么看|复盘一下)/.test(lead)) return undefined
  const actualStop = /实际止损|止损(?:的)?成交/.test(lead)
  if (actualStop) return undefined
  const stopPips = /止损.{0,5}(?:点数|pips?)|(?:点数|pips?).{0,5}止损/i.test(lead)
  const initialStop = /止损价(?!差)|初始风险价/.test(lead)
  const field: RecordRepairField | undefined =
    /正文|补写复盘|复盘补记|补录复盘/.test(lead) ? 'note'
    : stopPips ? 'stopPips'
    : initialStop ? 'initialStop'
    : /止损/.test(lead) ? 'stopPips'
    : /时段|盘别/.test(lead) ? 'session'
    : /周期|级别/.test(lead) ? 'timeframe'
    : /仓位|手数/.test(lead) ? 'position'
    : /策略/.test(lead) ? 'strategy' : undefined
  const stopPricePreview = field === 'initialStop' && /(?:修正|更正)预览/.test(command)
  if (!repairRequest.test(command) && !stopPricePreview && !(field && /(?:补一下|补上|填上)[吧！!。]*$/.test(command))) return undefined
  const value = valueMatch?.[2]?.trim()
  return { field, value: value && (field === 'note' ? value : value.replace(/[。！？!?]+$/, '').trim()), targetText: lead }
}
