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

export async function testHistoricalEffectiveDaysAndIndependentTimeframes() {
  const {historicalRuleResolver,indexSystemRules} = await import('./systemRules')
  const {entryTimingRule,judgeRuleTiming,chartOrderInstants} = await import('./entryTiming')
  const rule = '右侧新位置须有 15M 与 5M 均须收盘跌破 Demand 下沿后才能挂空。'
  const manual = [1,2,3,4,5].map(n=>'### 导航 '+n+'\n'+rule).join('\n')
  const version = (id:string, day?:string,body=manual) => ({id,label:id,fileName:id+'.md',markdown:(day?'生效日期：'+day+'\n':'')+body})
  const old = version('old','2026-10-01'), next = version('new','2026-10-10',manual.replace(/15M 与 5M 均须/g,'1M '))
  const resolve = historicalRuleResolver([old,next])
  assert.equal(resolve('2026-10-10T01:00:00+08:00').version?.id,'old')
  assert.equal(resolve('2026-10-10T00:00:00Z').version?.id,'new')
  assert.equal(resolve('2026-09-30').version,undefined)
  assert.equal(historicalRuleResolver([next,{...next,id:'same-day',markdown:next.markdown+'\n附录'}])('2026-10-10').version,undefined)
  assert.equal(historicalRuleResolver([old,version('unknown',undefined,manual+'\n其他')])('2026-10-09').version,undefined)
  assert.equal(historicalRuleResolver([version('legacy'),old,next])('2026-10-09').version?.id,'old')
  assert.throws(()=>indexSystemRules('生效日期：2026-02-30\n'+manual))
  const rules = indexSystemRules(manual).excerpts, note='右侧新位置挂空前收盘触发'
  assert.deepEqual(entryTimingRule(rules,note)?.frames,[15,5])
  assert.equal(entryTimingRule(rules.map(r=>({...r,text:r.text.replace('与','或')})),note),undefined)
  const candle = (time:string,close:number)=>({time,close})
  const common={symbol:'X',zone:'UTC',date:'2026-10-09',start:'09:30',captured:'09:45:30',submitted:'09:45:30',floor:100}
  const high={...common,frame:'15M',bars:[candle('09:30',102),candle('09:45',99)]}
  const low={...common,frame:'M5',bars:[candle('09:30',102),candle('09:35',101),candle('09:40',99),candle('09:45',101)]}
  const check=(rows:Parameters<typeof judgeRuleTiming>[0])=>judgeRuleTiming(rows,'X','short',undefined,[15,5])
  assert.equal(check([high,low]).title,'有依据')
  assert.match(check([low]).text,/规则要求 15M/)
  assert.equal(check([high,{...low,floor:101}]).title,'证据不足')
  assert.equal(check([high,{...low,bars:low.bars.map(b=>({...b,close:103}))}]).title,'时序冲突')
  assert.match(check([high,{...low,bars:low.bars.filter(b=>b.time!=='09:35')}]).text,/09:35:00/)
  assert.deepEqual(chartOrderInstants([{...high,zone:'UTC+8',submitted:'07:55',captured:'07:55'}],'X'),['2026-10-08T23:55:00.000Z'])
}

export async function testNormalizeExplicitDateAndMinutePrecisionWithoutDiscardingConflicts() {
  const {normalizeTimingReading} = await import('./entryTiming')
  const row=normalizeTimingReading({date:'2024-10-04',captured:'08:01',submitted:'2024-10-04 08:01:15',
    start:'2024-10-02T20:00',bars:[['2024-10-02 20:00',85],['2024-10-03','00:00',86]]})
  assert.equal(row.start,'20:00:00')
  assert.equal(row.startDate,'2024-10-02')
  assert.equal(row.submittedDate,'2024-10-04')
  assert.deepEqual(row.bars,[{date:'2024-10-02',time:'20:00:00',close:85},{date:'2024-10-03',time:'00:00:00',close:86}])
  assert.equal(normalizeTimingReading({submittedDate:'2024-10-04',submitted:'2024-10-03 09:30'}).submitted,null)
}

export async function testPartialPriceFragmentsDoNotEstablishOrInvalidateTriggers() {
  const {normalizeTimingReading}=await import('./entryTiming')
  const chart={symbol:'X',frame:'1M',zone:'UTC',date:'2024-10-07',start:'09:00',captured:'09:01:30',submitted:'09:01:30',
    bars:[{time:'09:00',close:62600},{time:'09:01',close:62300}]}
  for (const obscured of [{floor:62,floorClear:true},{floor:62400,floorClear:false},{floor:'62xxx69',floorClear:true},{floor:62400}]) {
    const row=normalizeTimingReading({...chart,...obscured})
    assert.equal(row.floor,null)
    assert.equal(judgeEntryTiming([row],'X').title,'证据不足')
  }
  assert.equal(judgeEntryTiming([normalizeTimingReading({...chart,floor:'62400.00',floorClear:true})],'X').title,'有依据')
}

export async function testRecoverOmittedSetupTimeButKeepExplicitUnknown() {
  const {readTimingImages}=await import('./entryTiming')
  const chart={frame:'4H',floor:100,floorClear:true,bars:[['10:00',102]]}
  for(const [response,expectedCalls] of [[chart,2],[{...chart,start:null},1]] as const) {
    let calls=0
    const [row]=await readTimingImages([{dataUrl:'data:image/png;base64,AA=='}],()=>true,'q',undefined,async()=>{
      calls++
      return {content:JSON.stringify(calls===1?response:{start:'08:00',startDate:'2024-10-01'})}
    })
    assert.equal(calls,expectedCalls)
    assert.equal(row.start,expectedCalls===2?'08:00:00':null)
  }
}

export async function testDatedCloseRepairRequiresPrintedTargetAndValidPrice() {
  const {readTimingImages}=await import('./entryTiming')
  const chart={symbol:'X',frame:'4H',floorClear:true,floor:99,orderId:'0097',ticketClear:true,
    date:'2024-10-03',start:'00:00:00',startDate:'2024-10-02',captured:'00:10:00',submitted:'00:10:00',
    bars:['00','04','08','12','16','20'].map(h=>['2024-10-02',h+':00:00',100])}
  for (const [answer,count] of [[{},6],[{date:'2024-10-03',time:'04:00',close:90},6],[{date:'2024-10-03',time:'00:00',close:98},7]] as const){
    let calls=0
    const [row]=await readTimingImages([{dataUrl:'data:image/png;base64,AA=='}],()=>true,'date',undefined,async()=>({content:JSON.stringify(++calls===1?chart:answer)}))
    assert.equal(calls,2)
    assert.equal(row.frame,'240M')
    assert.equal(row.orderId,'0097')
    assert.equal((row.bars as unknown[]).length,count)
  }
}

export async function testMalformedChartResponseGetsOneIndependentRetry() {
  const {readTimingImages}=await import('./entryTiming')
  let calls=0
  const [row]=await readTimingImages([{dataUrl:'data:image/png;base64,AA=='}],()=>true,'chart',undefined,async()=>{
    return {content:++calls===1?'invalid JSON':'{"symbol":"BTCUSDT","frame":"1H","orderId":"0019","ticketClear":true}'}
  })
  assert.equal(calls,2)
  assert.equal(row.orderId,'0019')
  assert.equal(row.frame,'60M')
}

export async function testAVisibleTicketPrefixRequiresIndependentVerificationWithoutSendingLedgerId() {
  const {readTimingImages}=await import('./entryTiming')
  for (const [visibility,orderId,expected] of [['partial',null,null],['partial','AT-7',null],['partial','AT-75',null],['partial','AT-9',null],['full','AT-7','AT-7'],['full','AT-751093','AT-751093']] as const){
    let calls=0
    const [row]=await readTimingImages([{dataUrl:'data:image/png;base64,AA=='}],()=>true,'ticket',undefined,async step=>{
      assert(!JSON.stringify(step.messages).includes('AT-751093'))
      return {content:JSON.stringify(++calls===1?{frame:'1H',orderId:'AT-7'}:{visibility,orderId})}
    },'short',undefined,[60],'AT-751093')
    assert.equal(calls,2)
    assert.equal(row.orderId,expected)
    if (visibility==='partial') {
      assert.equal(row.orderFragment,orderId==='AT-75'?'AT-75':'AT-7')
      assert.equal(Boolean(row.ticketConflict),orderId==='AT-9')
    }
  }
}

export async function testLaterScreenshotRequiresIndependentPrintedOrderDate() {
  const {readTimingImages, documentedSubmissionInstants}=await import('./entryTiming')
  const chart={symbol:'X',zone:'UTC',frame:'4H',date:'2024-10-10',submitted:'20:01:30',captured:'20:01:30',
    floor:100,floorClear:true,start:'16:00:00',startDate:'2024-10-07',bars:[['2024-10-08','20:00:00',98]]}
  for(const [submittedDate,expected] of [['2024-10-08',['2024-10-08T20:01:30.000Z']],[null,[]]] as const){
    let calls=0
    const rows=await readTimingImages([{dataUrl:'test'}],()=>true,'q',undefined,async()=>{
      const value=++calls===1 ? chart : {snapshotDate:'2024-10-10',submittedDate}
      return {content:JSON.stringify(value)}
    })
    assert.equal(calls,2)
    assert.deepEqual(documentedSubmissionInstants(rows,'X'),expected)
    assert.equal(Boolean(rows[0].submissionDatePending),submittedDate===null)
  }
}

export async function testClippedDecimalAndGenuinelyRoundLevelAreDistinguished() {
  const {readTimingImages}=await import('./entryTiming')
  const chart={frame:'4H',floor:62679,floorClear:true,start:'04:00',bars:[['04:00',62700.35]]}
  for(const [edge,text,expected] of [['covered','62679',null],['uncertain',null,null],['unobstructed','62679.00',62679],['unobstructed','62679.15',null]] as const) {
    let calls=0
    const [row]=await readTimingImages([{dataUrl:'chart'}],()=>true,'q',undefined,async()=>{
      const data=++calls===1 ? chart : {rightEdge:edge,printedPrice:text}
      return {content:JSON.stringify(data)}
    })
    assert.equal(calls,2)
    assert.equal(row.floor,expected)
  }
}

export async function testRecoveryRequiresTwoMatchingCompleteNamedPricesOnOwnReceipt() {
  const {readTimingImages}=await import('./entryTiming')
  const chart={frame:'1H',orderId:'AT-752444',submitted:'04:01:30',captured:'04:01:30',start:'01:00',
    floorClear:false,floor:null,bars:[['01:00',62840],['03:00',62554.97]]}
  const correct={caption:'Demand lower edge',visibility:'clear',printedPrice:'62,544.97'}
  for(const [ticket,answers,expected] of [
    ['AT-752444',[correct,correct],62544.97],
    ['AT-752444',[{...correct,visibility:'covered'}],null],
    ['AT-752444',[{...correct,printedPrice:'62544'}],null],
    ['AT-752444',[{...correct,caption:'Last'}],null],
    ['AT-752444',[correct,{...correct,printedPrice:'62544.79'}],null],
    ['AT-000001',[],null],
  ] as const){
    const replies=[chart,...answers]
    const [row]=await readTimingImages([{dataUrl:'chart'}],()=>true,'q',undefined,async step=>{
      assert(!JSON.stringify(step.messages).includes('62544.97'))
      assert(replies.length)
      return {content:JSON.stringify(replies.shift())}
    },'short',undefined,[60],ticket)
    assert.equal(replies.length,0)
    assert.equal(row.floor,expected)
  }
}

export async function testAxisMarkerCannotProveBoundaryOrCandleSeries() {
  const {readTimingImages,timingPriceObservation}=await import('./entryTiming')
  const correct={kind:'axis',text:'470.80'}
  const chart={frame:'5M',submitted:null,start:null,floor:470.8,floorClear:true,priceMarker:correct,barsSource:'plot',bars:[['03:00',470.8]]}
  for(const [answers,expected] of [[[correct],'价格轴标价 470.80'],[[{...correct,text:'471'},{}],undefined]] as const){
    const replies:unknown[]=[chart,...answers]
    const [row]=await readTimingImages([{dataUrl:'chart'}],()=>true,'q',undefined,async()=>{
      assert(replies.length)
      return {content:JSON.stringify(replies.shift())}
    },'short',undefined,[60],'AT-1')
    assert.equal(timingPriceObservation(row,'short','QQQ'),expected)
    assert.deepEqual(row.bars,[])
    assert.equal(row.floor,null)
    assert.equal(replies.length,0)
  }
}

export async function testDataWindowClockAndPriceDoNotIdentifyAnOrder() {
  const {readTimingImages,timingPriceObservation}=await import('./entryTiming')
  const chart={frame:'30M',date:'2015-05-29',submitted:'14:30',priceMarker:{kind:'close',text:'1.09795'},bars:[]}
  const replies:unknown[]=[chart,{kind:'axis',text:'1.09795'}]
  const [row]=await readTimingImages([{dataUrl:'chart'}],()=>true,'q',undefined,async()=>{
    assert(replies.length)
    return {content:JSON.stringify(replies.shift())}
  },'short',undefined,[60],'AT-1')
  assert.equal(row.submitted,null)
  assert.equal(timingPriceObservation(row,'short','EURUSD'),'图示价格 1.09795')
  const missingMarker:unknown[]=[{...chart,priceMarker:null,barsSource:'plot'}, {kind:'close',text:'1.09795'}, {kind:'close',text:'1.09795'}]
  const [dataWindow]=await readTimingImages([{dataUrl:'chart'}],()=>true,'q',undefined,async()=>({content:JSON.stringify(missingMarker.shift())}),'short',undefined,[60],'AT-1')
  assert.equal(dataWindow.submitted,null)
  assert.equal(timingPriceObservation(dataWindow,'short','EURUSD'),'收盘栏 1.09795')
  assert.equal(row.floor,null)
  assert.equal(replies.length,0)
}

export async function testEnlargedAxisCannotOverruleTheOriginalDisputedDigit() {
  const {readTimingImages,timingPriceObservation}=await import('./entryTiming')
  const broad={priceMarker:{kind:'axis',text:'470.80'},frame:null,bars:[]}
  for (const [detail,third,expected] of [
    [{kind:'axis',text:'470.90'},{kind:'close',text:'470.90'},undefined],
    [{kind:'axis',text:'470.90'},{kind:'axis',text:'470.90'},undefined],
    [{kind:'axis',text:'470.90'},{kind:'axis',text:'470.80'},'价格轴标价 470.80'],
    [{kind:'close',text:'470.72'},{kind:'close',text:'470.72'},'收盘栏 470.72'],
  ] as const) {
    const replies:unknown[]=[broad,detail,third]
    const [row]=await readTimingImages([{dataUrl:'chart'}],()=>true,'q',undefined,async()=>{
      assert(replies.length)
      return {content:JSON.stringify(replies.shift())}
    },'short',undefined,[60],'AT-1')
    assert.equal(replies.length,0)
    assert.equal(timingPriceObservation(row,'short','QQQ'),expected)
    assert.equal(row.floor,null)
  }
}

export async function testCoveredReceiptWithoutTicketFragmentKeepsOnlyPricePrefix() {
  const {readTimingImages}=await import('./entryTiming')
  const chart={symbol:'BTCUSDT',frame:'4H',date:'2024-10-08',zone:'UTC',captured:'00:01:30',
    submitted:'00:01:30',start:'20:00:00',startDate:'2024-10-06',orderId:null,floorClear:true,floor:62427,bars:[]}
  const [row]=await readTimingImages([{dataUrl:'chart'}],()=>true,'q',undefined,async()=>({content:JSON.stringify(chart)}),
    'short',undefined,[240],'AT-751093')
  assert.equal(row.floor,null)
  assert.equal(row.floorFragment,62427)
  assert.equal(row.orderId,null)
}

export async function testReceiptClockCorrectionRequiresTwoIndependentDatedReadings() {
  const {readTimingImages}=await import('./entryTiming')
  const chart={frame:'4H',date:'2024-10-08',orderId:'AT-1',captured:'03:37:00',submitted:'00:01:30',
    start:'20:00:00',floor:62427.69,floorClear:true,bars:[['00:00',62224]]}
  const clocks={snapshotDate:'2024-10-08',snapshotTime:'00:01:30',orderDate:'2024-10-08',orderTime:'00:01:30'}
  for(const [more,expected] of [
    [[clocks,clocks],'00:01:30'],
    [[clocks,{...clocks,snapshotTime:'03:37:00'}],'03:37:00'],
    [[{...clocks,orderDate:'2024-10-07'}],'03:37:00'],
  ] as const){
    const replies:unknown[]=[chart,...more]
    const [row]=await readTimingImages([{dataUrl:'chart'}],()=>true,'q',undefined,async step=>{
      assert(!JSON.stringify(step.messages).includes('00:01:30'))
      assert(replies.length)
      return {content:JSON.stringify(replies.shift())}
    },'short',undefined,[240],'AT-1')
    assert.equal(row.captured,expected)
    assert.equal(replies.length,0)
  }
}
