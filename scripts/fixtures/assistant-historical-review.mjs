import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createDesktopVisualSnapshot } from './desktop-visual-seed.mjs'

const refs = ['TRD-9620','TRD-9631','TRD-9655','TRD-9647']
const days = ['2026-10-12','2026-10-11','2026-10-09','2026-10-08']
const frames = [[1],[5,1],[1,5],[1,15]]
const expected = ['时序冲突','时序冲突','有依据','证据不足']
const question = '最近4笔我是不是总挂早了？'
const consent = '直接追问：允许核对这组原图'

async function seed(page, library) {
  const snapshot = createDesktopVisualSnapshot()
  const strategy = {...snapshot.strategies[0], id:'qa-historical',name:'导航4'}
  snapshot.strategies.push(strategy)
  const template = snapshot.trades.find(row=>row.tradeKind==='live' && row.status==='open')
  snapshot.weeklyReviews=[]; snapshot.starredIds=[]
  const assets = []
  const readings = {}
  snapshot.trades = []
  for (const [i,ref] of refs.entries()) {
    const images = []
    for (const frame of frames[i]) {
      const id = 'historical-'+i+'-'+frame
      // Two contradictory timeframes. Each plate has only information available at submission.
      const plate = await page.evaluate(({frame,day})=>{
        const c=document.createElement('canvas'); c.width=960;c.height=600
        const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,960,600)
        g.fillStyle='#17202a';g.font='bold 31px sans-serif';g.fillText('BTCUSDT     '+frame+'M     '+day+'     UTC',32,52)
        const minutes=[45-2*frame,45-frame,45]
        const time=m=>'09:'+String(m).padStart(2,'0')+':00'
        g.font='26px monospace'
        for(const [n,line] of ['Snapshot: 09:45:30','Order submitted: 09:45:30','Setup start: '+time(minutes[0]),'Demand floor: 100','Close time     Close'].entries()) g.fillText(line,32,105+45*n)
        const closes=frame===1?[103,101,102]:[103,99,102]
        const y=v=>420-(v-100)*25
        g.strokeStyle='#777';g.beginPath();g.moveTo(490,y(100));g.lineTo(905,y(100));g.stroke()
        closes.forEach((v,n)=>{
          g.fillStyle='#17202a';g.fillText(time(minutes[n]),32,360+60*n);g.fillText(String(v),265,360+60*n)
          const o=n?closes[n-1]:102, x=565+n*118
          g.fillStyle=g.strokeStyle=v>=o?'#197d68':'#ae454d'
          g.beginPath();g.moveTo(x,y(Math.max(o,v)+0.3));g.lineTo(x,y(Math.min(o,v)-0.3));g.stroke()
          g.fillRect(x-15,Math.min(y(o),y(v)),30,Math.max(2,Math.abs(y(o)-y(v))))
        })
        return {data:c.toDataURL('image/png').split(',')[1],jpeg:c.toDataURL('image/jpeg',0.82),
          reading:{symbol:'BTCUSDT',date:day,zone:'UTC',frame:frame+'M',captured:'09:45:30',submitted:'09:45:30',
            start:time(minutes[0]),floor:100,bars:closes.map((close,n)=>({time:time(minutes[n]),close}))}}
      },{frame,day:days[i]})
      readings[plate.jpeg] = plate.reading
      assets.push({id,data:plate.data,mime:'image/png'});images.push('<img src="journal-asset://'+id+'">')
    }
    snapshot.trades.push({...template,id:'historical-'+i,ref,symbol:'BTCUSDT',strategyId:strategy.id,side:'short',status:'open',tags:[],mistakeTags:[],
      pnl:null,rMultiple:null,closedAt:null,decisionImageId:undefined,openedAt:days[i]+'T09:46:00Z',
      note:'<p>导航4右侧新位置，我判断挂单前已经收盘跌破 Demand 下沿。</p>'+images.join('')})
  }
  const rules = [5,1].map((frame,i)=>'# 手册 '+(i+1)+'.0 版\n生效日期：2026-10-'+(i?'10':'01')+'\n'+[1,2,3,4,5].map(n=>'### 导航 '+n+'\n'+(n===4?'右侧新位置做空，观察区间内须先有 '+frame+'M 收盘跌破 Demand 下沿，之后才能挂空。':'合成测试条文。')).join('\n'))
  await Promise.all(rules.map((markdown,i) => writeFile(join(library,'..','historical-handbook-'+i+'.md'),markdown)))
  await page.evaluate(async ({library,snapshot,assets,rules})=>{
    const b=window.journalBridge
    if (!(await b.createNewLibrary(library)).ok || await b.getLibraryPath()!==library) throw Error('隔离失败')
    await b.storageOpen();await b.loadSnapshot()
    if (!await b.commitImport(snapshot,assets,{pruneUnreferenced:true})) throw Error('导入失败')
    for (const markdown of rules) if (!(await b.reviewAssistant.saveSystemRules({fileName:'隔离时序.md',markdown})).ok) throw Error('规则导入失败')
  },{library,snapshot,assets,rules})
  return readings
}

// Hold the second record before any network dispatch. Every billable request is completed and metered.
export async function meter(app, interrupt, fixture, replayDigest, emptyDigest) {
  await app.evaluate(({ipcMain},{interrupt,fixture,trackImages,replayDigest,emptyDigest,tracePrices})=>{
    const channel='review-assistant:agent-step'
    const handle=ipcMain._invokeHandlers.get(channel)
    if (!handle) throw Error('缺少助手 IPC')
    const state=globalThis.historicalQa={calls:[],pending:false}
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel,async (event,step)=>{
      if(interrupt && state.calls.length>=1) {state.pending=true;await new Promise(()=>{})}
      const uri=step.messages.flatMap(message=>Array.isArray(message.content)?message.content:[]).find(part=>part.type==='image_url')?.image_url?.url
      const photoDigest = trackImages && uri ? process.getBuiltinModule('node:crypto').createHash('sha256').update(uri).digest('hex') : undefined
      const text=step.messages.flatMap(message=>Array.isArray(message.content)?message.content:[]).find(part=>part.type==='text')?.text ?? ''
      if(emptyDigest && photoDigest===emptyDigest && text.startsWith('JSON: orderId')){
        state.calls.push({fixture:true,replayedEmpty:true,photoDigest})
        return {ok:true,value:{content:'invalid JSON',toolCalls:[],finishReason:'stop'}}
      }
      if(replayDigest && photoDigest===replayDigest && text.startsWith('JSON: orderId')){
        // v1.5.18 persisted transcription of the original failed read, paired by SHA-256.
        const reading={symbol:'BTCUSDT',frame:'60M',orderId:'AT-752444',date:'2024-10-12',zone:'UTC',
          captured:'04:01:30',submitted:'04:01:30',submittedDate:null,start:'01:00:00',startDate:'2024-10-12',floorClear:false,floor:null,
          bars:[['01:00:00',62840],['02:00:00',62733.67],['03:00:00',62554.97],['04:00:00',62568]].map(([time,close])=>({date:'2024-10-12',time,close}))}
        state.calls.push({fixture:true,replayed:true,photoDigest})
        return {ok:true,value:{content:JSON.stringify(reading),toolCalls:[],finishReason:'stop'}}
      }
      if (fixture) {
        if (!fixture[uri]) throw Error('受控端点只接受已登记的隔离原图')
        state.calls.push({fixture:true,photoDigest})
        const {clippedTicket,...chart}=fixture[uri]
        if (clippedTicket && text.startsWith('Inspect only the Order ID')) {
          return {ok:true,value:{content:JSON.stringify({visibility:'partial',orderId:clippedTicket}),toolCalls:[],finishReason:'stop'}}
        }
        const hasPrice=typeof chart.floor==='number'
        const transcription={...chart,snapshotDate:chart.date,rightEdge:hasPrice?'unobstructed':'covered',
          visibility:hasPrice?'clear':'covered',printedPrice:hasPrice?String(chart.floor):null,
          orderId:clippedTicket ?? chart.orderId,ticketClear:typeof chart.orderId==='string',floorClear:hasPrice}
        return {ok:true,value:{content:JSON.stringify(transcription),toolCalls:[],finishReason:'stop'}}
      }
      const start=Date.now(), reply=await handle(event,step)
      if(!reply.ok || !reply.value?.usage) {
        if(!trackImages) throw Error('未收到模型用量')
        state.calls.push({photoDigest,at:new Date(start).toISOString(),ms:Date.now()-start,missingUsage:true,ok:Boolean(reply.ok)})
        return reply
      }
      const diagnostics=tracePrices && uri ? {instruction:text.slice(0,45),answer:reply.value.content}:{}
      state.calls.push({photoDigest,...diagnostics,at:new Date(start).toISOString(),ms:Date.now()-start,...reply.value.usage})
      return reply
    })
  },{interrupt,fixture,trackImages:process.env.ATLAS_QA_MARKET==='1',replayDigest,emptyDigest,tracePrices:process.env.ATLAS_QA_BROKER_TRACE==='1' && Boolean(process.env.ATLAS_QA_BROKER)})
}

export async function verifyHistoricalReview({session,launch,go,ask,area,inspect,capture,library,output}) {
  const initial=session()
  const readings=await seed(initial.page,library)
  const fixture=process.env.ATLAS_QA_HISTORICAL_FIXTURE==='1' ? readings : undefined
  await initial.page.reload();await go(refs[0]);await meter(initial.app,true,fixture)
  const started=Date.now(), actions=['输入调查问题','发送问题','同意发送原图']
  await ask(question);await area().getByRole('button',{name:consent,exact:true}).click()
  await initial.page.waitForFunction(()=>document.body.innerText.includes('2/4 笔'),{},{timeout:120000})
  const first=await initial.app.evaluate(()=>globalThis.historicalQa)
  assert.equal(first.calls.length,1)
  await initial.app.close();await launch();await go(refs[0]);await meter(session().app,false,fixture)
  const resume=area().getByRole('button',{name:/直接追问：继续上次调查/}).last()
  const resumed=await resume.isVisible()
  if(resumed){await resume.click(); actions.push('继续剩余记录')}
  else {
    const previous=area().getByRole('button',{name:consent,exact:true}).last()
    if(!await previous.isVisible()){await ask(question);actions.push('重新输入调查问题','重新发送问题')}
    await area().getByRole('button',{name:consent,exact:true}).last().click();actions.push('重新同意核对全组')
  }
  const result=area().getByRole('heading',{name:'挂单时序调查'}).last().locator('xpath=ancestor::section[1]')
  await result.waitFor({timeout:240000})
  const text=await result.innerText(), judgedMs=Date.now()-started
  const normalized=text.replace(/\s+/g,' ')
  const observed=refs.map(ref=>expected.find(label=>normalized.includes(ref+' · '+label)))
  console.log('逐笔核对',JSON.stringify({observed,text}))
  await result.getByRole('button',{name:/打开TRD-9620 原图/}).first().click()
  await session().page.getByRole('dialog').waitFor();await session().page.keyboard.press('Escape')
  await result.getByRole('button',{name:/对应原文/}).first().click()
  actions.push('打开原图','关闭原图','展开原文')
  await area().getByRole('button',{name:'直接追问：查看证据不足的记录'}).last().click()
  await area().getByRole('heading',{name:'上次时序调查'}).last().waitFor()
  actions.push('查看缺证记录')
  // Mark precisely the conflicts actually returned and verify both the write and rollback.
  const reported=refs.filter((_,i)=>observed[i]==='时序冲突')
  await ask('把刚才那'+reported.length+'笔时序冲突的交易加上「待核」标签')
  const turn=area().locator('.assistant-turn').last()
  await turn.locator('.assistant-answer-content').waitFor()

  await turn.getByRole('button',{name:/执行已选/}).click()
  await turn.getByRole('region',{name:'执行结果回执'}).waitFor()
  assert.deepEqual((await inspect()).snapshot.trades.filter(t=>t.tags.includes('待核')).map(t=>t.ref).sort(),reported.sort())
  actions.push('输入标记指令','发送标记指令','确认执行')
  const nativeActions = actions.length
  const manualRows = refs.filter((_,i)=>observed[i]!==expected[i])
  const additional=[]
  for (const ref of manualRows) {
    const index=refs.indexOf(ref)
    const path=join(library,'..','historical-handbook-'+(days[index]>='2026-10-10'?1:0)+'.md')
    // Reproduce source lookup in a local read-only viewer. The oracle stands in for human judgment.
    const source=await session().app.evaluate(async ({BrowserWindow},file)=>{
      const win=new BrowserWindow({show:false,webPreferences:{sandbox:true}})
      try {await win.loadFile(file);return await win.webContents.executeJavaScript('document.body.innerText')}
      finally {win.destroy()}
    },path)
    assert(source.includes((days[index]>='2026-10-10'?'1M':'5M')+' 收盘'))
    actions.push('打开历史手册','关闭历史手册')
    for(let i=0;i<frames[index].length;i++){
      await result.getByRole('button',{name:'打开'+ref+' 原图 '+(i+1),exact:true}).click()
      await session().page.getByRole('dialog').waitFor();await session().page.keyboard.press('Escape')
      actions.push('逐图核对 '+ref,'关闭原图')
    }
  }
  for(const ref of manualRows.filter(ref=>expected[refs.indexOf(ref)]==='时序冲突' && !reported.includes(ref))){
    await go(ref);await ask('给这笔交易加上「待核」标签。')
    const extra=area().locator('.assistant-turn').last()
    await extra.getByRole('button',{name:/执行已选/}).click();await extra.getByRole('region',{name:'执行结果回执'}).waitFor()
    actions.push('打开交易 '+ref,'输入单笔操作','发送单笔操作','确认单笔执行');additional.push(ref)
  }
  assert.deepEqual((await inspect()).snapshot.trades.filter(t=>t.tags.includes('待核')).map(t=>t.ref).sort(),refs.filter((_,i)=>expected[i]==='时序冲突').sort())
  for(const ref of additional.reverse()){
    await go(ref)
    await area().getByRole('button',{name:'一键整批撤销'}).last().click()
    await area().getByText('已撤销本次批次',{exact:true}).last().waitFor();actions.push('撤销补做')
  }
  if(additional.length){await go(refs[0]);actions.push('返回调查')}
  await turn.getByRole('button',{name:'一键整批撤销'}).click();await turn.getByText('已撤销本次批次',{exact:true}).waitFor()
  assert(!(await inspect()).snapshot.trades.some(t=>t.tags.includes('待核')))
  actions.push('撤销批次')
  const ms=Date.now()-started
  await result.getByRole('heading',{name:'挂单时序调查'}).scrollIntoViewIfNeeded()
  await capture('跨版本调查')
  if(process.env.ATLAS_QA_HISTORICAL_LAYOUT==='1'){
    const {app,page}=session()
    const initial=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getBounds())
    async function verifyLayout(name) {
      await result.getByRole('heading',{name:'挂单时序调查'}).scrollIntoViewIfNeeded()
      await page.evaluate(async ()=>{await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));await Promise.allSettled(document.querySelector('.trade-detail-layout')?.getAnimations({subtree:true}).filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished)??[])})
      const geometry=await area().evaluate(el=>({w:el.clientWidth,scroll:el.scrollWidth,h:el.clientHeight,
        viewport:[window.innerWidth,window.innerHeight],bounds:el.getBoundingClientRect().toJSON(),font:getComputedStyle(el).fontSize}))
      assert(geometry.w>0 && geometry.h>0 && geometry.scroll<=geometry.w+2)
      assert(geometry.bounds.left>=0 && geometry.bounds.right<=geometry.viewport[0]+1 && geometry.bounds.bottom<=geometry.viewport[1]+1)
      assert(await area().evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.right-20,b.top+24))}),'浮窗操作区被其他面板遮挡')
      const pixels=await app.evaluate(async ({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
      await writeFile(join(output,name+'.png'),Buffer.from(pixels,'base64'));console.log('桌面布局',name,JSON.stringify(geometry))
      await result.getByRole('button',{name:/对应原文/}).last().click()
      assert(await result.locator('details[open][data-system-rule]').last().isVisible())
    }
    await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(1100,730);w.webContents.setZoomFactor(1.25)})
    await verifyLayout('小窗口125%')
    await app.evaluate(({BrowserWindow},bounds)=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setZoomFactor(1);w.setBounds(bounds)},initial)
    await verifyLayout('实际窗口100%')
    await result.getByRole('heading',{name:'挂单时序调查'}).scrollIntoViewIfNeeded()
    await page.bringToFront()
  }
  const calls=first.calls.concat(await session().app.evaluate(()=>globalThis.historicalQa.calls))
  const report={provider:fixture?'fixture':'deepseek-flash',refs,expected,observed,correct:observed.filter((v,i)=>v===expected[i]).length,resumed,actions,nativeActions,manualRows,judgedMs,ms,calls,text}
  await writeFile(join(output,'historical.json'),JSON.stringify(report,null,2))
  console.log('HISTORICAL',JSON.stringify({output,...report,text:undefined}))
  if(process.env.ATLAS_QA_REQUIRE_DIRECT==='1'){
    assert.deepEqual(observed,expected);assert(resumed);assert.equal(calls.length,frames.flat().length)
    assert(text.includes('1.0 版') && text.includes('2.0 版') && /规则要求 5M 收盘。原图只辨认出 (?:1M、15M|15M、1M)/.test(text))
  }
}
