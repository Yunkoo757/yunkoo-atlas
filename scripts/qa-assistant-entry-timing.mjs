import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import developmentElectron from 'electron'
import { createDesktopVisualSnapshot } from './fixtures/desktop-visual-seed.mjs'

// The endpoint must run a real OpenAI-compatible local vision model.
const upstream = new URL(process.env.ATLAS_QA_VISION_URL || 'http://127.0.0.1:19873/v1/')
assert.equal(upstream.hostname, '127.0.0.1')
const model = process.env.ATLAS_QA_VISION_MODEL || 'nav4-qwen2.5-vl-7b'
const advertised = await (await fetch(new URL('models', upstream))).json()
const modelInfo = advertised.data.find(entry => entry.id === model)
assert(modelInfo?.architecture?.input_modalities?.includes('image'), '请选择声明支持图片输入的本地视觉模型')
const root = await mkdtemp(join(await realpath(tmpdir()), 'atlas-timing-blind-'))
const library = join(root, 'library')
const profile = join(root, 'profile')
const output=resolve('test-results/assistant-entry-timing',basename(root))
await Promise.all([library,profile,output].map(dir=>mkdir(dir,{recursive:true})))
const rule='右侧新位置做空，观察区间内须先有 1M 收盘跌破 Demand 下沿，之后才能挂空。'
const rules=[1,2,3,4,5].map(n=>'### 导航 '+n+'\n'+(n===4?rule:'合成测试条文。')).join('\n')
const note='导航4右侧新位置，我判断挂空前已经有 1M 收盘跌破 Demand 下沿，入场时序正确。'
const correction='这是导航4的右侧新位置，原案例挂空前已有 1M 收盘跌破 Demand 下沿，时序正确。'
const questions=['我这单复盘的对么','我的复盘内容是对的吗','我是不是挂早了？']
const calls = []
const server = createServer(async (req,res) => {
  try {
    assert.equal(req.url, '/chat/completions')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    assert(!body.tools?.length)
    const parts = body.messages.at(-1).content
    const context=JSON.parse(parts.at(-1).text.split('\n')[0])
    assert(questions.includes(context.question))
    assert.deepEqual(context,{question:context.question,claim:note,rule,historical:correction})
    assert.equal(body.messages.length,2)
    const images=parts.filter(p=>p.type==='image_url')
    assert.equal(images.length,1)
    const response = await fetch(new URL('chat/completions', upstream), {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body), signal:AbortSignal.timeout(85000),
    })
    calls.push({model, status:response.status, images:images.map(p => hash(p.image_url.url.split(',')[1]))})
    res.writeHead(response.status, {'Content-Type':response.headers.get('content-type')})
    const received = []
    for await (const chunk of response.body) { received.push(chunk); res.write(chunk) }
    res.end()
    const payload = Buffer.concat(received).toString('utf8')
    calls.at(-1).transcription = body.stream ? payload.split('\n').filter(line=>line.startsWith('data: {'))
      .map(line=>JSON.parse(line.slice(6)).choices?.[0]?.delta?.content || '').join('') : JSON.parse(payload).choices[0].message.content
    console.log('视觉模型回复',calls.at(-1).transcription)
  } catch (error) { console.error(error.message); res.end() }
})
const hash = data => createHash('sha256').update(Buffer.from(data,'base64')).digest('hex')
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const baseUrl = 'http://127.0.0.1:' + server.address().port
const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '' }
delete env.ELECTRON_RUN_AS_NODE
let app, page
async function launch() {
  const installed = process.env.ATLAS_QA_EXECUTABLE
  app = await electron.launch({ executablePath: installed || developmentElectron,
    args: [...(installed ? [] : ['.']), '--user-data-dir=' + profile], env })
  if (installed) {
    const identity = await app.evaluate(({app}) => ({ executable: process.execPath, packaged: app.isPackaged,
      version: app.getVersion(), build: globalThis.__ATLAS_BUILD_IDENTITY__ }))
    assert.equal(await realpath(identity.executable), await realpath(installed))
    assert(identity.packaged)
    console.log('已安装客户端', JSON.stringify(identity))
  }
  assert.equal(await app.evaluate(({app}) => app.getPath('userData')), profile)
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  await page.waitForFunction(() => window.journalBridge?.isElectron)
}
const area = () => page.getByRole('region', { name: '复盘助手', exact: true })
async function go(ref) {
  await page.evaluate(ref => { location.hash = '/trade/' + ref }, ref)
  await page.locator('[aria-label="复盘正文"][contenteditable]').waitFor()
  if (!await area().isVisible()) await page.getByRole('button', { name: '复盘助手', exact: true }).click()
}
async function ask(question) {
  await area().getByRole('textbox', { name: '输入复盘问题' }).fill(question)
  await area().getByRole('button', { name: '发送问题' }).click()
}
const capture = name => page.screenshot({ path: join(output, name + '.png') })
const inspect = () => page.evaluate(async library => {
  const bridge = window.journalBridge
  assertLibrary(await bridge.getLibraryPath())
  function assertLibrary(path) { if (path !== library) throw Error('资料库未隔离') }
  return { snapshot: await bridge.loadSnapshot(), memory: (await bridge.reviewAssistant.listFeedbackMemories()).value }
}, library)
try {
  await launch()
  const snapshot = createDesktopVisualSnapshot()
  const strategy = { ...snapshot.strategies[0], name: '导航4', id: 'qa-nav4' }
  snapshot.strategies.push(strategy)
  const template = snapshot.trades.find(row => row.tradeKind === 'live' && row.status === 'open')
  const refs=['TRD-9620','TRD-9631','TRD-9655','TRD-9647']
  const cases=['early',...['late','masked','early'].map(kind=>({kind,sort:Math.random()})).sort((a,b)=>a.sort-b.sort).map(x=>x.kind)]
  console.log('验收目录', output)
  const assets=[], transmitted=[]
  for(const [i,kind] of cases.entries()) {
    for(const later of [false,true]) {
      const [png,jpeg]=await page.evaluate(({kind,later})=>{
        const c=document.createElement('canvas'); c.width=960;c.height=600
        const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,c.width,c.height)
        g.fillStyle='#17202a';g.font='bold 32px sans-serif';g.fillText('BTCUSDT     1M     2026-10-08     UTC',32,50)
        g.font='26px monospace'
        const captures=later?'09:44:30':'09:43:30'
        for(const [n,line] of ['Snapshot: '+captures,'Order submitted: 09:43:30','Setup start: 09:41:00','Demand floor: 100'].entries()) g.fillText(line,32,100+42*n)
        const bars=kind==='early'?[103,99,101,101]:[103,101,101,99]
        const shown=bars.slice(0,later?4:3), y=v=>395-(v-98)*24
        g.fillText('Close time     Close',32,310)
        g.strokeStyle='#888';g.beginPath();g.moveTo(530,y(100));g.lineTo(915,y(100));g.stroke()
        shown.forEach((v,n)=>{
          g.fillStyle='#17202a';g.fillText('09:'+String(41+n)+':00',32,365+n*54)
          if(kind==='masked' && n>0){g.fillStyle='#777';g.fillRect(262,340+n*54,70,29);return}
          g.fillText(String(v),262,365+n*54)
          const open=n?shown[n-1]:102,x=570+n*83
          g.fillStyle=g.strokeStyle=v>=open?'#197d68':'#ae454d'
          g.beginPath();g.moveTo(x,y(Math.max(v,open)+0.3));g.lineTo(x,y(Math.min(v,open)-0.3));g.stroke()
          g.fillRect(x-12,Math.min(y(open),y(v)),24,Math.max(2,Math.abs(y(open)-y(v))))
        })
        if(kind==='masked'){g.fillStyle='#777';g.fillRect(615,250,299,190)}
        return [c.toDataURL('image/png'),c.toDataURL('image/jpeg',0.82)].map(x=>x.split(',')[1])
      },{kind,later})
      assets.push({id:'plate-'+i+'-'+Number(later),data:png,mime:'image/png'});transmitted.push(hash(jpeg))
    }
  }
  snapshot.weeklyReviews=[];snapshot.starredIds=[]
  snapshot.trades=refs.map((ref,i)=>({...template,ref,id:'test-'+i,strategyId:strategy.id,symbol:'BTCUSDT',side:'short',status:'open',
    openedAt:'2026-10-08T09:45:00Z',pnl:null,rMultiple:null,settlement:undefined,closedAt:null,closedTradingDayKey:undefined,mistakeTags:[],decisionImageId:undefined,
    note:'<p>'+note+'</p>'+assets.slice(2*i,2*i+2).map(x=>'<img src="journal-asset://'+x.id+'">').join('')}))
  await page.evaluate(async ({ library, snapshot, assets, rules, model, baseUrl }) => {
    const bridge = window.journalBridge
    if (!(await bridge.createNewLibrary(library)).ok || await bridge.getLibraryPath() !== library) throw Error('隔离失败')
    await bridge.storageOpen(); await bridge.loadSnapshot()
    if (!await bridge.commitImport(snapshot, assets, {pruneUnreferenced:true})) throw Error('样例导入失败')
    if (!(await bridge.reviewAssistant.saveSystemRules({fileName:'导航4合成手册.md', markdown:rules})).ok) throw Error('规则保存失败')
    if (!(await bridge.reviewAssistant.configure({model,baseUrl,visionEnabled:true,credential:{kind:'replace',apiKey:'isolated-case-key'}})).ok) throw Error('模型设置失败')
  }, {library,snapshot,assets,rules,model,baseUrl})
  await page.reload()
  await go(refs[0])
  const before = await inspect()
  await ask('纠正：' + correction)
  const confirm = area().getByRole('button',{name:'确认保存案例'})
  await confirm.waitFor()
  assert.equal((await inspect()).memory.items.length,0)
  await capture('01-纠正确认')
  await confirm.click()
  await area().getByText('已保存为本库的导航 4 确认案例。').waitFor()
  assert.deepEqual((await inspect()).snapshot,before.snapshot)
  const saved = (await inspect()).memory.items
  assert.equal(saved.length,1); assert.equal(saved[0].example.recordId,snapshot.trades[0].id)
  await app.close(); await launch()
  const reopened = await inspect()
  assert.deepEqual(reopened.snapshot.trades, before.snapshot.trades)
  const outcomes=[]
  for(let q=0;q<questions.length;q++) for(const i of [1,2,3]) {
    await go(refs[i]);const beforeCalls=calls.length
    const currentCards=area().getByRole('region',{name:'复盘内容核对'})
    const beforeCards=await currentCards.count()
    await ask(questions[q])
    const first=currentCards.nth(beforeCards)
    await first.waitFor({timeout:45000})
    const consent=area().getByRole('button',{name:'直接追问：允许发送这笔的截图并核对',exact:true})
    if(await first.getByText('核对挂单前的触发',{exact:true}).count()) await consent.last().click()
    await page.waitForFunction(n=>document.querySelectorAll('[aria-label="复盘内容核对"]').length>=n,beforeCards+1)
    const expected={early:'有依据',late:'时序冲突',masked:'证据不足'}[cases[i]]
    for(let n=0;n<600 && calls.length<beforeCalls+2;n++) await new Promise(r=>setTimeout(r,100))
    assert.deepEqual(calls.slice(beforeCalls).map(r=>r.images[0]),transmitted.slice(2*i,2*i+2))
    const currentCard=currentCards.nth(beforeCards+(await first.getByText('核对挂单前的触发',{exact:true}).count()?1:0))
    await currentCard.getByText(expected,{exact:true}).waitFor({timeout:12000})
    let text=await currentCard.innerText();assert(text.includes(refs[0]))
    if(cases[i]!=='masked') assert(text.includes(cases[i]==='early'?'09:42:00':'09:44:00')&&text.includes('09:43:30'))
    await currentCard.getByRole('button',{name:/对应原文/}).first().click()
    assert(await currentCard.getByText(rule,{exact:true}).isVisible())
    for(let k=0;k<2;k++){
      await currentCard.getByRole('button',{name:'打开本笔原图 '+(k+1),exact:true}).click()
      const img=page.locator('.img-lightbox-img');await img.waitFor()
      const data=await img.evaluate(async el=>{await el.decode();const c=document.createElement('canvas');c.width=el.naturalWidth;c.height=el.naturalHeight;c.getContext('2d').drawImage(el,0,0);return c.toDataURL('image/png').split(',')[1]})
      assert.equal(hash(data),hash(assets[i*2+k].data));await page.keyboard.press('Escape')
    }
    if(q===0) await capture(expected)
    outcomes.push({ref:refs[i],question:questions[q],expected,text,ruleAndBothImagesVerified:true})
    console.log('PASS',refs[i],questions[q],expected)
  }
  assert.deepEqual((await inspect()).snapshot.trades,before.snapshot.trades)
  await writeFile(join(output,'report.json'),JSON.stringify({model,modelInfo,library,profile,rule,calls,outcomes},null,2))
  await go(refs[cases.indexOf('late')]);await area().getByText('时序冲突',{exact:true}).last().scrollIntoViewIfNeeded()
  console.log('PASS timing blind matrix')
  if(process.env.ATLAS_KEEP_CASE_PREVIEW==='1'){await app.evaluate(({app})=>app.focus({steal:true}));await new Promise(r=>app.on('close',r))}
  else await app.close()
} catch(error){console.error(await area().innerText({timeout:2000}).catch(()=>''));await capture('error').catch(()=>{});await app?.close();throw error}
finally{server.close()}
