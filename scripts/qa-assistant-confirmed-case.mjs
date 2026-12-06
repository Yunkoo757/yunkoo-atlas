import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import executablePath from 'electron'
import { createDesktopVisualSnapshot } from './fixtures/desktop-visual-seed.mjs'

const config = JSON.parse(await readFile(process.env.ATLAS_QA_MODEL_SETTINGS_FILE, 'utf8'))
assert.equal(new URL(config.baseUrl || 'https://api.deepseek.com').origin, 'https://api.deepseek.com')
assert(config.localKey)
const root = await mkdtemp(join(await realpath(tmpdir()), 'atlas-confirmed-case-'))
const library = join(root, 'library')
const profile = join(root, 'profile')
const output = resolve('test-results/assistant-confirmed-case')
await Promise.all([library, profile, output].map(dir => mkdir(dir, { recursive: true })))
const rules = Array.from({ length: 5 }, (_, i) => '### 导航 ' + (i + 1) + '\n' +
  (i === 3 ? '右侧新位置需要本级新确认。旧 BOS 不能确认右侧新位置。' : '合成规则样例。')).join('\n')
const correction = '这是导航4的右侧新位置，旧 BOS 不能确认右侧新位置。'
const original = '4H 顺势推动。观察右侧新位置。15M 只有旧 BOS，未出现新的确认。'
const current = '4H 顺势推动。观察右侧新位置。15M 已出现新的同向确认。'
const calls = []
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/chat/completions')
    assert.equal(req.headers.authorization, 'Bearer isolated-case-key')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    assert(!body.tools?.length)
    const content = body.messages.at(-1).content
    if (Array.isArray(content)) {
      assert.equal(content.length,1)
      const assessment = JSON.parse(content[0].text)
      assert.equal(assessment.note,current)
      assert.deepEqual(assessment.imageIds,[])
    } else {
      const data=JSON.parse(content)
      assert.deepEqual(Object.values(data.original),[correction,...original.split('。')].map(s=>s.replace(/。$/, '')).filter(Boolean))
      assert.deepEqual(Object.values(data.current),current.split('。').filter(Boolean))
      assert(rules.includes(data.rule))
    }
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.localKey },
      redirect: 'error', signal: AbortSignal.timeout(90000), body: JSON.stringify({ ...body, thinking: { type: 'disabled' } }),
    })
    const payload = await response.text()
    console.log('model comparison',response.status, JSON.parse(payload).choices?.[0]?.finish_reason)
    calls.push({ model: body.model, httpStatus: response.status, withoutTools: !body.tools?.length })
    res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') || 'application/json' })
    res.end(payload)
  } catch (error) { console.error(error.message.replaceAll(config.localKey, '[redacted]')); res.writeHead(500); res.end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const baseUrl = 'http://127.0.0.1:' + server.address().port
const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '' }
delete env.ELECTRON_RUN_AS_NODE
let app, page
async function launch() {
  app = await electron.launch({ executablePath, args: ['.', '--user-data-dir=' + profile], env })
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
  const refs = ['TRD-9401','TRD-9402','TRD-9403']
  const notes = [original,current,'无关样例']
  snapshot.trades = refs.map((ref,i) => ({ ...template, id: 'case-fixture-' + i, ref,
    strategyId: i === 2 ? snapshot.strategies[0].id : strategy.id, note: '<p>' + notes[i] + '</p><img src="journal-asset://original-' + i + '">' }))
  snapshot.weeklyReviews = []
  snapshot.starredIds = []
  snapshot.display.workspaceMemory = {
    trade: { pathname: '/list', search: '' },
    case: { pathname: '/review-cases', search: '' }
  }
  const assets = []
  for (const [i, ref] of refs.entries()) {
    const data = await page.evaluate(label => {
      const c = document.createElement('canvas'); c.width=680; c.height=180
      const ctx = c.getContext('2d'); ctx.fillStyle='#20232a'; ctx.fillRect(0,0,680,180)
      ctx.fillStyle='#eeeeee'; ctx.font='18px sans-serif'; ctx.fillText(label, 20, 80)
      return c.toDataURL('image/png').split(',')[1]
    }, ref + ' · ' + notes[i])
    assets.push({ id:'original-' + i, mime:'image/png', data })
  }
  await page.evaluate(async ({ library, snapshot, assets, rules, model, baseUrl }) => {
    const bridge = window.journalBridge
    if (!(await bridge.createNewLibrary(library)).ok || await bridge.getLibraryPath() !== library) throw Error('隔离失败')
    await bridge.storageOpen(); await bridge.loadSnapshot()
    if (!await bridge.commitImport(snapshot, assets, {pruneUnreferenced:true})) throw Error('样例导入失败')
    if (!(await bridge.reviewAssistant.saveSystemRules({fileName:'导航4合成手册.md', markdown:rules})).ok) throw Error('规则保存失败')
    if (!(await bridge.reviewAssistant.configure({model,baseUrl,visionEnabled:false,credential:{kind:'replace',apiKey:'isolated-case-key'}})).ok) throw Error('模型设置失败')
  }, {library,snapshot,assets,rules,model:config.model,baseUrl})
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
  await go(refs[2]); await ask('按导航 3 核对这笔')
  await area().getByText('证据不足',{exact:true}).last().waitFor()
  assert.equal(await area().getByRole('region',{name:'已确认案例对照'}).count(),0)
  await go(refs[1]); await ask('帮我复盘这笔')
  const compare = area().getByRole('region',{name:'已确认案例对照'}).last()
  await compare.or(area().getByText(/案例对照未完成|不足以核实可引用/)).first().waitFor({timeout:100000})
  assert(await compare.isVisible(), await area().innerText())
  await compare.getByText('相同条件',{exact:true}).first().waitFor()
  await compare.getByText('不同条件',{exact:true}).first().waitFor()
  await compare.locator('summary').filter({hasText:'案例原规则'}).click()
  assert((await compare.innerText()).includes('旧 BOS 不能确认右侧新位置'))
  for (const toggle of await compare.getByText('查看两笔原句',{exact:true}).all()) await toggle.click()
  const comparison = await compare.innerText()
  await capture('02-跨记录真实模型对照')
  await compare.getByRole('button',{name:'案例原图 1'}).click()
  const img = page.locator('.img-lightbox-img')
  await img.waitFor()
  const shown = await img.evaluate(async el => {
    await el.decode(); const c = document.createElement('canvas'); c.width=el.naturalWidth; c.height=el.naturalHeight
    c.getContext('2d').drawImage(el,0,0); return c.toDataURL('image/png').split(',')[1]
  })
  const hash = bytes => createHash('sha256').update(Buffer.from(bytes,'base64')).digest('hex')
  assert.equal(hash(shown),hash(assets[0].data))
  await page.keyboard.press('Escape')
  await compare.getByRole('link',{name:'打开原案例 '+refs[0]}).click()
  await page.waitForFunction(ref => location.hash.endsWith('/trade/'+ref),refs[0])
  if (await area().isVisible()) await area().getByRole('button',{name:'关闭复盘助手'}).click()
  await page.evaluate(() => {location.hash='/settings/review-assistant?section=feedback-memory'})
  await page.getByRole('button',{name:'撤销记忆'}).click()
  await page.getByText('反馈记忆已撤销。').waitFor()
  const callsBeforeRevoked = calls.length
  await go(refs[1]); await ask('按导航 4 核对这笔')
  const latest = area().getByRole('region',{name:'交易系统核对',exact:true}).last()
  await latest.getByText('证据不足',{exact:true}).waitFor()
  assert.equal(await latest.getByRole('region',{name:'已确认案例对照'}).count(),0)
  assert.equal(calls.length, callsBeforeRevoked)
  if (await area().isVisible()) await area().getByRole('button',{name:'关闭复盘助手'}).click()
  await page.evaluate(() => {location.hash='/settings/review-assistant?section=feedback-memory'})
  await page.getByText('已撤销的记忆',{exact:true}).click()
  await page.getByRole('button',{name:'恢复记忆'}).click()
  await page.getByText('反馈记忆已恢复。').waitFor()
  assert.deepEqual((await inspect()).snapshot,reopened.snapshot)
  assert(calls.length && calls.every(row=>row.httpStatus===200))
  await go(refs[1]); await compare.scrollIntoViewIfNeeded()
  await writeFile(join(output,'report.json'),JSON.stringify({ platform:process.platform, library, profile, calls, comparison,
    restart:true, explicitConfirmation:true, originalImageHash:hash(shown),ruleLine:saved[0].example.ruleId,sourceOpened:true,unrelatedExcluded:true,revocationChecked:true,snapshotUnchanged:true },null,2))
  console.log('PASS confirmed-case real model')
  if (process.env.ATLAS_KEEP_CASE_PREVIEW === '1') {
    await app.evaluate(({ app }) => app.focus({steal:true}))
    await new Promise(resolve => app.on('close',resolve))
  } else await app.close()
} catch (error) {
  console.error(await page?.locator('body').innerText({timeout:1000}).then(s=>s.slice(-1900)).catch(()=>'')); await capture('error').catch(()=>{})
  await app?.close().catch(()=>{}); throw error
} finally {server.close()}
