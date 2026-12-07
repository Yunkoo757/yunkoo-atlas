import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createDesktopVisualSnapshot} from './desktop-visual-seed.mjs'
import {meter} from './assistant-historical-review.mjs'

// Each six-record block includes competing orders, a foreign chart, an overnight fill and incomplete evidence.
const statuses=['有依据','时序冲突','证据不足','有依据','证据不足','证据不足']
export async function verifyOrderReview({session,go,ask,area,inspect,capture,library,output}){
  const {app,page}=session()
  const snapshot=createDesktopVisualSnapshot()
  const template=snapshot.trades.find(t=>t.tradeKind==='live' && t.status==='open')
  const strategy={...snapshot.strategies[0],id:'qa-order-track',name:'导航4'}
  snapshot.strategies.push(strategy);snapshot.trades=[];snapshot.weeklyReviews=[];snapshot.starredIds=[]
  const holdout=process.env.ATLAS_QA_ORDER_HOLDOUT==='1'
  const expected=[],assets=[],fixture={}
  for(let i=0;i<24;i++){
    const slot=i%6, group=Math.floor(i/6), day='2026-10-'+String(7+group).padStart(2,'0')
    const orderId='QA-'+(58431+i*17),ref='TRD-'+(8401+i),cross=slot===3
    const long=holdout && group%2===0
    const late=slot===1 || (holdout && (slot===2 || slot===3) && group%2===0)
    const cutoff=day<'2026-10-10'?5:1
    const minute=cross?1435:615+slot*15
    const time=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')+':00'
    const openedAt=new Date(Date.parse(day+'T'+time(minute)+'Z')+(cross?45:2)*60000).toISOString()
    const attached=[]
    for(const frame of [cutoff,15]){
      const id='order-chart-'+i+'-'+frame
      const data=await page.evaluate(({frame,cutoff,orderId,day,minute,slot,i,long,late})=>{
        const time=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')+':00'
        const end=Math.floor(minute/frame)*frame,start=end-2*frame, submitted=time(minute).slice(0,-2)+'30'
        const floor=60100+i*19,prices=[12,late?4:-5,6].map(delta=>floor+(long?-delta:delta))
        const ticket=slot===2?'QA-'+(58431+(i-1)*17):slot===4?null:orderId
        const shownFrame=slot===5 && frame===cutoff?30:frame
        const c=document.createElement('canvas');c.width=1080;c.height=680
        const g=c.getContext('2d');g.fillStyle='#10202b';g.fillRect(0,0,1080,680)
        g.font='bold 28px monospace';g.fillStyle='white';g.fillText('BTCUSDT   '+shownFrame+'M    '+day+'   UTC',26,43)
        g.font='22px monospace'
        for(const [n,line] of ['Order ID: '+(ticket??'unavailable'),'Snapshot: '+submitted+'    Order submitted: '+submitted,'Setup start: '+time(start)+(long?'    Supply ceiling: ':'    Demand floor: ')+(slot===4?'unavailable':floor)].entries())g.fillText(line,26,83+n*35)
        const y=p=>290-(p-floor)*3
        for(let k=0;k<22;k++){const v=k<19?floor+Math.sin(k+i)*15:prices[k-19],o=v+Math.cos(k*3+i)*5,x=40+k*45;
          g.fillStyle=g.strokeStyle=v>=o?'#41bd99':'#ef7979';g.beginPath();g.moveTo(x,y(Math.max(v,o)+3));g.lineTo(x,y(Math.min(v,o)-4));g.stroke();g.fillRect(x-10,Math.min(y(v),y(o)),20,Math.max(2,Math.abs(y(v)-y(o))))}
        g.fillStyle='white';g.fillText('Completed candles in setup window',26,422);g.fillText('Close time       Open       High       Low       Close',26,470)
        const bars=prices.map((close,k)=>({time:time(start+k*frame),close}))
        bars.forEach((b,k)=>g.fillText([b.time,b.close+2,b.close+4,b.close-3,b.close].map((s,i)=>String(s).padEnd(i?11:15)).join(''),26,515+k*48))
        return {png:c.toDataURL('image/png').split(',')[1],jpeg:c.toDataURL('image/jpeg',0.82),reading:{orderId:ticket,symbol:'BTCUSDT',frame:shownFrame+'M',zone:'UTC',date:day,captured:submitted,submitted,start:time(start),floor:slot===4?null:floor,bars}}
      },{frame,cutoff,orderId,day,minute,slot,i,long,late})
      assets.push({id,mime:'image/png',data:data.png});attached.push(id);fixture[data.jpeg]=data.reading
    }
    expected.push({ref,outcome:slot===3 && late?'时序冲突':statuses[slot],slot})
    snapshot.trades.push({...template,id:'order-'+i,ref,strategyId:strategy.id,symbol:'BTCUSDT',side:long?'long':'short',openedAt,status:'open',closedAt:null,decisionImageId:undefined,tags:[],note:'<p>订单号：'+orderId+'。导航4右侧新位置，我认为'+(long?'挂多前已经收盘突破 Supply 上沿':'挂空前已经收盘跌破 Demand 下沿')+'。</p>'+attached.map(id=>'<img src="journal-asset://'+id+'">').join('')})
  }
  await page.evaluate(async({snapshot,assets,library})=>{
    const b=window.journalBridge
    if(!(await b.createNewLibrary(library)).ok||await b.getLibraryPath()!==library)throw Error('隔离失败')
    await b.storageOpen();await b.loadSnapshot();if(!await b.commitImport(snapshot,assets,{pruneUnreferenced:true}))throw Error('导入失败')
    for(const [i,frame] of [5,1].entries()){
      const markdown='# 手册 '+(i+1)+'.0 版\n生效日期：2026-10-'+(i?'10':'01')+'\n'+[1,2,3,4,5].map(n=>'### 导航 '+n+'\n'+(n===4?'右侧新位置须先有 '+frame+'M 收盘跌破 Demand 下沿后才能挂空。\n右侧新位置须先有 '+frame+'M 收盘突破 Supply 上沿后才能挂多。':'合成条文')).join('\n')
      if(!(await b.reviewAssistant.saveSystemRules({fileName:'样例.md',markdown})).ok)throw Error('导入规则失败')
    }
  },{snapshot,assets,library})
  await page.reload();await go(expected[0].ref);await meter(app,false,process.env.ATLAS_QA_HISTORICAL_FIXTURE==='1'?fixture:undefined)
  const start=Date.now();await ask('最近24笔我是不是总挂早了？');await area().getByRole('button',{name:'直接追问：允许核对这组原图'}).last().click()
  const card=area().getByRole('heading',{name:'挂单时序调查'}).last().locator('xpath=ancestor::section[1]')
  await card.waitFor({timeout:360000})
  const readings=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('atlas.reviewAssistant.timing.v1.')).map(k=>JSON.parse(localStorage.getItem(k)).images))
  await writeFile(join(output,'first-readings.json'),JSON.stringify(readings))
  const text=(await card.innerText()).replace(/\s+/g,' ')
  const rows=expected.map(row=>({...row,observed:statuses.find(s=>text.includes(row.ref+' · '+s))}))
  assert(rows.every(row=>row.observed))
  const firstPass=rows.map(row=>{
    const start=text.indexOf(row.ref+' · '+row.observed)
    const section=text.slice(start).split(/TRD-\d+ · (?:时序冲突|有依据|证据不足)/).at(1)?.split('交易证据')[0] ?? ''
    const completeRequest=row.slot===2 ? section.includes('订单号') : row.slot===4 ? section.includes('订单号') && /下沿|上沿/.test(section) : row.slot===5 ? /规则要求 (?:1|5)M/.test(section) : undefined
    return {...row,completeRequest}
  })
  await writeFile(join(output,'first-pass.json'),JSON.stringify({rows:firstPass,text},null,2))
  const errors=rows.filter(row=>row.observed!==row.outcome)
  // Review each disputed record and its rule before any write.
  let actions=3
  for(const row of [rows[0],...errors.filter(row=>row.ref!==rows[0].ref)]){
    for(const n of [1,2]){
      await card.getByRole('button',{name:'打开'+row.ref+' 原图 '+n,exact:true}).click()
      await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape');actions+=2
    }
    const li=card.getByRole('button',{name:'打开'+row.ref+' 原图 1',exact:true}).locator('xpath=ancestor::li[1]')
    await li.getByRole('button',{name:/对应原文/}).click();actions++
  }
  await area().getByRole('button',{name:'直接追问：查看证据不足的记录'}).last().click();actions++
  const wanted=rows.filter(row=>row.outcome==='时序冲突').map(row=>row.ref)
  const reported=rows.filter(row=>row.observed==='时序冲突').map(row=>row.ref)
  const exact=JSON.stringify(wanted)===JSON.stringify(reported)
  const mark=async q=>{
    await ask(q);const t=area().locator('.assistant-turn').last()
    await t.getByRole('button',{name:/执行已选/}).click({timeout:90000});await t.getByRole('region',{name:'执行结果回执'}).waitFor();actions+=3
  }
  if(exact) await mark('把刚才那'+wanted.length+'笔时序冲突的交易加上「待核」标签')
  else for(const ref of wanted){await go(ref);actions++;await mark('给这笔交易加上「待核」标签。')}
  assert.deepEqual((await inspect()).snapshot.trades.filter(t=>t.tags.includes('待核')).map(t=>t.ref).sort(),wanted.sort())
  for(const ref of exact?[null]:wanted.toReversed()){
    if(ref){await go(ref);actions++}
    await area().getByRole('button',{name:'一键整批撤销'}).last().click()
    await area().getByText('已撤销本次批次',{exact:true}).last().waitFor();actions++
  }
  assert(!(await inspect()).snapshot.trades.some(t=>t.tags.includes('待核')))
  const ms=Date.now()-start
  await go(rows[0].ref);await card.getByRole('heading',{name:'挂单时序调查'}).scrollIntoViewIfNeeded();await capture('复杂订单调查')
  if(process.env.ATLAS_QA_HISTORICAL_LAYOUT==='1'){
    const bounds=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getBounds())
    await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(1100,730);w.webContents.setZoomFactor(1.25)})
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const animations = document.querySelector('.trade-detail-layout')?.getAnimations({subtree: true}) ?? []
      await Promise.allSettled(animations.filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished))
    })
    const missing=card.getByText(/订单归属未核实/).first()
    await missing.scrollIntoViewIfNeeded()
    await missing.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}))
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert(await missing.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))}), '补证清单在视窗中可读')
    const layout=await area().evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,right:el.getBoundingClientRect().right,viewport:innerWidth}))
    assert(layout.scroll<=layout.width+1 && layout.right<=layout.viewport+1)
    const pixels=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    await writeFile(join(output,'补证125.png'),Buffer.from(pixels,'base64'))
    await app.evaluate(({BrowserWindow},b)=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setZoomFactor(1);w.setBounds(b)},bounds)
    await card.getByRole('heading',{name:'挂单时序调查'}).scrollIntoViewIfNeeded()
  }
  const report={rows:firstPass,text,actions,ms,calls:await app.evaluate(()=>globalThis.historicalQa.calls)}
  await writeFile(join(output,'orders.json'),JSON.stringify(report,null,2));console.log('ORDERS',output,errors.length,actions,ms)
  if(process.env.ATLAS_QA_REQUIRE_DIRECT==='1'){assert.equal(errors.length,0);assert(firstPass.every(row=>row.completeRequest!==false),'每项缺证须一次列明')}
}
