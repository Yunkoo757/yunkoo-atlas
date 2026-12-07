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

export async function testTimingEvidenceDrilldownCarriesOnlyItsOwnSourcesAndNoWriteTargets() {
  const {timingEvidenceFollowUp} = await import('./cohortReview')
  const context = {tradesByAlias: {'TRD-1': {id:'one'}, 'TRD-2': {id:'two'}}} as unknown as AssistantContext
  const answer = timingEvidenceFollowUp('查看证据不足的记录', {actions:[], timingConflicts:['two'], blocks:[
    {title:'第一笔', text:'缺关键周期', evidence:['TRD-1'], timingOutcome:'unknown'},
    {title:'第二笔', text:'确认晚于挂单', evidence:['TRD-2'], timingOutcome:'conflict'},
  ],systemReview:{evidence:[
    {id:'a', recordId:'one', label:'原始截图',assetId:'a'}, {id:'b', recordId:'two',label:'原始截图',assetId:'b'},
  ]}},context)
  assert.equal(answer?.blocks.length, 2)
  assert.deepEqual(answer.blocks[1].evidence,['TRD-1'])
  assert.deepEqual(answer.systemReview?.evidence?.map(row=>row.id),['a'])
  assert.equal(answer.timingConflicts,undefined)
}

export async function testTimingCheckpointIsBoundToInvestigationLibraryAndActualPixels() {
  const {timingCheckpoint,clearTimingCheckpoint} = await import('./timingCheckpoint')
  const items=new Map<string,string>()
  const before=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>items.get(key)??null, setItem:(key:string,value:string)=>items.set(key,value),
    removeItem:(key:string)=>items.delete(key),
  }})
  try {
    const selection={investigationId:'a',question:'时序',model:{name:'test',baseUrl:'https://example.invalid'},rows:[]}
    const open=(library='L',id='a')=>timingCheckpoint(library,'scope',{...selection,investigationId:id})
    let calls=0
    const read=async(cp:ReturnType<typeof open>,pixels='original',current=true)=>cp.read('record/image/model',pixels,async()=>({floor:++calls}),()=>current)
    const original=open()
    await read(original);original.complete('record')
    assert.equal(open().count,1)
    assert.equal((await read(open())).floor,1)
    assert.equal((await read(open(),'different pixels')).floor,2)
    await read(open('other'));await read(open('L','next'))
    assert.equal(calls,4)
    clearTimingCheckpoint('L','scope')
    await read(open(),'cancelled',false)
    await read(open(),'cancelled')
    assert.equal(calls,6)
    const source=(bytes:number[])=>open().read('lossless',new Blob([new Uint8Array(bytes)]),async()=>({floor:++calls}),()=>true)
    assert.equal((await source([1,2])).floor,7)
    assert.equal((await source([1,2])).floor,7)
    assert.equal((await source([1,3])).floor,8)
    await open().read('malformed','pixels',async()=>({transcriptionFailed:true}),()=>true)
    assert.equal((await open().read('malformed','pixels',async()=>({floor:++calls}),()=>true)).floor,9)
    assert.equal((await open().read('malformed','pixels',async()=>({floor:++calls}),()=>true)).floor,9)
  } finally {
    if(before) Object.defineProperty(globalThis,'localStorage',before)
    else Reflect.deleteProperty(globalThis,'localStorage')
  }
}
