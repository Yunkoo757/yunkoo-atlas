import assert from 'node:assert/strict'
import { judgeEntryTiming } from './entryTiming'
import { asksAboutReviewContent } from './reviewNoteAssessment'

export function testEntryTimingUsesOnlyClosedBarsVisibleAtSubmission() {
  const bar=(time:string,close:number|null)=>({time,close})
  const atOrder={symbol:'BTCUSDT',date:'2026-10-08',frame:'1M',zone:'UTC',start:'09:41',floor:'100',
    submitted:'09:43:30',captured:'09:43:30',bars:[bar('09:41',103),bar('09:42',101),bar('09:43',100)]}
  const later={...atOrder,captured:'09:44:30',bars:[...atOrder.bars,bar('09:44',99)]}
  const check=(rows:Parameters<typeof judgeEntryTiming>[0])=>judgeEntryTiming(rows,'BTCUSDT').title
  assert.equal(check([atOrder,later]),'时序冲突')
  assert.equal(check([{...atOrder,bars:[bar('09:41',103),bar('09:42',99),bar('09:43',101)]}]),'有依据')
  for(const rows of [[later],[{...atOrder,bars:[bar('09:41',103)]},later],
    [{...atOrder,bars:[bar('09:41',103),bar('09:42',null),bar('09:43',99)]},later],
    [atOrder,{...later,date:'2026-10-09'}],[atOrder,{...later,zone:'GMT+8'}],
    [atOrder,{...later,bars:[bar('09:42',99),bar('09:44',99)]}],
    [{...atOrder,submitted:'09:43',captured:'09:43',bars:[bar('09:41',103),bar('09:42',100),bar('09:43',99)]}]]) {
    assert.equal(check(rows),'证据不足')
  }
  assert(asksAboutReviewContent('我是不是挂早了？'))
}
