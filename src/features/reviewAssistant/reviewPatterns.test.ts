import assert from 'node:assert/strict'
import {reviewPatternQuestion,reviewPatternAnswer} from './reviewPatterns'
import type { AssistantContext } from './conversationEvidence'
import type {Trade} from '@/data/trades'

export function testPersonalPatternUsesDistinctNotesAndPreservesFollowUp() {
  const question='我的复盘规律你觉得是怎样的'
  assert.equal(reviewPatternQuestion(question),question)
  assert.equal(reviewPatternQuestion('规律',question),question)
  assert.equal(reviewPatternQuestion('规律','这笔佣金是多少'),undefined)
  assert.equal(reviewPatternQuestion('复盘里记的佣金对吗'),undefined)
  assert.equal(reviewPatternQuestion('我的交易笔记有哪些共同之处？'),'我的交易笔记有哪些共同之处?')
  assert.equal(reviewPatternQuestion('复盘一下我的亏损规律'),undefined)
  const rows=['4H 看趋势，15M 等回调。','4H 看结构，15M 找触发。','<img src="journal-asset://x">','HTF 背景：'].map((note,i)=>({note,id:String(i),ref:'TRD-'+i,openedAt:'2026-01-0'+(i+1)} as Trade))
  const ctx={auditedTrades:rows,tradesByAlias:{}} as AssistantContext
  const result=reviewPatternAnswer(ctx,'本库实盘',question)
  assert.match(result.answer.blocks[0].text!,/2 笔/)
  assert(result.answer.blocks.some(b=>b.title?.includes('4H → 15M') && b.evidence.length===2))
  assert.equal(reviewPatternAnswer(ctx,'本库实盘','最近1笔复盘规律').answer.blocks.length,1)
}

export async function testSemanticReviewRequiresTwoDistinctVerbatimSources() {
  const {compareNoteReasoning,noteComparisonSample} = await import('./reviewPatterns')
  const trades=['我写了等收盘才挂单。','我在确认以后才挂单。','入场没有留下理由。'].map((note,i)=>
    ({note,id:String(i),ref:'TRD-'+i,openedAt:'2026-10-0'+(i+1)} as Trade))
  const sample=noteComparisonSample({auditedTrades:trades} as AssistantContext,'最近三笔如何复盘',{name:'fixture',baseUrl:'https://example.invalid'})
  const source={ref:trades[0].ref,quote:'等收盘才挂单'}
  const other={ref:trades[1].ref,quote:'确认以后才挂单'}
  const run=(support: typeof source[])=>compareNoteReasoning(sample,trades,'request',async()=>({
    content:JSON.stringify({finding:'两篇正文都描述等待确认。',support,exception:{ref:trades[2].ref,quote:'没有留下理由',explanation:'第三篇没有说明依据。'}}),
  }))
  assert.deepEqual((await run([source,other])).blocks.map(b=>b.evidence),[['TRD-0','TRD-1'],['TRD-2']])
  assert.deepEqual((await run([source,source])).blocks[0].evidence,[])
  assert.deepEqual((await run([source,{...other,quote:'编造原句'}])).blocks[0].evidence,[])
  const changed=await compareNoteReasoning(sample,trades.slice(1),'request',async()=>{throw Error('已更改样本不可发送')})
  assert.match(changed.blocks[0].text,/原文已经变化/)
}
