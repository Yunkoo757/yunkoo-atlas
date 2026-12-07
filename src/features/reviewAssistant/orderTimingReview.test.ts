import assert from 'node:assert/strict'
import type {Trade} from '@/data/trades'
import {timingOrderReview,timingOwnershipIndex} from './orderTimingReview'

export function testOrderOwnershipAndRuleCutover() {
  const manuals=[1,5].map((n,i)=>({id:String(n),label:String(n),fileName:'test.md',markdown:'生效日期：2026-10-'+(i?'10':'01')+'\n'+[1,2,3,4,5].map(nav=>'### 导航 '+nav+'\n等待 '+n+'M 收盘跌破 Demand 下沿后才能挂空。').join('\n')}))
  const t={id:'one',note:'订单号：00017。挂空前收盘触发',tradeKind:'live',symbol:'X',side:'short',status:'open',openedAt:'2026-10-10T00:01:00Z'} as Trade
  const chart={orderId:'00017',symbol:'X',frame:'1M',zone:'UTC',date:'2026-10-09',start:'23:57',captured:'23:59:30',submitted:'23:59:30',floor:10,bars:[
    {time:'23:57',close:11},{time:'23:58',close:9},{time:'23:59',close:11}]}
  const review=timingOrderReview(manuals,[t])
  assert.equal(review(t,4,[chart],true).verdict.title,'有依据')
  assert.equal(review(t,4,[chart],true).version?.id,'1')
  assert.equal(review(t,4,[{...chart,orderId:'17'}],true).verdict.title,'证据不足')
  const missing=review(t,4,[{...chart,frame:'5M',orderId:null,submitted:null,start:null,floor:null,bars:[]}],true).verdict.text
  for(const needed of ['订单号','挂单时刻','下沿','观察起点','收盘']) assert(missing.includes(needed))
  const midnight={...chart,date:'2026-10-10',startDate:'2026-10-09',frame:'5M',start:'23:55',captured:'00:00:30',submitted:'00:00:30',
    bars:[{time:'23:55',close:11},{time:'00:00',close:9}]}
  assert.equal(review(t,4,[midnight],true).verdict.title,'有依据')
  assert.equal(review(t,4,[{...midnight,startDate:undefined}],true).verdict.title,'证据不足')
  const other={...t,id:'two'}
  assert.notEqual(timingOwnershipIndex([t])(t).key,timingOwnershipIndex([t,other])(t).key)
  assert.equal(timingOrderReview(manuals,[t,other])(t,4,[chart],true).verdict.title,'证据不足')
  assert.equal(review(t,4,[{...chart,date:'2026-10-11'}],true).verdict.title,'证据不足')
}

export function testMultiDayReceiptsRequireDatedClosesAndRejectForeignOrLaterSnapshots() {
  const manual = {id:'oct',label:'oct',fileName:'oct.md',markdown:'生效日期：2024-10-01\n'+
    [1,2,3,4,5].map(n=>'### 导航 '+n+'\n等待 4H 收盘跌破 Demand 下沿后才能挂空。').join('\n')}
  const trade = {id:'first',symbol:'X',note:'订单号：0027。挂空前已收盘触发',side:'short',
    tradeKind:'live',status:'open',openedAt:'2024-10-09T00:00:00Z'} as Trade
  const bars = Array.from({length:8},(_,i)=>{
    const closeAt=new Date(Date.parse('2024-10-03T00:00:00Z')+i*4*3600000).toISOString()
    return {date:closeAt.slice(0,10),time:closeAt.slice(11,19),close:i===5?9:11}
  })
  const chart = {symbol:'X',frame:'4H',zone:'UTC',date:'2024-10-04',captured:'04:01:00',submitted:'04:01:00',
    startDate:'2024-10-03',start:'00:00:00',floor:10,orderId:'0027',bars}
  const check=timingOrderReview([manual],[trade])
  const verdict=(rows:Parameters<typeof check>[2])=>check(trade,4,rows,true).verdict
  assert.equal(verdict([chart]).title,'有依据')
  assert.equal(verdict([{...chart,bars:bars.map(b=>({...b,close:11}))}]).title,'时序冲突')
  assert.match(verdict([{...chart,bars:bars.slice(1)}]).text,/2024-10-03 00:00:00/)
  assert.equal(verdict([{...chart,bars:bars.map(({time,close})=>({time,close}))}]).title,'证据不足')
  assert.equal(verdict([{...chart,date:'2024-10-06',submittedDate:'2024-10-04'}]).title,'证据不足')
  const masked = {...chart,floor:null,orderId:null}
  assert.equal(verdict([masked]).title,'证据不足')
  assert.equal(verdict([masked,chart]).title,'有依据')
  assert.equal(verdict([{...masked,ticketConflict:true},chart]).title,'证据不足')
  assert.equal(verdict([{...masked,bars:[],orderFragment:'002',floorFragment:10},{...chart,floor:10.25}]).title,'有依据')
  assert.equal(verdict([{...masked,bars:[],orderFragment:'002',floorFragment:12},{...chart,floor:10.25}]).title,'证据不足')
  assert.equal(verdict([{...masked,orderId:'0099'},chart]).title,'证据不足')
  assert.equal(verdict([{...masked,submitted:'08:01:00'},chart]).title,'证据不足')
  assert.equal(verdict([{...masked,bars:[{...bars[1],close:123}]},chart]).title,'证据不足')
}

export function testLaterDatedReceiptSelectsContemporaneousRuleButCannotProveTrigger() {
  const versions=['01','05'].map((day,i)=>({id:day,label:day,fileName:day+'.md',
    markdown:'生效日期：2024-10-'+day+'\n'+[1,2,3,4,5].map(n=>'### 导航 '+n+'\n等待 '+(i?'1M':'4H')+' 收盘跌破 Demand 下沿后才能挂空。').join('\n')}))
  const trade={id:'one',symbol:'X',tradeKind:'live',note:'订单号：007。收盘触发挂空',status:'open',side:'short',openedAt:'2024-10-08T10:00:00Z'} as Trade
  const result=timingOrderReview(versions,[trade])(trade,4,[{orderId:'007',symbol:'X',frame:'4H',date:'2024-10-07',zone:'UTC',
    submittedDate:'2024-10-03',submitted:'08:00:30',captured:'08:00:30',start:'04:00',floor:100,
    bars:[{time:'04:00',close:101},{time:'08:00',close:99}]}],true)
  assert.equal(result.version?.id,'01')
  assert.equal(result.verdict.title,'证据不足')
}

export function testUnresolvedSubmissionDateDoesNotCiteFillDayManualOrTimeframe() {
  const manual={id:'new',label:'新版',fileName:'new.md',markdown:'生效日期：2024-10-10\n'+[1,2,3,4,5].map(n=>'### 导航 '+n+'\n等待 60M 收盘跌破 Demand 下沿后才能挂空。').join('\n')}
  const trade={id:'one',symbol:'X',tradeKind:'live',note:'订单号：007。收盘触发挂空',status:'open',side:'short',openedAt:'2024-10-16T10:00:00Z'} as Trade
  const result=timingOrderReview([manual],[trade])(trade,4,[{orderId:'007',symbol:'X',zone:'UTC',frame:'4H',
    date:'2024-10-10',submitted:'20:01:30',captured:'20:01:30',submissionDatePending:true}],true)
  assert.equal(result.version,undefined)
  assert.equal(result.verdict.title,'证据不足')
  assert.match(result.verdict.text,/提交日期/)
  assert.doesNotMatch(result.verdict.text,/60M|新版/)
}
