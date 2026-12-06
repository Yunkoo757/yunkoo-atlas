export const DEFAULT_DIAGNOSIS_PROMPTS = {
  'weekly-trades': '先用一句话概括这周执行上最值得回看的问题，再给一条专注于下周的行动和可逐笔核对的验收标准。有触发事件时说明何时触发、采取什么动作、如何验收。不要把重新抄录本周成交当作下周行动。样本小时直说，区分表现与长期期望。',
  'single-trade': '比较自带的开仓计划、已有交易判断与实际执行，指出一处有证据的差异或缺口。用一个具体问题帮助用户补充当时判断。行动写成下一次遇到同类情形时能执行的动作，验收标准写成复盘时能找到的证据。',
  'single-case': '从现有案例事实和用户主动提供的文字里提炼一个判断条件。给出一个下一次看同类案例时可以核对的训练动作和验收标准。缺少图表依据时提出具体的问题，不能宣称已经看图。',
  'loss-reentry': '先指出最值得回看的一次连亏重进。给一个下周触发当时的记录或停做动作，以及一个可以按成交核对的验收标准。不要把重抄本周数字当作下周行动。',
  workbench: '先回答当前问题，再用范围内的记录给出依据。交易日志和案例库分别分析；案例引用的原交易仅作证据。涉及资料缺项时，使用 Atlas 的逐笔核对结果。列表诊断无需起草写入行动。',
} as const

export type DiagnosisPromptId = keyof typeof DEFAULT_DIAGNOSIS_PROMPTS
export type ReviewAssistantPrompts = Record<DiagnosisPromptId, string>
export const DIAGNOSIS_PROMPT_LIMIT = 2400
export const DIAGNOSIS_PROMPT_LABELS: Record<DiagnosisPromptId, string> = {
  'weekly-trades': '本周交易诊断', 'single-trade': '单笔交易诊断', 'single-case': '单个案例诊断', 'loss-reentry': '连亏重进诊断',
  workbench: '交易日志与案例库诊断',
}
export const DIAGNOSIS_PROMPT_IDS = Object.keys(DEFAULT_DIAGNOSIS_PROMPTS) as DiagnosisPromptId[]

export const DIAGNOSIS_PREVIEW_CASES: ReviewAssistantPrompts = {
  'weekly-trades': '合成样例周内四笔已平仓，三笔保留决策图，一笔缺图。上周行动是逐笔留图。请核对完成情况，给出下周行动。',
  'single-trade': '合成 EURUSD 记录计划等 15M 收盘确认，实际提前进场，缺入场截图。请核对计划和执行。',
  'single-case': '合成案例有一张事后标注图，缺决策前的原图。请说明这个案例可以训练什么，还有什么无法确定。',
  'loss-reentry': '合成记录中连续两笔止损，第二笔平仓三分钟后再次开仓。没有登记停做线。请核对重进过程。',
  workbench: '合成筛选列表有三笔已平仓交易，其中两笔缺复盘正文。请只汇总当前列表的缺项。',
}
