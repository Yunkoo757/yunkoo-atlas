import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import developmentElectron from 'electron'
import { createDesktopVisualSnapshot } from './fixtures/desktop-visual-seed.mjs'

const settingsFile = process.env.ATLAS_QA_MODEL_SETTINGS_FILE
const config = settingsFile ? JSON.parse(await readFile(settingsFile,'utf8')) : undefined
const upstream = config ? new URL('https://api.deepseek.com/') : new URL(process.env.ATLAS_QA_VISION_URL || 'http://127.0.0.1:19872/v1/')
if (config) {
  assert.equal(new URL(config.baseUrl || upstream).origin, upstream.origin)
  assert(config.localKey)
} else assert.equal(upstream.hostname, '127.0.0.1')
const headers = config ? {Authorization:'Bearer '+config.localKey} : {}
const model = config ? 'deepseek-flash' : process.env.ATLAS_QA_VISION_MODEL || 'nav4-vision'
const advertised = await (await fetch(new URL('models', upstream),{headers,redirect:'error'})).json()
const modelInfo = advertised.data.find(entry => entry.id === model)
assert(modelInfo && (config || modelInfo.architecture?.input_modalities?.includes('image')), '模型未提供图片输入')
const root = await mkdtemp(join(await realpath(tmpdir()), 'atlas-confirmed-case-'))
const library = join(root, 'library')
const profile = join(root, 'profile')
const shapesOnly = process.env.ATLAS_QA_CHART_SHAPES === '1'
const output = resolve(shapesOnly ? 'test-results/assistant-case-vision-shapes' : 'test-results/assistant-case-vision')
await Promise.all([library, profile, output].map(dir => mkdir(dir, { recursive: true })))
const rule = '右侧新位置的确认须核对 15M 最后一根收盘是否超过参考线。'
const rules = [1,2,3,4,5].map(n => '### 导航 ' + n + '\n' + (n === 4 ? rule : '合成样例')).join('\n')
const correction = '这是导航4的右侧新位置，请看15M收盘确认。'
const calls = []
const server = createServer(async (req,res) => {
  try {
    assert.equal(req.url, '/chat/completions')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    assert(!body.tools?.length)
    const parts = body.messages.at(-1).content
    assert([1,2].includes(body.messages.length))
    const assessment = body.messages[0].role==='system' && body.messages[0].content.includes('点评用户已经写好的')
    const prompt = assessment ? parts[0].text : parts.at(-1).text
    if (assessment) assert(JSON.parse(prompt).rules.some(r=>r.text===rule))
    else if (body.messages.length === 2) assert(prompt.includes(rule) && prompt.includes('O1、C1'))
    else assert(prompt.includes('chart independently'))
    assert(!/1\.09|1\.10|941[123]/.test(prompt))
    const images = parts.filter(p => p.type === 'image_url')
    assert.equal(images.length, assessment ? 1 : body.messages.length)
    const response = await fetch(new URL('chat/completions', upstream), {
      method:'POST', redirect:'error', headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify(config ? {...body,thinking:{type:'disabled'}} : body), signal:AbortSignal.timeout(85000),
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
  const snapshot = createDesktopVisualSnapshot()
  const strategy = { ...snapshot.strategies[0], name: '导航4', id: 'qa-nav4' }
  snapshot.strategies.push(strategy)
  const template = snapshot.trades.find(row => row.tradeKind === 'live')
  const refs = ['TRD-9411','TRD-9412','TRD-9413']
  const notes = '观察右侧新位置。'
  snapshot.trades = refs.map((ref,i) => ({...template,id:'vision-case-' + i, ref, strategyId:strategy.id, symbol:'EURUSD',
    decisionImageId:undefined, note:'<p>' + notes + '</p><img src="journal-asset://chart-' + i + '">' }))
  snapshot.weeklyReviews = []
  snapshot.starredIds = []
  const assets = []
  const jpeg = []
  for (const i of refs.keys()) {
    const [png, compressed] = await page.evaluate(({i,shapesOnly}) => {
      const canvas = document.createElement('canvas')
      canvas.width=800; canvas.height=448
      const ctx=canvas.getContext('2d')
      ctx.fillStyle='#fff'; ctx.fillRect(0,0,800,448)
      ctx.fillStyle='#181d24'; ctx.font='bold 30px sans-serif'
      ctx.fillText('EURUSD    15M',32,48)
      const prices=[90,93,91,95,94,96,95,97,96,i===0?94:106]
      const y = price => 352-(price-88)*12
      ctx.font='24px sans-serif'; ctx.fillText('Reference  1.1000',32,92)
      if (!shapesOnly) ctx.fillText('Last close  '+(i===0?'1.0994':'1.1006'),460,92)
      ctx.strokeStyle='#3466ae'; ctx.lineWidth=3; ctx.setLineDash([9,6])
      ctx.beginPath(); ctx.moveTo(32,y(100)); ctx.lineTo(752,y(100)); ctx.stroke(); ctx.setLineDash([])
      prices.forEach((close,j) => {
        const open=j ? prices[j-1] : 89
        const x=65+j*68
        ctx.fillStyle=ctx.strokeStyle=close>=open?'#11775c':'#b64149'
        ctx.beginPath();ctx.moveTo(x,y(Math.max(open,close)+1));ctx.lineTo(x,y(Math.min(open,close)-1));ctx.stroke()
        ctx.fillRect(x-12,Math.min(y(open),y(close)),24,Math.abs(y(open)-y(close)))
      })
      if (i===2) { ctx.fillStyle='#ddd';ctx.fillRect(0,58,800,390) }
      return [canvas.toDataURL('image/png'),canvas.toDataURL('image/jpeg',0.82)].map(url=>url.split(',')[1])
    },{i,shapesOnly})
    assets.push({id:'chart-'+i,mime:'image/png',data:png}); jpeg.push(hash(compressed))
    await writeFile(join(output,refs[i]+'.png'),Buffer.from(png,'base64'))
  }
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
  async function run(index) {
    await go(refs[index])
    const prior = calls.length
    await ask('帮我复盘这笔')
    await area().getByRole('button',{name:'直接追问：允许对照两笔原图',exact:true}).last().waitFor()
    assert.equal(calls.length,prior)
    await area().getByRole('button',{name:'直接追问：允许对照两笔原图',exact:true}).last().click()
    const comparison = area().getByRole('region',{name:'已确认案例对照'}).last()
    await comparison.waitFor({timeout:100000})
    const sent = calls.slice(prior)
    assert.deepEqual(sent.map(c=>c.images), index === 1 ? [[jpeg[index]],[jpeg[0]],[jpeg[index]],[jpeg[0],jpeg[index]]] : [[jpeg[index]],[jpeg[0]],[jpeg[index]]])
    assert(sent.every(c=>c.status===200))
    return comparison
  }
  const clear = await run(1)
  for (const toggle of await clear.getByText('查看两图依据',{exact:true}).all()) await toggle.click()
  const difference = clear.locator('div').filter({has:page.getByText('不同条件',{exact:true})}).last()
  const text = await difference.innerText()
  if (shapesOnly) {
    assert.match(text,/原案例[^\n]*(?:下方|低于|之下|下侧|以下)/)
    assert.match(text,/本笔[^\n]*(?:上方|高于|之上|上侧|以上)/)
    assert(!text.includes('1.0994') && !text.includes('1.1006'),'不可推算未标注的绝对收盘价格')
  } else {
    assert.match(text,/原案例[^\n]*1\.0994/)
    assert.match(text,/本笔[^\n]*1\.1006/)
  }
  assert.match(text,/低于|下方|以下|未超|低过/)
  assert.match(text,/高于|上方|以上|超过|突破/)
  assert.match(await clear.innerText(),/相同条件/)
  for (const [label,index] of [['打开案例原图',0],['打开本笔原图',1]]) {
    await difference.getByRole('button',{name:label}).click()
    const img=page.locator('.img-lightbox-img'); await img.waitFor()
    const shown=await img.evaluate(async el => {
      await el.decode();const c=document.createElement('canvas');c.width=el.naturalWidth;c.height=el.naturalHeight
      c.getContext('2d').drawImage(el,0,0);return c.toDataURL('image/png').split(',')[1]
    })
    assert.equal(hash(shown),hash(assets[index].data));await page.keyboard.press('Escape')
  }
  await clear.getByText(/案例原规则/).click()
  assert(await clear.getByText(rule,{exact:true}).isVisible())
  const clearText=await clear.innerText()
  await capture('02-清晰双图')
  await clear.getByRole('link',{name:'打开原案例 '+refs[0]}).click()
  await page.waitForFunction(ref=>location.hash.endsWith('/trade/'+ref),refs[0])
  const masked=await run(2)
  assert.equal(await masked.getByText('不同条件',{exact:true}).count(),0)
  assert.equal(await masked.getByText('相同条件',{exact:true}).count(),0)
  await area().getByText('案例对照 · 证据不足',{exact:true}).last().waitFor()
  await capture('03-遮挡图证据不足')
  assert.deepEqual((await inspect()).snapshot.trades,before.snapshot.trades)
  await go(refs[1]);await clear.scrollIntoViewIfNeeded()
  await writeFile(join(output,'report.json'),JSON.stringify({model,modelInfo,shapesOnly,upstream:upstream.href,library,profile,calls,
    clearText, maskedInsufficient:true, originalLinksVerified:true,rule,tradeSnapshotsUnchanged:true},null,2))
  console.log('PASS real paired images')
  if (process.env.ATLAS_KEEP_CASE_PREVIEW==='1') {await app.evaluate(({app})=>app.focus({steal:true}));await new Promise(r=>app.on('close',r))}
  else await app.close()
} catch(error) {
  console.error(await area().innerText({timeout:2000}).catch(()=>''));await capture('error').catch(()=>{})
  await app?.close();throw error
} finally {server.close()}
