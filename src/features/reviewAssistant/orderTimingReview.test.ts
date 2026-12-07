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
