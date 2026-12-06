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

export function testEntryTimingChecksOrderAgainstRecordedFillAndCompletePreOrderWindow() {
  const chart = {symbol:'EURUSD', date:'2026-10-08', frame:'1M', zone:'UTC+05:45', floor:100,
    submitted:'00:03:30', captured:'00:03:30', start:'00:01', bars:[
      {time:'00:01',close:102}, {time:'00:02',close:101}, {time:'00:03',close:100},
    ]}
  const check = (row: typeof chart, filledAt: string) => judgeEntryTiming([row], 'EURUSD', 'short', filledAt).title
  assert.equal(check(chart, '2026-10-07T18:19:00Z'), '时序冲突')
  assert.equal(check(chart, '2026-10-07T18:18:29Z'), '证据不足')
  assert.equal(check({...chart,zone:'UTC+14:30'}, '2026-10-10T00:00:00Z'), '证据不足')
  assert.equal(check({...chart,date:'2026-02-30'}, '2026-10-10T00:00:00Z'), '证据不足')
  assert.equal(check({...chart,bars:chart.bars.slice(1)}, '2026-10-10T00:00:00Z'), '证据不足')
}
