import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const load = name => import(pathToFileURL(path.join(root, name)))
const { _electron: electron } = await load('node_modules/playwright/index.mjs')
const executablePath = process.env.ATLAS_FEEDBACK_QA_EXECUTABLE
if (process.platform !== 'win32' || !executablePath) throw Error('此脚本需要已经安装的 Windows 验收客户端')
const expectedVersion = '1.5.11-local.3'
const { createDesktopVisualSnapshot } = await load('scripts/fixtures/desktop-visual-seed.mjs')
const { repository } = await (await load('scripts/bundle-build-identity.mjs')).readRepositoryBuildExpectation()
const temp = await mkdtemp(path.join(await realpath(os.tmpdir()), 'atlas-feedback-review-'))
const profile = path.join(temp, 'profile')
const library = path.join(temp, 'library')
const otherLibrary = path.join(temp, 'separate-library')
const output = 'test-results/feedback-memory-windows'
await Promise.all([mkdir(profile), mkdir(library), mkdir(otherLibrary), mkdir(output, { recursive: true })])
const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '', TZ: 'Asia/Shanghai' }
delete env.ELECTRON_RUN_AS_NODE

const original = 'EURUSD 复盘先报实际止损，再报计划止损。'
const edited = 'EURUSD 复盘先报计划止损，再报实际止损。'
const readPrompt = '按 TradingView 核对这笔的计划止损和实际止损。'
const modelPrompt = '请解释 TRD-9912 的盘面与执行误差，给我一句结论。'
const recoveryPrompt = '请解释 TRD-9912 的盘面和执行先后，给我一个简明判断。'
const calls = [], serverErrors = [], pageErrors = []
const frame = choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n'
const metadata = frame({ delta: { reasoning_content: 'ISOLATED_GATEWAY_METADATA'.repeat(420) } }).repeat(110)
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/chat/completions')
    assert.equal(request.headers.authorization, 'Bearer atlas-fixture-token')
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const question = body.messages.findLast(message => message.role === 'user')?.content
    const system = body.messages[0].content
    const tools = body.tools?.map(tool => tool.function.name) ?? []
    if (question === modelPrompt) {
      assert.match(system, /M1/)
      assert(system.includes(original))
      assert(!tools.some(name => /^(plan_|control_workspace$)/.test(name)))
      calls.push({ kind: 'matched-feedback', stream: body.stream, tools: tools.length })
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(frame({ delta: { content: JSON.stringify({ blocks: [{ text: '模拟模型已按本次反馈组织答案。', evidence: [] }], appliedFeedback: ['M1', 'M99'] }) }, finish_reason: 'stop' }) + 'data: [DONE]\n\n')
      return
    }
    assert.equal(question, recoveryPrompt)
    assert(!system.includes(original))
    assert(!system.includes(edited))
    assert(!body.messages.some(message => typeof message.content === 'string' && (message.content.includes(original) || message.content.includes(edited))))
    const attempt = calls.filter(call => call.kind === 'response-budget').length
    calls.push({ kind: 'response-budget', stream: body.stream, maxTokens: body.max_tokens })
    if (attempt === 0) {
      assert.equal(body.stream, true)
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(metadata + frame({ delta: { content: '占'.repeat(25_000) } }))
      return
    }
    assert.equal(attempt, 1)
    assert.equal(body.stream, false)
    assert.equal(body.max_tokens, 1200)
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ message: { content: '回复过长后已自动恢复，当前结论可读。' }, finish_reason: 'stop' }] }))
  } catch (error) {
    serverErrors.push(error.message)
    response.writeHead(500)
    response.end()
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const baseUrl = 'http://127.0.0.1:' + server.address().port

const refs = { first: 'TRD-9911', second: 'TRD-9912', third: 'TRD-9913' }
const row = (ref, symbol, entry, stop, exit, pips, template) => {
  const openedAt = '2026-12-02T07:00:00.000Z', closedAt = '2026-12-02T07:15:00.000Z'
  return {
    ...template, id: 'mem-' + ref, ref, symbol, entry, stopLoss: stop, initialStopLoss: stop, exit, stopLossPips: pips,
    status: 'loss', side: 'short', size: 2.5, pnl: -67.5, rMultiple: -1.35, openedAt, closedAt, closedTradingDayKey: '2026-12-02',
    note: '<p>隔离测试交易。入场及止损成交均由测试样例提供。</p>',
    settlement: { source: 'oanda', symbol: symbol.slice(0, 3) + '_' + symbol.slice(3), currency: 'USD',
      net: -67.5, gross: -55, commission: 12.5, executions: [
        { id: ref + '-open', kind: 'open', at: openedAt, quantity: 2.5, price: entry, commission: 6.25, attachedStopPrice: stop },
        { id: ref + '-stop', kind: 'close', at: closedAt, quantity: 2.5, price: exit, commission: 6.25, reason: 'Stop Loss' },
      ],
    },
  }
}
let app, page, assistant
async function launch() {
  app = await electron.launch({ executablePath, args: ['--user-data-dir=' + profile], env })
  page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => pageErrors.push(error.message))
  const runtime = await app.evaluate(({ app }) => ({
    profile: app.getPath('userData'), source: app.getAppPath(), build: globalThis.__ATLAS_BUILD_IDENTITY__,
    executable: process.execPath, packaged: app.isPackaged, platform: process.platform, arch: process.arch, version: app.getVersion(),
  }))
  assert.equal(path.relative(profile, runtime.profile), '')
  assert.equal(path.relative(executablePath, runtime.executable), '')
  assert.equal(path.relative(path.join(path.dirname(executablePath), 'resources', 'app.asar'), runtime.source), '')
  assert.deepEqual(runtime.build, { commit: repository.head, dirty: false })
  assert.equal(runtime.packaged, true)
  assert.equal(runtime.platform, 'win32')
  assert.equal(runtime.arch, 'x64')
  assert.equal(runtime.version, expectedVersion)
  await page.waitForFunction(value => window.__ATLAS_BUILD_IDENTITY__?.commit === value && window.journalBridge?.isElectron, repository.head)
  assistant = page.getByRole('region', { name: '复盘助手', exact: true })
  return app.process().pid
}
const go = async (ref, plannedLabel) => {
  await page.evaluate(ref => { location.hash = '/trade/' + ref }, ref)
  await page.locator('.trade-detail-layout').waitFor()
  const metric = page.getByRole('button', { name: plannedLabel, exact: true })
  const properties = page.locator('.trade-detail-properties-toggle')
  if (!await metric.isVisible() && await properties.isVisible() && await properties.getAttribute('aria-expanded') === 'false') {
    await properties.click()
  }
  await metric.waitFor()
}
const open = async () => {
  if (!await assistant.isVisible()) await page.getByRole('button', { name: '复盘助手', exact: true }).click()
  await assistant.waitFor()
}
const closeAssistant = async () => {
  if (await assistant.isVisible()) await assistant.getByRole('button', { name: '关闭复盘助手', exact: true }).click()
}
const send = async question => {
  await assistant.getByRole('textbox', { name: '输入复盘问题', exact: true }).fill(question)
  await assistant.getByRole('button', { name: '发送问题', exact: true }).click()
}
const memory = () => page.evaluate(async () => {
  const response = await window.journalBridge.reviewAssistant.listFeedbackMemories()
  if (!response.ok) throw Error(response.error)
  return response.value
})
const state = () => page.evaluate(async expected => {
  const bridge = window.journalBridge
  if (await bridge.getLibraryPath() !== expected) throw Error('隔离库路径不符')
  return { revision: await bridge.getSnapshotRevision(), snapshot: await bridge.loadSnapshot() }
}, library)
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const answered = () => assistant.locator('.assistant-answer-content').last()
const citations = () => assistant.locator('details').filter({ has: page.getByText('本次使用的反馈记忆') }).last()
const setSize = (width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height])
const screenshots = []
async function take(name, target) {
  await target.scrollIntoViewIfNeeded()
  const geometry = await target.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return { viewport: [innerWidth, innerHeight], docWidth: document.documentElement.scrollWidth,
      box: [bounds.x, bounds.y, bounds.width, bounds.height] }
  })
  assert(geometry.docWidth <= geometry.viewport[0] + 1)
  assert(geometry.box[0] >= -1 && geometry.box[0] + geometry.box[2] <= geometry.viewport[0] + 1)
  await page.screenshot({ path: output + '/' + name + '.png', timeout: 7000 })
  screenshots.push({ name, ...geometry })
}
async function readOrder(expected) {
  const count = await assistant.locator('.assistant-answer-content').count()
  await send(readPrompt)
  await page.waitForFunction(count => document.querySelectorAll('.assistant-answer-content').length > count, count)
  await answered().getByText('实际止损成交距离', { exact: true }).waitFor()
  const body = await answered().innerText()
  assert.match(body, /TRD-9912/)
  assert.match(body, /24 ticks/)
  assert.match(body, /28 ticks/)
  const order = body.indexOf('实际止损成交距离') < body.indexOf('计划止损距离') ? 'actual-first' : 'planned-first'
  assert.equal(order, expected)
  return order
}
const settings = () => page.getByRole('region', { name: '反馈记忆', exact: true })
async function manage() {
  const link = citations().getByRole('link', { name: '管理记忆' })
  await link.click()
  await settings().waitFor()
  await closeAssistant()
}

try {
  const firstPid = await launch()
  const fixture = createDesktopVisualSnapshot()
  const template = fixture.trades.find(trade => trade.tradeKind === 'live' && trade.status === 'loss')
  assert(template)
  fixture.profile = { ...fixture.profile, displayName: '反馈记忆隔离验收' }
  fixture.trades = [
    row(refs.first, 'EURUSD', 1.08633, 1.08653, 1.08655, 2, template),
    row(refs.second, 'EURUSD', 1.10000, 1.10024, 1.10028, 2.4, template),
    row(refs.third, 'GBPUSD', 1.27600, 1.27642, 1.27645, 4.2, template),
  ]
  fixture.weeklyReviews = []
  fixture.starredIds = []
  await page.waitForFunction(() => Boolean(window.journalBridge?.reviewAssistant))
  await page.evaluate(async ({ fixture, library, baseUrl }) => {
    const bridge = window.journalBridge
    const created = await bridge.createNewLibrary(library)
    if (!created.ok || await bridge.getLibraryPath() !== library) throw Error('隔离库不匹配')
    await bridge.storageOpen()
    await bridge.loadSnapshot()
    if (!await bridge.commitImport(fixture, [], { pruneUnreferenced: true })) throw Error('隔离样例导入失败')
    const result = await bridge.reviewAssistant.configure({ model: 'fixture-depth', baseUrl,
      credential: { kind: 'replace', apiKey: 'atlas-fixture-token' } })
    if (!result.ok) throw Error(result.error)
  }, { fixture, library, baseUrl })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.trade-list').waitFor()
  await go(refs.first, '止损（ticks） 20 ticks')
  await setSize(1440, 900)
  await open()
  await page.waitForTimeout(1200)
  const before = await state()
  await send('刚才的顺序反了。以后 ' + original)
  const confirm = assistant.getByRole('button', { name: '记住这条', exact: true })
  await confirm.waitFor()
  assert.equal((await memory()).items.length, 0)
  await take('01-确认前显示范围', confirm)
  await confirm.click()
  await assistant.getByText('已记住这条反馈。', { exact: true }).waitFor()
  const saved = (await memory()).items[0]
  assert.deepEqual({ text: saved.text, scope: saved.scope, sourceRef: saved.sourceRef, active: saved.active, revision: saved.revision },
    { text: original, scope: { kind: 'symbol', symbol: 'EURUSD' }, sourceRef: refs.first, active: true, revision: 1 })
  assert.deepEqual(await state(), before)
  console.log('feedback confirmed; first snapshot unchanged')
  await app.close()
  const secondPid = await launch()
  assert.notEqual(firstPid, secondPid)
  await page.locator('.trade-list').waitFor()
  await setSize(1440, 900)
  await go(refs.second, '止损（ticks） 24 ticks')
  await open()
  assert.deepEqual((await memory()).items, [saved])
  await page.waitForTimeout(1100)
  const afterRestart = await state()
  assert.equal(hash(afterRestart.snapshot), hash(before.snapshot))
  await readOrder('actual-first')
  await citations().locator('summary').click()
  await citations().getByText(original, { exact: true }).waitFor()
  await citations().getByText(new RegExp(refs.first)).waitFor()
  await take('02-重启后换一笔自动引用', citations())
  await send(modelPrompt)
  await answered().getByText('模拟模型已按本次反馈组织答案。', { exact: true }).waitFor()
  await citations().locator('summary').click()
  assert.equal(await citations().getByText(original, { exact: true }).count(), 1)
  assert.equal(calls.filter(call => call.kind === 'matched-feedback').length, 1)
  await manage()
  await setSize(960, 640)
  await settings().getByRole('button', { name: '修改', exact: true }).click()
  const input = settings().getByRole('textbox', { name: '记忆内容', exact: true })
  await input.fill(edited)
  await take('03-窄窗修改记忆', settings().getByRole('button', { name: '保存修改', exact: true }))
  await settings().getByRole('button', { name: '保存修改', exact: true }).click()
  await settings().getByText('反馈记忆已更新。', { exact: true }).waitFor()
  assert.equal((await memory()).items[0].revision, 2)
  await setSize(1440, 900)
  await go(refs.second, '止损（ticks） 24 ticks')
  await open()
  await readOrder('planned-first')
  await citations().locator('summary').click()
  await citations().getByText(edited, { exact: true }).waitFor()
  await manage()
  await settings().getByRole('button', { name: '撤销记忆', exact: true }).click()
  await settings().getByText('反馈记忆已撤销。', { exact: true }).waitFor()
  await take('04-撤销后可恢复', settings().getByRole('button', { name: '恢复记忆', exact: true }))
  assert.equal((await memory()).items[0].active, false)
  await go(refs.second, '止损（ticks） 24 ticks')
  await open()
  await readOrder('planned-first')
  assert.equal(await assistant.locator('.assistant-turn').last().getByText('本次使用的反馈记忆').count(), 0)
  const depth = assistant.locator('.ui-segmented[aria-label="推理深度"] [data-value="deep"]')
  await depth.click()
  await send(recoveryPrompt)
  await answered().getByText('回复过长后已自动恢复，当前结论可读。', { exact: true }).waitFor()
  await take('05-过长回复自动恢复', answered())
  assert.equal(calls.filter(call => call.kind === 'response-budget').length, 2)
  assert.deepEqual(await state(), afterRestart)
  assert.deepEqual(serverErrors, [])
  assert.deepEqual(pageErrors, [])
  await closeAssistant()
  await page.evaluate(async otherLibrary => {
    const bridge = window.journalBridge
    if (!(await bridge.createNewLibrary(otherLibrary)).ok || await bridge.getLibraryPath() !== otherLibrary) throw Error('第二隔离库不匹配')
    await bridge.storageOpen()
  }, otherLibrary)
  assert.equal((await memory()).items.length, 0)
  await page.evaluate(async library => {
    const bridge = window.journalBridge
    const reply = await bridge.openExistingLibrary(library)
    if (!reply.ok || await bridge.getLibraryPath() !== library) throw Error('无法返回第一隔离库')
    await bridge.storageOpen()
  }, library)
  assert.equal((await memory()).items[0].id, saved.id)
  await page.evaluate(id => { location.hash = '/settings/review-assistant?section=feedback-memory&memory=' + id }, saved.id)
  await settings().getByText(edited, { exact: true }).waitFor()
  await writeFile(output + '/report.json', JSON.stringify({
    profile, library, otherLibrary, platform: process.platform, arch: process.arch, packaged: true, version: expectedVersion, build: repository, firstPid, secondPid,
    source: refs.first, appliedTo: refs.second, plannedTicks: 24, actualTicks: 28,
    revised: true, revoked: true, unknownModelCitationExcluded: true, anotherLibraryEmpty: true,
    snapshotUnchanged: true, provider: 'local loopback fixture', calls, screenshots, pageErrors,
  }, null, 2) + '\n')
  await app.close()
  console.log('Windows installed client passed isolated feedback and response-budget acceptance')
} catch (error) {
  console.error({ serverErrors, calls, pageErrors, profile, library })
  await page?.screenshot({ path: output + '/error.png', timeout: 4500 }).catch(() => {})
  await app?.close().catch(() => {})
  throw error
} finally { server.close() }
