import assert from 'node:assert/strict'
import type { AssistantContext } from './conversationEvidence'
import type { Trade } from '@/data/trades'
import { asksCohortTiming, interpretCohortQuestion, needsCohortInterpretation, recentReviewRows } from './cohortReview'
import { entryTimingRule, judgeEntryTiming } from './entryTiming'
import { reviewPatternAnswer } from './reviewPatterns'
import { indexSystemRules } from './systemRules'
import { inferVisionSupport } from './agentContracts'

export function testRecentCohortIncludesMissingNotesAndNeverBackfillsOlderNotes() {
  const trades=['正文记了入场。','正文记了入场。',''].map((note,i)=>({note,id:String(i),ref:'TRD-'+i,openedAt:'2026-10-0'+(i+1)} as Trade))
  const context={auditedTrades:[...trades,trades[2]],tradesByAlias:{}} as AssistantContext
  assert.deepEqual(recentReviewRows(context,'最近两笔').rows.map(t=>t.id),['2','1'])
  const result=reviewPatternAnswer(context,'本库','最近两笔复盘规律')
  assert.match(result.answer.blocks[0].text,/最近 2 笔中有 1 笔缺正文/)
  assert.equal(result.answer.blocks.length,1)
}

export async function testTimingPlannerHandlesParaphrasesAndRequiresAClosedChoice() {
  assert(asksCohortTiming('最近十笔我有没有提前进场？'))
  assert(needsCohortInterpretation('最近四笔是不是手比信号快？'))
  assert(!needsCohortInterpretation('最近几笔胜率是不是低了？'))
  const endpoint={name:'deepseek-flash',baseUrl:'https://api.deepseek.com'}
  for(const [content,expected] of [['{"task":"timing"}','timing'],['{"task":"write"}','other'],['invalid','other']]) {
    const actual=await interpretCohortQuestion('几笔', 'request',endpoint,async step=>{
      assert.equal(step.tools,undefined)
      assert.equal(step.messages.length,2)
      return {content}
    })
    assert.equal(actual,expected)
  }
  assert(inferVisionSupport(endpoint.name,endpoint.baseUrl))
  assert(!inferVisionSupport('deepseek-v4-pro',endpoint.baseUrl))
}

export function testTimingRuleUsesEachNavigationAndDirection() {
  const text='右侧新位置须等 1M 收盘突破 Supply 上沿后才能挂多。'
  const rules=indexSystemRules([1,2,3,4,5].map(n=>'### 导航 '+n+'\n'+text).join('\n')).excerpts
  for(const n of [1,2,3,4,5]) {
    assert.equal(entryTimingRule(rules,'右侧新位置收盘触发挂多',n,'long')?.navigation,n)
    assert.equal(entryTimingRule(rules,'原位置收盘触发挂多',n,'long'),undefined)
    assert.equal(entryTimingRule(rules,'右侧新位置收盘触发挂空',n,'short'),undefined)
  }
  const chart={symbol:'EURUSD',frame:'1M',date:'2026-10-02',zone:'UTC',submitted:'12:02:30',captured:'12:02:30',
    floor:1.1,start:'12:01',bars:[{time:'12:01',close:1.09},{time:'12:02',close:1.11}]}
  assert.equal(judgeEntryTiming([chart],'EURUSD','long').title,'有依据')
  assert.equal(judgeEntryTiming([chart],'BTCUSDT','long').title,'证据不足')
}
