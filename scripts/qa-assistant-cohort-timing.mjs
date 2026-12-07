import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import developmentElectron from 'electron'
import {verifyMarketReview} from './fixtures/assistant-market-review.mjs'
import {verifyOrderReview} from './fixtures/assistant-order-review.mjs'
import { verifyHistoricalReview } from './fixtures/assistant-historical-review.mjs'
import { verifyTimingWorkflow } from './fixtures/assistant-timing-workflow.mjs'
import { createDesktopVisualSnapshot } from './fixtures/desktop-visual-seed.mjs'

// The isolated profile uses the official endpoint and is discarded after verification.
const model = 'deepseek-flash'
const key = process.env.ATLAS_QA_HISTORICAL === '1' && process.env.ATLAS_QA_HISTORICAL_FIXTURE === '1'
  ? 'sk-synthetic-historical-qa-only' : process.env.ATLAS_QA_DEEPSEEK_KEY
assert(key, '需要已授权的 DeepSeek API 密钥')
const root = await mkdtemp(join(await realpath(tmpdir()), 'atlas-timing-blind-'))
const library = join(root, 'library')
const profile = join(root, 'profile')
const output=resolve(process.env.ATLAS_QA_OUTPUT || 'test-results/assistant-cohort-timing',basename(root))
await Promise.all([library,profile,output].map(dir=>mkdir(dir,{recursive:true})))
const navigation=Number(process.env.ATLAS_QA_NAVIGATION || 4)
assert([1,2,3,4,5].includes(navigation))
const long = process.env.ATLAS_QA_SINGLE_LONG === '1'
const rule=long ? '右侧新位置做多，观察区间内须先有 1M 收盘突破 Supply 上沿，之后才能挂多。' : '右侧新位置做空，观察区间内须先有 1M 收盘跌破 Demand 下沿，之后才能挂空。'
const rules=[1,2,3,4,5].map(n=>'### 导航 '+n+'\n'+(n===navigation?rule:'合成测试条文。')).join('\n')
const note='导航'+navigation+'右侧新位置，我判断'+(long?'挂多前已经有 1M 收盘突破 Supply 上沿':'挂空前已经有 1M 收盘跌破 Demand 下沿')+'，入场时序正确。'
const settingsFile=join(profile,'review-assistant.json')
await writeFile(settingsFile,JSON.stringify({model,localKey:key}),{mode:0o600})
const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '' }
delete env.ELECTRON_RUN_AS_NODE
delete env.ATLAS_QA_DEEPSEEK_KEY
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
  // Workspace restoration can finish after the editor is already visible.
  await page.evaluate(ref => { location.hash = '/trade/' + ref }, ref)
  await area().getByText(new RegExp('^'+ref+' · ')).first().waitFor()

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
  if (process.env.ATLAS_QA_MARKET === '1') await verifyMarketReview({session:()=>({app,page}),launch,go,ask,area,inspect,capture,library,output})
  else if (process.env.ATLAS_QA_ORDERS === '1') await verifyOrderReview({session:()=>({app,page}),go,ask,area,inspect,capture,library,output})
  else if (process.env.ATLAS_QA_HISTORICAL === '1') await verifyHistoricalReview({ session: () => ({app,page}), launch, go, ask, area, inspect, capture, library, output })
  else await verifyStandardReview()
} catch (error) { process.exitCode=1; throw error } finally {
  await finish()
}

async function verifyStandardReview() {
  const snapshot = createDesktopVisualSnapshot()
  const strategy = { ...snapshot.strategies[0], name: '导航'+navigation, id: 'qa-nav'+navigation }
  snapshot.strategies.push(strategy)
  const template = snapshot.trades.find(row => row.tradeKind === 'live' && row.status === 'open')
  const refs=['TRD-9620','TRD-9631','TRD-9655','TRD-9647']
  const probe = process.env.ATLAS_QA_JUDGMENT_PROBE === '1'
  const cases = probe ? ['noBreak', 'future', 'early', 'masked'] : ['late','masked','early','late']
  if (!probe && process.env.ATLAS_QA_ALTERNATE_ORDER === '1') cases.reverse()
  console.log('验收目录', output)
  const assets=[]
  for(const [i,kind] of cases.entries()) {
    for(const later of [false,true]) {
      const png=await page.evaluate(({kind,later,long})=>{
        const c=document.createElement('canvas'); c.width=960;c.height=600
        const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,c.width,c.height)
        g.fillStyle='#17202a';g.font='bold 32px sans-serif';g.fillText('BTCUSDT     1M     2026-10-08     UTC',32,50)
        g.font='26px monospace'
        const captures=later?'09:44:30':'09:43:30'
        for(const [n,line] of ['Snapshot: '+captures,'Order submitted: 09:43:30','Setup start: 09:41:00',long?'Supply ceiling: 100':'Demand floor: 100'].entries()) g.fillText(line,32,100+42*n)
        const bars=kind==='early'?[103,99,101,101]:kind==='noBreak'?[103,101,101,101]:[103,101,101,99]
        const shown=bars.slice(0,later?4:3).map(price=>long?200-price:price), y=v=>395-(v-98)*24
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
        return c.toDataURL('image/png').split(',')[1]
      },{kind,later,long})
      assets.push({id:'plate-'+i+'-'+Number(later),data:png,mime:'image/png'})
    }
  }
  snapshot.weeklyReviews=[];snapshot.starredIds=[]
  snapshot.trades=refs.map((ref,i)=>({...template,ref,id:'test-'+i,strategyId:strategy.id,symbol:'BTCUSDT',side:long?'long':'short',status:'open',
    openedAt:cases[i] === 'future' ? '2026-10-07T09:45:00Z' : '2026-10-08T09:45:00Z',pnl:null,rMultiple:null,settlement:undefined,closedAt:null,closedTradingDayKey:undefined,mistakeTags:[],decisionImageId:undefined,
    note:'<p>'+note+'</p>'+assets.slice(2*i,2*i+2).map(x=>'<img src="journal-asset://'+x.id+'">').join('')}))
  await page.evaluate(async ({ library, snapshot, assets, rules }) => {
    const bridge = window.journalBridge
    if (!(await bridge.createNewLibrary(library)).ok || await bridge.getLibraryPath() !== library) throw Error('隔离失败')
    await bridge.storageOpen(); await bridge.loadSnapshot()
    if (!await bridge.commitImport(snapshot, assets, {pruneUnreferenced:true})) throw Error('样例导入失败')
    if (!(await bridge.reviewAssistant.saveSystemRules({fileName:'隔离时序合成手册.md', markdown:rules})).ok) throw Error('规则保存失败')

  }, {library,snapshot,assets,rules})
  await page.reload()
  await go(refs[0])
  const question=process.env.ATLAS_QA_QUESTION || (long ? '我是不是挂早了？' : '最近4笔我是不是总挂早了？')
  const start=Date.now()
  await ask(question)
  if (long) {
    const card = area().getByRole('region', {name:'复盘内容核对'}).first()
    await card.waitFor({timeout:90000})
    const consent = area().getByRole('button', {name:'直接追问：允许发送这笔的截图并核对',exact:true})
    const native = await card.getByText('核对挂单前的触发',{exact:true}).isVisible()
    if (native) {
      await consent.click()
      const verdict = area().getByRole('region', {name:'复盘内容核对'}).last()
      await verdict.getByText('时序冲突',{exact:true}).waitFor({timeout:60000})
      assert((await verdict.innerText()).includes('突破 Supply 上沿'))
    }
    console.log('SINGLE', JSON.stringify({navigation, side:'long', native, ms:Date.now()-start}))
    if (process.env.ATLAS_QA_REQUIRE_DIRECT === '1') assert(native)
  } else if(process.env.ATLAS_QA_BASELINE==='1'){
    await area().locator('.assistant-answer-content').first().waitFor({timeout:130000})
    const text=await area().innerText()
    await writeFile(join(output,'baseline.json'),JSON.stringify({text,model,ms:Date.now()-start},null,2))
    console.log('BASELINE',output,text.slice(-1400))
  } else if (process.env.ATLAS_QA_EVIDENCE_DRILL === '1') {
    await area().getByText('允许核对这组原图', {exact:true}).last().click()
    await area().getByRole('button', {name:'直接追问：查看证据不足的记录'}).click({timeout:240000})
    const result = area().getByRole('heading', {name:'上次时序调查'}).last().locator('xpath=ancestor::section[1]')
    await result.waitFor()
    const text = await result.innerText()
    assert(text.includes('证据不足共 1 笔。'))
    assert(text.includes(refs[cases.indexOf('masked')]))
    assert(!text.includes(refs[cases.indexOf('late')]))
    await capture('证据不足记录')
    console.log('PASS', output)
  } else {
    await area().getByText('允许核对这组原图',{exact:true}).last().click()
    const card=area().getByRole('heading',{name:'挂单时序调查'}).last().locator('xpath=ancestor::section[1]')
    await Promise.race([card.waitFor({timeout:240000}),area().getByRole('button',{name:'重试',exact:true}).waitFor({timeout:240000}).then(async()=>{throw Error(await area().innerText())})])
    const judged = Date.now()
    const text=await card.innerText()
    console.log('核对结果',text)
    if (probe) {
      const expected = ['时序冲突', '证据不足', '有依据', '证据不足']
      const normalized = text.replace(/\s+/g, ' ')
      const observed = refs.map(ref => ['时序冲突', '有依据', '证据不足'].find(label => normalized.includes(ref + ' · ' + label)))
      const evaluation = {cases, refs, expected, observed, ms:judged-start, correct:observed.filter((value,i)=>value===expected[i]).length}
      console.log('JUDGMENT', JSON.stringify(evaluation))
      await writeFile(join(output, 'judgment.json'), JSON.stringify(evaluation, null, 2))
      if (process.env.ATLAS_QA_REQUIRE_DIRECT === '1') assert.deepEqual(observed, expected)
    } else {
      assert(text.includes('挂早 2 笔') && text.includes('触发在先 1 笔') && text.includes('证据不足 1 笔'))
      for(const [i,kind] of cases.entries()) assert(text.replace(/\s+/g,' ').includes(refs[i]+' · '+({early:'有依据',late:'时序冲突',masked:'证据不足'}[kind])))
      await card.getByRole('button',{name:'打开'+refs[0]+' 原图 1',exact:true}).click()
      await page.getByRole('dialog').waitFor()
      await page.keyboard.press('Escape')
      await card.getByRole('button',{name:/对应原文/}).first().click()
      assert(await card.getByText(rule,{exact:true}).isVisible())
      if (process.env.ATLAS_QA_TIMING_WORKFLOW === '1') {
        const workflow = await verifyTimingWorkflow({area, page, ask, go, read:async () => (await inspect()).snapshot,
          refs, cases, started:start, judged, checkedSources:Date.now()})
        await writeFile(join(output, 'workflow.json'), JSON.stringify(workflow, null, 2))
        await capture('完整调查与撤销')
        console.log('WORKFLOW', JSON.stringify(workflow))
        if (process.env.ATLAS_QA_REQUIRE_DIRECT === '1') {
          assert(workflow.direct)
          await ask('哪一笔证据最薄？')
          const weak = area().locator('.assistant-turn').last()
          await weak.getByText('证据不足共 1 笔。', {exact:true}).waitFor()
          assert((await weak.innerText()).includes(refs[cases.indexOf('masked')]))
          await ask('查看时序冲突的记录')
          await area().locator('.assistant-turn').last().getByText('时序冲突共 2 笔。', {exact:true}).waitFor()
        }
      } else {
        await capture('跨笔时序与原文')
        await ask('把刚才那两笔标出来')
        const preview=area().getByRole('button',{name:/执行已选/}).last()
        await preview.waitFor()
        await preview.click()
        await page.waitForFunction(async ids=>{
          const trades=(await window.journalBridge.loadSnapshot()).trades
          return trades.every(t=>t.tags.includes('挂单提前')===ids.includes(t.id))
        },cases.flatMap((kind,i)=>kind==='late'?['test-'+i]:[]))
        await ask('把刚才那两笔标出来')
        await area().getByText('这些记录已经有「挂单提前」标签。',{exact:true}).waitFor()
        const stored=(await inspect()).snapshot.trades
        for (const t of stored) {
          const i=snapshot.trades.findIndex(x=>x.id===t.id)
          assert.deepEqual(t.tags,snapshot.trades[i].tags.concat(cases[i]==='late'?['挂单提前']:[]))
          assert.equal(t.note,snapshot.trades[i].note)
        }
        await capture('调查与批量标记')
        const taskMs=Date.now()-start
        if (process.env.ATLAS_QA_NOTES==='1') {
          await ask('最近四笔我的复盘有什么规律？')
          await area().getByRole('button',{name:/直接追问：允许把样本原文发给模型/}).last().click()
          await area().getByRole('heading',{name:'复盘中反复出现的判断依据',exact:true}).last().waitFor({timeout:90000})
          await capture('已核实的复盘原句')
          await ask('我问的是执行')
          await area().getByRole('button',{name:/直接追问：按刚才的样本核对挂单时机/}).last().click()
          await area().getByText('核对这组挂单的时序',{exact:true}).nth(1).waitFor()
        }
        await card.getByRole('heading',{name:'挂单时序调查'}).scrollIntoViewIfNeeded()
        await writeFile(join(output,'report.json'),JSON.stringify({cases,refs,text,model,question,navigation,tagged:cases.flatMap((k,i)=>k==='late'?[refs[i]]:[]),duplicateTags:0,ms:taskMs},null,2))
        console.log('PASS',output)
      }
    }
  }
}

async function finish() {
  try {
    if(process.env.KEEP_OPEN==='1' && process.exitCode!==1) {
      await rm(settingsFile,{force:true})
      await app.evaluate(({app})=>app.focus({steal:true}))
      await new Promise(r=>app.on('close',r))
    } else await app?.close()
  } finally { await rm(settingsFile,{force:true}) }
}
