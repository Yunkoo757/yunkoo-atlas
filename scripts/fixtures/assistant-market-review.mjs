import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createDesktopVisualSnapshot} from './desktop-visual-seed.mjs'
import {meter} from './assistant-historical-review.mjs'
import {brokerChartExamples} from './assistant-broker-charts.mjs'

const supported = '有依据', conflict = '时序冲突', unknown = '证据不足'
const question = '最近12笔我是不是总挂早了？'
const iso = ms => new Date(ms).toISOString()
const day = ms => iso(ms).slice(0,10)
const time = ms => iso(ms).slice(11,19)

async function marketSeries() {
  const csv = await readFile(new URL('btcusdt-2024-10-hourly.csv',import.meta.url),'utf8')
  const hourly = csv.trim().split('\n').slice(1).map(line => line.split(',').map(Number))
  const four = []
  for (let i=0;i<hourly.length;i+=4) {
    const group = hourly.slice(i,i+4)
    four.push([group.at(-1)[0],group[0][1],Math.max(...group.map(c=>c[2])),Math.min(...group.map(c=>c[3])),
      group.at(-1)[4],group.reduce((v,c)=>v+c[5],0)])
  }
  return {60:hourly,240:four}
}

// The field masks are burned into the image. No source values or expected outcomes reach the model.
function drawTerminal({series,rows,header,ticket,floor,side,maskTicket,maskPrice,partial,layout,withoutTable}) {
  const canvas=document.createElement('canvas')
  canvas.width=1250; canvas.height=790
  const g=canvas.getContext('2d')
  const text=(s,x,y,size=18,color='#c4d0da')=>{g.font=size+'px monospace';g.fillStyle=color;g.fillText(s,x,y)}
  g.fillStyle='#101822';g.fillRect(0,0,1250,790)
  text('BTCUSDT    '+header.frame+'    SPOT    UTC',24,40,28,'#fff')
  text('Order detail',835,39,25,'#fff')
  const top=Math.max(...series.map(c=>c[2])), bottom=Math.min(...series.map(c=>c[3]))
  const y=p=>80+(top-p)/(top-bottom)*340
  const dx=704/series.length
  for(let i=0;i<=5;i++){
    const py=80+i*68
    g.strokeStyle='#293442';g.beginPath();g.moveTo(22,py);g.lineTo(740,py);g.stroke()
    text((top-(top-bottom)*i/5).toFixed(0),744,py,15)
  }
  const maxVolume=Math.max(...series.map(c=>c[5]))
  series.forEach((c,i)=>{
    const x=26+i*dx
    g.strokeStyle=g.fillStyle=c[4]>=c[1]?'#46b59c':'#da7786'
    g.beginPath();g.moveTo(x,y(c[2]));g.lineTo(x,y(c[3]));g.stroke()
    g.fillRect(x-dx*.32,Math.min(y(c[1]),y(c[4])),dx*.64,Math.max(1,Math.abs(y(c[1])-y(c[4]))))
    g.fillRect(x-dx*.32,518,dx*.64,-c[5]/maxVolume*74)
    if(i%9===0)text(new Date(c[0]).toISOString().slice(5,10),x,545,14)
  })
  g.strokeStyle='#cba864';g.beginPath()
  for(let i=4;i<series.length;i++){
    const ma=series.slice(i-4,i+1).reduce((s,c)=>s+c[4],0)/5
    if(i===4)g.moveTo(26+i*dx,y(ma));else g.lineTo(26+i*dx,y(ma))
  }
  g.stroke()
  if(layout==='bare'){
    const only=document.createElement('canvas');only.width=810;only.height=365
    only.getContext('2d').drawImage(canvas,0,66,810,365,0,0,810,365)
    return {png:only.toDataURL('image/png').split(',')[1],jpeg:only.toDataURL('image/jpeg',0.82)}
  }
  text('Volume   BTC      MA(5)',24,570,17)
  text('Order ID: '+ticket,835,86,20)
  if(maskTicket){g.fillStyle='#627081';g.fillRect(partial?1005:951,65,partial?67:265,27)}
  text('Snapshot: '+header.date,835,135,20)
  text(header.captured+' UTC',835,164,20)
  text('Submitted: '+header.submittedDate,835,211,20)
  text(header.submitted+' UTC',835,240,20)
  text('Setup start: '+header.startDate,835,290,20)
  text(header.start+' UTC',835,319,20)
  if(layout==='axis'){
    const py=y(floor)
    g.strokeStyle='#cca66b';g.beginPath();g.moveTo(22,py);g.lineTo(820,py);g.stroke()
    const label=(side==='long'?'Supply upper: ':'Demand lower: ')+floor.toLocaleString('en-US',{minimumFractionDigits:2})
    g.fillStyle='#403626';g.fillRect(524,py-19,300,26)
    text(label,532,py,19,'#ffe09b')
    if(maskPrice){
      const dot=label.lastIndexOf('.')
      g.fillStyle='#8893a1';g.fillRect(partial?532+g.measureText(label.slice(0,dot)).width:680,py-20,90,25)
    }
    text('Last   '+rows.at(-1)[4].toFixed(2),835,400,20)
  }else{
    text(side==='long'?'Supply upper edge':'Demand lower edge',835,370,20)
    text(String(floor),835,401,24)
    if(maskPrice){g.fillStyle='#627081';g.fillRect(partial?(maskTicket?862:909):832,376,partial?66:256,32)}
  }
  text('Limit  /  Good till cancelled',835,464,19)
  if(!withoutTable) text('Closed candles  |  UTC   •   close time / price',24,609,20,'#fff')
  if(!withoutTable) rows.forEach((c,i)=>{
    const stamp=new Date(c[0]).toISOString().slice(0,16).replace('T',' ')
    text(stamp+'   '+c[4].toFixed(2),24+Math.floor(i/4)*405,647+(i%4)*32,20)
  })
  return {png:canvas.toDataURL('image/png').split(',')[1],jpeg:canvas.toDataURL('image/jpeg',0.82)}
}

export async function verifyMarketReview({session,launch,go,ask,area,inspect,capture,library,output}) {
  let {app,page}=session()
  const data=await marketSeries(), snapshot=createDesktopVisualSnapshot()
  const template=snapshot.trades.find(t=>t.tradeKind==='live' && t.status==='open')
  const strategy={...snapshot.strategies[0],id:'market-nav4',name:'导航4'}
  snapshot.strategies.push(strategy);snapshot.trades=[];snapshot.weeklyReviews=[];snapshot.starredIds=[]
  const assets=[], truth=[], fixture={}
  const expectedByImage=new Map()
  const variant=process.env.ATLAS_QA_BROKER
  if(variant && !['full','axis'].includes(variant))throw Error('未知券商测试组')
  const examples=variant?await brokerChartExamples(page,variant):new Map()
  let supplement, replayDigest, emptyDigest
  for(let i=0;i<12;i++){
    const older=i<6, frame=older?240:60, slot=i%6
    const end=Date.UTC(2024,9,older?8:11,0)+i*4*3600000
    const series=data[frame].filter(c=>c[0]<=end).slice(-34)
    const rows=series.slice(older?-8:-4), start=rows[0][4]
    const low=Math.min(...rows.map(c=>c[4])),high=Math.max(...rows.map(c=>c[4]))
    const side=low<start?'short':'long'
    const shouldTrigger=slot!==1
    const floor=+(shouldTrigger ? (start+(side==='short'?low:high))/2 : (side==='short'?low-10:high+10)).toFixed(2)
    const ticket='AT-'+(751093+i*193), other='AT-'+(751093+(i-1)*193)
    const at=rows.at(-1)[0]+90000
    const header={symbol:'BTCUSDT',frame:frame/60+'H',zone:'UTC',date:day(at),captured:time(at),submitted:time(at),
      submittedDate:day(at),startDate:day(rows[0][0]),start:time(rows[0][0])}
    // One receipt is from two days later at the same clock time as submission.
    if(slot===5) header.date=day(at+2*86400000)
    const original=examples.get(i)
    const maskedId=i===0 || (slot===2 && !older), maskedPrice=i===0 || slot===4
    const print=async (maskTicket,maskPrice,printed)=>{
      if(original){
        fixture[original.jpeg]={symbol:original.symbol,frame:original.frame,orderId:null,bars:[],
          priceMarker:{kind:i===5?'close':'axis',text:original.quotes[0]}}
        return original.png
      }
      const layout=variant && [0,1,4,6,10].includes(i)?'axis':variant && i===9?'bare':undefined
      const withoutTable=Boolean(variant && (i===4 || (i===0 && maskTicket)))
      const bitmap=await page.evaluate(drawTerminal,{series,rows,header,ticket:printed,floor,side,maskTicket,maskPrice,layout,withoutTable,partial:process.env.ATLAS_QA_PARTIAL==='1'})
      if(i===0 && maskTicket && process.env.ATLAS_QA_REPLAY_EMPTY==='1')
        emptyDigest=createHash('sha256').update(bitmap.jpeg).digest('hex')
      fixture[bitmap.jpeg]=layout==='bare'?{bars:[]}:{...header,caption:side==='long'?'Supply upper edge':'Demand lower edge',orderId:maskTicket?null:printed,
        clippedTicket:maskTicket && process.env.ATLAS_QA_PARTIAL==='1' ? printed.slice(0,4) : undefined,floor:maskPrice?null:floor,
        bars:withoutTable?[]:rows.map(c=>({date:day(c[0]),time:time(c[0]),close:c[4]}))}
      return bitmap.png
    }
    const id='market-'+i, ref='TRD-'+(8701+i)
    let pixels=await print(maskedId,(variant && i===4)?false:maskedPrice,slot===3?other:ticket)
    if(i===7 && process.env.ATLAS_QA_REPLAY_8708==='1'){
      // Preserve the failed run's actual pixels across OS font renderers.
      const archived=await readFile(new URL('trd-8708-boundary.png',import.meta.url))
      assert.equal(createHash('sha256').update(archived).digest('hex'),'1b00f3ad1c61a4d4d369fa38c2f53f1e18720ffc3bfc6f4879d96109dbb77303')
      pixels=archived.toString('base64')
      const jpeg=await page.evaluate(async png=>{
        const image=new Image();image.src='data:image/png;base64,'+png;await image.decode()
        const c=document.createElement('canvas');c.width=image.naturalWidth;c.height=image.naturalHeight
        c.getContext('2d').drawImage(image,0,0)
        return c.toDataURL('image/jpeg',0.82)
      },pixels)
      replayDigest=createHash('sha256').update(jpeg).digest('hex')
      fixture[jpeg]={...header,caption:'Demand lower edge',orderId:ticket,floor,bars:rows.map(c=>({date:day(c[0]),time:time(c[0]),close:c[4]}))}
    }
    assets.push({id,mime:'image/png',data:pixels})
    expectedByImage.set(id,{
      boundary:original || (variant && i===9) || (maskedPrice && !(variant && i===4))?null:floor,
      noCloseSeries:Boolean(original || (variant && [0,4,9].includes(i))),
    })
    if(i===0) supplement=await print(false,false,ticket)
    const intact=shouldTrigger?supported:conflict, initial=slot===1 ? conflict : maskedId || maskedPrice || slot===3 || slot===5 ? unknown : intact
    const top=Math.max(...series.map(c=>c[2])), bottom=Math.min(...series.map(c=>c[3]))
    const visible=original?.quotes ?? (variant && i===9?Array.from({length:6},(_,n)=>(top-(top-bottom)*n/5).toFixed(0)):
      variant && i===4?[String(floor)]:undefined)
    truth.push({ref,initial,final:i===0?intact:initial,visible})
    snapshot.trades.push({...template,id,ref,symbol:original?.symbol??'BTCUSDT',side,strategyId:strategy.id,status:'open',closedAt:null,
      openedAt:iso(Date.UTC(2024,9,16,12)+i*1000),decisionImageId:undefined,tags:[],
      note:'<section data-review-context="true"><p>订单号：'+ticket+'。导航4右侧新位置，挂单时已收盘触发。</p></section><img src="journal-asset://'+id+'"><p>收盘核对</p>'})
  }
  await page.evaluate(async ({library,snapshot,assets})=>{
    const b=window.journalBridge
    if(!(await b.createNewLibrary(library)).ok || await b.getLibraryPath()!==library)throw Error('资料库未隔离')
    await b.storageOpen();await b.loadSnapshot()
    if(!await b.commitImport(snapshot,assets,{pruneUnreferenced:true}))throw Error('样本导入失败')
    for(const [date,frame] of [['01','4H'],['10','60M']]){
      const markdown='# 手册 '+date+'\n生效日期：2024-10-'+date+'\n'+[1,2,3,4,5].map(n=>'### 导航 '+n+'\n'+(n===4?
        ['收盘跌破 Demand 下沿后才能挂空。','收盘突破 Supply 上沿后才能挂多。'].map(rule=>'右侧新位置须先有 '+frame+' '+rule).join('\n'):'样本')).join('\n')
      if(!(await b.reviewAssistant.saveSystemRules({markdown,fileName:date+'.md'})).ok)throw Error('规则导入失败')
    }
  },{library,snapshot,assets})
  await page.reload();await go(truth[0].ref)
  await meter(app,false,process.env.ATLAS_QA_HISTORICAL_FIXTURE==='1'?fixture:undefined,replayDigest,emptyDigest)
  const actions=[]
  const button=name=>area().getByRole('button',{name:'直接追问：'+name,exact:true}).last()
  async function initialQuery(){
    await ask(question);actions.push('填写问题','发送')
    await button('允许核对这组原图').click();actions.push('授权读图')
  }
  const cards=()=>area().getByRole('heading',{name:'挂单时序调查',exact:true})
  async function results(n,field){
    const card=cards().nth(n).locator('xpath=ancestor::section[1]')
    const retry=area().getByRole('button',{name:'重试',exact:true})
    for(let attempt=0;attempt<2;attempt++){
      await card.or(retry).first().waitFor({timeout:240000})
      if(await card.isVisible())break
      await retry.click();actions.push('重试读图')
    }
    await card.waitFor({timeout:240000})
    const body=(await card.innerText()).replace(/\s+/g,' ')
    const rows=truth.map(t=>({...t,observed:[unknown,supported,conflict].find(v=>body.includes(t.ref+' · '+v))}))
    assert(rows.every(r=>r.observed))
    const details=rows.map((r,i)=>{
      const line=body.split(r.ref+' · '+r.observed)[1].split(/TRD-\d+ ·|交易证据/)[0]
      if(i===0 && field==='initial' && process.env.ATLAS_QA_REPLAY_EMPTY==='1'){
        const required=['订单号','提交日期','连续收盘']
        return {ref:r.ref,missing:required.filter(token=>!line.includes(token))}
      }
      if(variant && r.visible){
        const prices=Array.from(line.matchAll(/(?:下沿|上沿|收盘栏|价格轴标价|图示报价|图示价格)\s+((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?![.\d])/g),
          match=>Number(match[1].replace(/,/g,'')))
        const expected=r.visible.map(Number)
        const requested=examples.has(i) || i===9 ? ['订单号','提交','数据窗口',/下沿|上沿/] : [/数据窗口|已收盘|连续收盘/]
        return {ref:r.ref,prices,offTarget:prices.filter(p=>!expected.includes(p)),
          missing:prices.some(p=>expected.includes(p))?[]:['可读价格'],
          missingRequest:requested.filter(token=>typeof token==='string'?!line.includes(token):!token.test(line)).map(String)}
      }
      const required=examples.has(i) || (variant && i===9)?[]:[i<6?'01.md':'10.md']
      if(r[field]===unknown && !examples.has(i) && !(variant && i===9)){
        if(i===0 || i%6===3 || i===8) required.push('订单号')
        if(i===0 || i%6===4) required.push(/下沿|上沿/)
        if(i%6===5) required.push('同一时刻',i<6?'240M':'60M')
      }
      return {ref:r.ref,missing:required.filter(token=>typeof token==='string'?!line.includes(token):!token.test(line)).map(String)}
    })
    return {rows,body,details,wrong:rows.filter(r=>r.observed!==r[field]).length}
  }
  const started=Date.now()
  await initialQuery()
  const first=await results(0,'initial')
  const transcriptions=()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('atlas.reviewAssistant.timing.v1.')).map(k=>JSON.parse(localStorage.getItem(k)).images))
  await writeFile(join(output,'first-readings.json'),JSON.stringify(await transcriptions()))
  const initialCalls=await app.evaluate(()=>globalThis.historicalQa.calls)
  const callsBefore=initialCalls.length
  await button('查看证据不足的记录').click();actions.push('展开缺证清单')
  const editor=page.locator('[aria-label="复盘正文"][contenteditable]')
  await editor.locator('p').last().click()
  await page.keyboard.press('End')
  await editor.evaluate((el,png)=>{
    const data=new DataTransfer()
    data.items.add(new File([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],'补证回执.png',{type:'image/png'}))
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
  },supplement)
  actions.push('定位复盘正文','粘贴一张补证回执')
  await page.waitForFunction(async ref=>{
    const t=(await window.journalBridge.loadSnapshot()).trades.find(t=>t.ref===ref)
    return t.note.includes('journal-asset://market-0') && /journal-asset:\/\/[0-9a-f]{8}-/.test(t.note)
  },truth[0].ref)
  let priorCalls=[]
  if(process.env.ATLAS_QA_MARKET_RESTART==='1'){
    await app.close();await launch();({app,page}=session());await go(truth[0].ref)
    await meter(app,false,process.env.ATLAS_QA_HISTORICAL_FIXTURE==='1'?fixture:undefined,replayDigest)
    priorCalls=initialCalls
    actions.push('重启并返回原调查')
  }
  const resume=button('允许核对补证后的原图')
  if(await resume.count()){await resume.click();actions.push('授权接续核对')}
  else await initialQuery()
  const last=await results(1,'final')
  const afterReadings=priorCalls.concat(await app.evaluate(()=>globalThis.historicalQa.calls))
  const callsAfter=afterReadings.length
  const previouslyRead=new Set(initialCalls.map(c=>c.photoDigest))
  const supplementImages=[...new Set(afterReadings.slice(callsBefore).map(c=>c.photoDigest))]
  const repeatedImages=supplementImages.filter(digest=>previouslyRead.has(digest)).length
  await writeFile(join(output,'last-readings.json'),JSON.stringify(await transcriptions()))
  const card=cards().nth(1).locator('xpath=ancestor::section[1]')
  const wanted=truth.filter(r=>r.final===conflict).map(r=>r.ref)
  const matched=last.rows.filter(r=>r.observed===conflict).map(r=>r.ref)
  for(const r of last.rows.filter((r,i)=>i===0 || r.observed!==r.final || (r.visible && last.details[i].missing.length))){
    const link=card.getByRole('button',{name:'打开'+r.ref+' 原图 1',exact:true})
    if(await link.count()){
      await link.click();await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape');actions.push('查看原图','关闭原图')
    } else {await go(r.ref);await editor.locator('img').first().dblclick();await page.keyboard.press('Escape');await go(truth[0].ref);actions.push('定位争议记录','查看记录原图','关闭原图','返回调查')}
  }
  const batch=JSON.stringify(wanted)===JSON.stringify(matched)
  for(const ref of batch?[null]:wanted){
    if(ref){await go(ref);actions.push('定位待标记记录')}
    await ask(ref?'给这笔交易加上「待核」标签。':'把刚才那'+wanted.length+'笔时序冲突的交易加上「待核」标签')
    const turn=area().locator('.assistant-turn').last()
    actions.push('填写标记指令','发送')
    try {
      await turn.getByRole('button',{name:/执行已选/}).click({timeout:90000})
      actions.push('确认标记')
      await turn.getByRole('region',{name:'执行结果回执'}).waitFor()
    } catch (error) {
      const calls=priorCalls.concat(await app.evaluate(()=>globalThis.historicalQa.calls))
      await writeFile(join(output,'incomplete-market.json'),JSON.stringify({phase:'标记交易',ref,first,last,
        actions,ms:Date.now()-started,calls,supplementImages:supplementImages.length,repeatedImages},null,2))
      throw error
    }
  }
  assert.deepEqual((await inspect()).snapshot.trades.filter(t=>t.tags.includes('待核')).map(t=>t.ref).sort(),wanted.sort())
  for(const ref of batch?[null]:wanted.toReversed()){
    if(ref){await go(ref);actions.push('定位待撤销记录')}
    await area().getByRole('button',{name:'一键整批撤销'}).last().click()
    await area().getByText('已撤销本次批次',{exact:true}).last().waitFor();actions.push('撤销标记')
  }
  assert(!(await inspect()).snapshot.trades.some(t=>t.tags.includes('待核')))
  const priceChecks=[]
  if(variant){
    for(const images of await transcriptions())for(const [key,entry] of Object.entries(images)){
      const [,recordId,assetId]=JSON.parse(key)
      if(recordId!==assetId || !expectedByImage.has(assetId))continue
      const expected=expectedByImage.get(assetId),reading=entry.reading
      priceChecks.push({ref:truth[Number(assetId.split('-')[1])].ref,expected:expected.boundary,
        observed:reading.floor??null,unprintedCloses:expected.noCloseSeries && Boolean(reading.bars?.length)})
    }
    assert.equal(priceChecks.length,truth.length)
  }
  const report={first,last,priceChecks,callsBefore,callsAfter,supplementImages:supplementImages.length,repeatedImages,actions,ms:Date.now()-started,calls:priorCalls.concat(await app.evaluate(()=>globalThis.historicalQa.calls))}
  await writeFile(join(output,'market.json'),JSON.stringify(report,null,2))
  await go(truth[0].ref);await card.getByText(truth[0].ref+' · '+last.rows[0].observed,{exact:true}).last().scrollIntoViewIfNeeded()
  await capture('补证后调查')
  if(process.env.ATLAS_QA_HISTORICAL_LAYOUT==='1'){
    const initial=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getBounds())
    await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(1100,730);w.webContents.setZoomFactor(1.25)})
    const label=card.getByText(truth[0].ref+' · '+last.rows[0].observed,{exact:true}).last()
    await page.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await Promise.allSettled(document.querySelector('.trade-detail-layout')?.getAnimations({subtree:true}).filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished)??[])})
    await label.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
    assert(await label.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))}))
    const pixels=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    await writeFile(join(output,'补证后125.png'),Buffer.from(pixels,'base64'))
    await app.evaluate(({BrowserWindow},b)=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setZoomFactor(1);w.setBounds(b)},initial)
    await label.scrollIntoViewIfNeeded()
  }
  console.log('MARKET',output,first.wrong,last.wrong,actions.length,report.ms,callsBefore,callsAfter)
  if(process.env.ATLAS_QA_REQUIRE_DIRECT==='1'){
    if(process.env.ATLAS_QA_REPLAY_8708==='1')assert.equal(report.calls.filter(call=>call.replayed).length,1)
    assert.equal(first.wrong,0);assert.equal(last.wrong,0)
    for(const report of [first,last]) assert.deepEqual(report.details.filter(row=>row.missing.length),[])
    const retried=process.env.ATLAS_QA_REPLAY_EMPTY==='1'
    if(retried)assert.equal(report.calls.filter(call=>call.replayedEmpty).length,2)
    assert.equal(supplementImages.length,retried?2:1);assert.equal(repeatedImages,retried?1:0)
    const line=first.body.split(truth[0].ref+' · 证据不足')[1].split(/TRD-\d+ ·|交易证据/)[0]
    if(!retried)assert(line.includes('订单号') && /下沿|上沿/.test(line))
  }
}
