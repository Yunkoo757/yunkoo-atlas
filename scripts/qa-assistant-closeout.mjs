import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { readRepositoryBuildExpectation } from './bundle-build-identity.mjs'
import { createAssistantWeekendFixture } from './fixtures/assistant-weekend-seed.mjs'

const root = await mkdtemp(join(await realpath(tmpdir()), 'atlas-assistant-closeout-'))
const output = resolve(process.env.ATLAS_CLOSEOUT_OUTPUT ?? 'test-results/assistant-closeout')
await mkdir(output, { recursive: true })
const { repository: expected, ci } = await readRepositoryBuildExpectation()
const packagedExecutable = process.env.ATLAS_CLOSEOUT_EXECUTABLE
  ? await realpath(resolve(process.env.ATLAS_CLOSEOUT_EXECUTABLE))
  : null
if (packagedExecutable) assert.equal(process.platform, 'win32', '打包客户端验收需要 Windows 原生环境。')
if (ci.githubSha) assert.equal(expected.head, ci.githubSha)
const { snapshot, weekStart, nextWeek, trades, nextTrades, csv } = createAssistantWeekendFixture()
const manualContent = '<p>本人复盘：等待结构确认后才执行。</p>'
const seedReview = {
  ...snapshot.weeklyReviews[0], weekStart, contentHtml: manualContent,
  status: 'draft', commitmentText: '', commitmentCriteria: '', reconciliationSummary: undefined,
  emotionScore: 4, highlightTradeIds: [], mistakeTradeIds: [], followUpTradeIds: [],
}
const scopeTag = '隔离范围样本'
const stopScopeTag = '隔离止损样本'
snapshot.trades = [...trades.map((trade, index) => ({
  ...trade, session: index === 0 ? 'New York Open' : index < 3 ? 'London Open' : 'Asia',
  tags: index < 2 ? [...trade.tags, scopeTag, '冲动', ...(index === 0 ? [stopScopeTag] : [])] : trade.tags,
})), ...nextTrades.map((trade, index) => index === 1 ? { ...trade, tags: [...trade.tags, stopScopeTag] } : trade)]
snapshot.tagPresets = [...new Set([...(snapshot.tagPresets ?? []), scopeTag, '冲动', stopScopeTag])]
snapshot.weeklyReviews = [seedReview]
const csvFile = { name: 'OANDA 隔离收尾样例.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) }
const keepOpen = process.env.ATLAS_KEEP_CLOSEOUT_PREVIEW === '1'
const liveSettingsFile = process.env.ATLAS_QA_MODEL_SETTINGS_FILE
const retryNoteTitle = '隔离保存重试'
const retryAction = '核对开仓订单后再整理记录'
const retryCriteria = '需复核的记录均能打开开仓证据'
const retryNoteBody = '隔离验收使用的随记。'
const retained = []
const measurements = {}

async function clearModel(page) {
  const cleared = await page.evaluate(() => window.journalBridge.reviewAssistant.configure({
    model: 'deepseek-chat', credential: { kind: 'remove' },
  }))
  assert(cleared.ok, cleared.error)
}

async function testAtomicRetry(page, ask, read, launcher) {
  const weekly = () => read().then(snapshot => snapshot.weeklyReviews.find(review => review.weekStart === weekStart))
  const matchingNotes = () => read().then(snapshot => snapshot.quickNotes.filter(note =>
    note.title === retryNoteTitle || note.contentHtml.includes(retryNoteBody)))
  const baseline = await weekly()
  assert.equal(baseline.status, 'draft')
  await ask(`隔离故障复测。请先新建一条随记，标题「${retryNoteTitle}」，正文「${retryNoteBody}」。再将本周的下周行动更新为「${retryAction}」，验收标准为「${retryCriteria}」。把两项放进同一个执行计划，等我确认。`)
  const plan = page.getByRole('region', { name: 'Agent 执行计划' }).last()
  const execute = plan.getByRole('button', { name: '执行已选 2 项', exact: true })
  await execute.waitFor({ timeout: 120_000 })
  await plan.getByText(`新建随记「${retryNoteTitle}」`, { exact: true }).waitFor()
  await plan.getByText(retryAction, { exact: true }).waitFor()
  await plan.getByText(retryCriteria, { exact: true }).waitFor()
  assert.equal((await matchingNotes()).length, 0)

  const closeAssistant = page.getByRole('button', { name: '关闭复盘助手', exact: true })
  await closeAssistant.click()
  await page.getByRole('button', { name: '完成本周复盘', exact: true }).click()
  const reopen = page.getByRole('button', { name: '重新打开', exact: true })
  await reopen.waitFor()
  await page.waitForFunction(async week => (await window.journalBridge.loadSnapshot())
    .weeklyReviews.find(review => review.weekStart === week)?.status === 'completed', weekStart)
  await launcher.click()
  for (let attempt = 0; attempt < 2; attempt++) {
    await execute.click()
    await plan.getByText(/本周复盘已完成，请重新打开后再更新草稿/).waitFor()
    assert.equal((await matchingNotes()).length, 0)
    assert.equal((await weekly()).commitmentText, baseline.commitmentText)
  }
  await page.screenshot({ path: join(output, 'retry-blocked.png'), animations: 'disabled' })
  await closeAssistant.click()
  await reopen.click()
  await launcher.click()
  await execute.click()
  const receipt = page.getByRole('region', { name: '执行结果回执' }).last()
  await receipt.getByText('已执行 2 项操作', { exact: true }).waitFor()
  assert.equal((await matchingNotes()).length, 1)
  const saved = await weekly()
  assert.equal(saved.commitmentText, retryAction)
  assert.equal(saved.commitmentCriteria, retryCriteria)
  await page.screenshot({ path: join(output, 'retry-saved.png'), animations: 'disabled' })
  await receipt.getByRole('button', { name: '一键整批撤销' }).click()
  await receipt.getByText('已撤销本次批次').waitFor()
  assert.equal((await matchingNotes()).length, 0)
  assert.equal((await weekly()).commitmentText, baseline.commitmentText)
  return { failedAttempts: 2, notesAfterFailure: 0, notesAfterRetry: 1, undone: true }
}

async function testRealModel(page, ask, read, launcher, profile) {
  const { model, baseUrl, localKey } = JSON.parse(await readFile(liveSettingsFile, 'utf8'))
  assert(typeof model === 'string' && typeof localKey === 'string', '验收来源需提供本机已配置的模型与 API 凭据')
  assert.equal(new URL(baseUrl || 'https://api.deepseek.com').protocol, 'https:')
  const localSettings = join(profile, 'review-assistant.json')
  await writeFile(localSettings, JSON.stringify({ model, baseUrl, localKey }), { mode: 0o600, flag: 'wx' })
  try {
    const connection = await page.evaluate(() => window.journalBridge.reviewAssistant.test())
    assert(connection.ok, connection.error)
    await launcher.click()
    const tag = '隔离实模批量'
    await ask(`请给当前周复盘范围内所有已平仓交易加上「${tag}」标签。以本周实际查到的全体为准，把整批放在一个执行计划里，等我确认。`)
    const plan = page.getByRole('region', { name: 'Agent 执行计划' }).last()
    const execute = plan.getByRole('button', { name: '执行已选 1 项', exact: true })
    await execute.waitFor({ timeout: 120_000 })
    await plan.getByText(/等 100 条/).waitFor()
    await plan.getByText(tag, { exact: true }).last().waitFor()
    assert(!(await read()).trades.some(trade => trade.tags.includes(tag)))
    await execute.click()
    const receipt = page.getByRole('region', { name: '执行结果回执' }).last()
    await receipt.getByText(/已修改 100 条.*已跳过 0 条/).waitFor()
    const actualIds = (await read()).trades.filter(trade => trade.tags.includes(tag)).map(trade => trade.id).sort()
    assert.deepEqual(actualIds, trades.map(trade => trade.id).sort())
    await page.screenshot({ path: join(output, 'real-model-batch.png'), animations: 'disabled' })
    await receipt.getByRole('button', { name: '一键整批撤销' }).click()
    await receipt.getByText('已撤销本次批次').waitFor()
    assert(!(await read()).trades.some(trade => trade.tags.includes(tag)))
    const retry = await testAtomicRetry(page, ask, read, launcher)
    await launcher.click()
    return { model: connection.value.model, host: new URL(baseUrl || 'https://api.deepseek.com').hostname, batch: {
      matched: 100, written: actualIds.length, outOfScope: nextTrades.length, outsideScopeUnchanged: true, undone: true,
    }, retry }
  } finally {
    try { await clearModel(page) } finally { await rm(localSettings, { force: true }) }
  }
}

let modelServer
async function testConfiguredModel(page, ask, read, launcher) {
  const calls = []
  let resolvePair
  const chartPair = new Promise(resolve => { resolvePair = resolve })
  const pendingCharts = []
  const tool = (name, args) => ({ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } })
  modelServer = createServer(async (request, response) => {
    try {
      let body = ''
      for await (const chunk of request) body += chunk
      const payload = JSON.parse(body)
      const prompt = payload.messages.filter(message => message.role === 'user').at(-1).content
      const messages = payload.messages.filter(message => message.role === 'tool')
      const send = (content, toolCalls) => response.setHeader('Content-Type', 'application/json')
        .end(JSON.stringify({ choices: [{ finish_reason: toolCalls ? 'tool_calls' : 'stop',
          message: { content, ...(toolCalls && { tool_calls: toolCalls }) } }] }))
      if (Array.isArray(prompt)) {
        pendingCharts.push(response)
        if (pendingCharts.length === 2) resolvePair()
        return
      }
      if (prompt.includes('隔离故障复测')) {
        if (!messages.length) send('', [
          tool('plan_create_quick_note', { title: retryNoteTitle, contentMarkdown: retryNoteBody }),
          tool('plan_fill_weekly_review', { weekStart, commitmentText: retryAction, commitmentCriteria: retryCriteria }),
        ])
        else send('已准备两项操作，请核对。')
        return
      }
      if (prompt.includes('模拟降级')) {
        calls.push(payload.tools?.length ? 'tools-rejected' : 'read-only-fallback')
        if (payload.tools?.length) { response.writeHead(400).end('{}'); return }
        send(JSON.stringify({ blocks: [{ text: '已收到只读降级回答。', evidence: [] }], actions: [] }))
        return
      }
      if (prompt.includes('模拟绩效')) {
        if (!messages.length) {
          calls.push('compute_metrics')
          send('', [tool('compute_metrics', {})])
        } else send('净盈亏是 $99999。')
        return
      }
      if (prompt.includes('模拟部分未完成')) {
        if (!messages.length) {
          calls.push('partial')
          send('', [
            tool('plan_update_trades', { refs: ['TRD-8000'], addTags: ['隔离部分计划'] }),
            { ...tool('plan_update_trades', { refs: ['TRD-8001'], strategyName: '没有这个策略' }), id: 'invalid_strategy' },
          ])
        } else send('已保存全部修改。')
        return
      }
      if (!messages.length) {
        calls.push('query')
        send('', [tool('query_trades', { status: 'closed' })])
      } else if (messages.length === 1) {
        const query = JSON.parse(messages[0].content)
        calls.push({ matched: query.totalMatched, returned: query.returned })
        send('', [
          tool('plan_update_trades', { resultSet: query.resultSet, addTags: ['工具批量'] }),
          tool('plan_create_quick_note', { title: '隔离核对随记', contentMarkdown: '核对已完成。' }),
        ])
      } else send('已保存全部修改。')
    } catch {
      response.writeHead(500).end('{}')
    }
  })
  await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
  const configured = await page.evaluate(async port => window.journalBridge.reviewAssistant.configure({
    model: 'atlas-mock', baseUrl: 'http://127.0.0.1:' + port, credential: { kind: 'replace', apiKey: 'atlas-qa-fixture-key' },
  }), modelServer.address().port)
  assert(configured.ok, configured.error)
  const chartStep = {
    id:'qa-chart-pair-000001', expectedEndpoint:{name:'atlas-mock', baseUrl:'http://127.0.0.1:'+modelServer.address().port},
    independentChartRead:true, messages:[{role:'system',content:'独立抄录图中数据'}, {role:'user',
      content:[{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]}],
  }
  const pair = page.evaluate(step => Promise.all([0,1].map(() => window.journalBridge.reviewAssistant.agentStep(step))), chartStep)
  try {
    await Promise.race([chartPair, new Promise((_, reject) => setTimeout(() => reject(Error('两张图未同时到达模型')),10000).unref())])
    const blocked = await page.evaluate(async step => {
      const api = window.journalBridge.reviewAssistant
      return Promise.all([api.agentStep(step), api.agentStep({...step,id:'qa-other-read-000001'})])
    }, chartStep)
    assert(blocked.every(result => !result.ok && result.error.includes('上一条请求')))
    const cancelled = await page.evaluate(id => window.journalBridge.reviewAssistant.cancel(id), chartStep.id)
    assert(cancelled.ok && cancelled.value)
    assert((await pair).every(result => !result.ok && result.error.includes('取消')))
  } finally {
    pendingCharts.forEach(response => response.destroy())
    await pair.catch(() => {})
  }
  await launcher.click()
  await ask('把本周所有已平仓记录加上“工具批量”标签，并记一条随记：核对已完成。')
  const plan = page.getByRole('region', { name: 'Agent 执行计划' }).last()
  await plan.getByRole('button', { name: '执行已选 2 项' }).waitFor()
  assert(!(await read()).trades.some(trade => trade.tags.includes('工具批量')))
  assert.equal(await page.getByText('已保存全部修改。', { exact: true }).count(), 0)
  await plan.getByRole('button', { name: '执行已选 2 项' }).click()
  const receipt = page.getByRole('region', { name: '执行结果回执' }).last()
  await receipt.getByText(/已修改 100 条/).waitFor()
  const saved = await read()
  assert.equal(saved.trades.filter(trade => trade.tags.includes('工具批量')).length, 100)
  assert.equal(saved.quickNotes.filter(note => note.title === '隔离核对随记').length, 1)
  await receipt.getByRole('button', { name: '一键整批撤销' }).click()
  await receipt.getByText('已撤销本次批次').waitFor()
  assert(!(await read()).quickNotes.some(note => note.title === '隔离核对随记'))

  await ask('请解释本周盘中执行中的模拟降级证据。')
  await page.getByText('已收到只读降级回答。', { exact: true }).waitFor()
  await ask('模拟降级，把本周交易加上标签并记一条随记。')
  await page.getByText(/当前模型无法调用 Atlas 工具/).waitFor()
  await ask('请解释模拟绩效，本周的净盈亏和执行差异。')
  const metrics = page.getByText('Atlas 绩效核算', { exact: true }).last()
  await metrics.waitFor()
  await page.getByText('+$800（100 笔）', { exact: true }).last().waitFor()
  assert.equal(await page.getByText(/99999/).count(), 0)
  await page.getByRole('button', { name: '自动', exact: true }).click()
  await ask('模拟部分未完成，请给 TRD-8000 加标签，并把 TRD-8001 改到某个策略。')
  await page.getByText('部分步骤尚未完成', { exact: true }).waitFor()
  await page.getByText(/未找到名为「没有这个策略」的唯一策略/).waitFor()
  assert(!(await read()).trades.some(trade => trade.tags.includes('隔离部分计划')))
  const partialPlan = page.getByRole('region', { name: 'Agent 执行计划' }).last()
  await partialPlan.getByRole('button', { name: '执行已选 1 项' }).waitFor()
  await partialPlan.getByRole('button', { name: '执行已选 1 项' }).click()
  const partialReceipt = page.getByRole('region', { name: '执行结果回执' }).last()
  await partialReceipt.getByText(/已修改 1 条/).waitFor()
  const modified = (await read()).trades.filter(trade => trade.tags.includes('隔离部分计划'))
  assert.deepEqual(modified.map(trade => trade.ref), ['TRD-8000'])
  await partialReceipt.getByRole('button', { name: '一键整批撤销' }).click()
  await partialReceipt.getByText('已撤销本次批次').waitFor()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  assert.deepEqual(calls, ['query', { matched: 100, returned: 20 }, 'tools-rejected', 'read-only-fallback', 'tools-rejected',
    'compute_metrics', 'partial'])
  const retry = await testAtomicRetry(page, ask, read, launcher)
  await clearModel(page)
  await launcher.click()
  return { parallelChartsReceived:pendingCharts.length, pairCancelled:true, unrelatedRequestBlocked:true, calls, retry }
}

async function testNamedMemoryAndSelectedStops(page, ask, read, launcher) {
  const settings = async () => {
    const result = await page.evaluate(() => window.journalBridge.reviewAssistant.getSettings())
    assert(result.ok, result.error)
    return result.value
  }
  await page.evaluate(tag => { location.hash = '#/list?tag=' + encodeURIComponent(tag) }, stopScopeTag)
  const selectedFirst = page.getByRole('checkbox', { name: '取消选择 TRD-8000', exact: true })
  await page.getByRole('checkbox', { name: '选择 TRD-8201', exact: true }).waitFor()
  if (await selectedFirst.count()) await selectedFirst.click()
  const first = page.getByRole('checkbox', { name: '选择 TRD-8000', exact: true })
  const second = page.getByRole('checkbox', { name: '选择 TRD-8201', exact: true })
  await first.click()
  await second.click()
  await page.getByText('已选 2 项', { exact: true }).waitFor()
  await launcher.click()
  await ask('只看这几笔缺不缺止损点数')
  await page.getByText('2 笔未登记初始止损距离', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /确认补录|自动补录/ }).count(), 0)
  const pips = async ref => (await read()).trades.find(trade => trade.ref === ref).stopLossPips ?? null
  assert.equal(await pips('TRD-8000'), null)
  assert.equal(await pips('TRD-8201'), null)
  await ask('把这几笔缺的止损点数补上')
  const confirmStop = page.getByRole('button', { name: '确认补录 1 笔', exact: true })
  await confirmStop.waitFor()
  await page.getByText(/还有 1 笔缺乏可直接补录的开仓依据/).last().waitFor()
  const unresolvedRef = page.getByRole('link', { name: '打开交易详情 TRD-8201', exact: true }).last()
  assert.match(await unresolvedRef.getAttribute('href'), /\/trade\/TRD-8201$/)
  assert.equal(await pips('TRD-8000'), null)
  await confirmStop.click()
  const stopReceipt = page.getByRole('region', { name: '自动补录回执' }).last()
  await stopReceipt.getByText('已补录 1 笔交易的初始止损距离').waitFor()
  await stopReceipt.getByText('查看补录依据').click()
  await stopReceipt.getByText(/开仓订单 BENCH-O-0/).waitFor()
  assert.equal(await pips('TRD-8000'), 50)
  assert.equal(await pips('TRD-8201'), null)
  assert.equal(await pips('TRD-8002'), null)
  await page.screenshot({ path: join(output, 'stop-selection.png'), animations: 'disabled' })
  await stopReceipt.getByRole('button', { name: '撤销补录' }).click()
  await stopReceipt.getByText('本次补录已撤销').waitFor()
  await page.waitForFunction(async () => (await window.journalBridge.loadSnapshot()).trades.find(trade =>
    trade.ref === 'TRD-8000').stopLossPips == null)

  const oldSettings = await settings()
  const reminder = '以后复盘都按这条规则提醒我'
  await ask(reminder)
  await page.getByText(/以后需要遵循哪条规则/).last().waitFor()
  await ask('当前范围净盈亏是多少')
  await page.getByText('+$16（2 笔）', { exact: true }).last().waitFor()
  assert.equal((await settings()).playbook, oldSettings.playbook)
  await ask(reminder)
  await page.getByText(/以后需要遵循哪条规则/).last().waitFor()
  const rule = '结构确认后才参与。'
  await ask('规则：' + rule)
  const plan = page.getByRole('region', { name: 'Agent 执行计划' }).last()
  await plan.getByRole('button', { name: '执行已选 1 项' }).click()
  const lastReceipt = page.getByRole('region', { name: '执行结果回执' }).last()
  await lastReceipt.getByText('已更新交易系统手册。', { exact: true }).waitFor()
  assert.equal((await settings()).playbook, rule)
  await lastReceipt.getByRole('button', { name: '一键整批撤销' }).click()
  await lastReceipt.getByText('已撤销本次批次').waitFor()
  assert.equal((await settings()).playbook, oldSettings.playbook)
  assert(!(await read()).quickNotes.some(note => note.contentHtml.includes(rule)))

  await page.getByRole('button', { name: '自动', exact: true }).click()
  await ask('把这个想法记成随记')
  await page.getByText(/要记成随记的是哪段想法/).last().waitFor()
  const idea = '隔离验收随记，记录周末对账后的想法。'
  await ask('想法：' + idea)
  await lastReceipt.getByText('已自动执行 1 项轻量操作').waitFor()
  assert((await read()).quickNotes.some(note => note.contentHtml.includes(idea)))
  assert.equal((await settings()).playbook, oldSettings.playbook)
  await lastReceipt.getByRole('button', { name: '一键整批撤销' }).click()
  await lastReceipt.getByText('已撤销本次批次').waitFor()
  assert(!(await read()).quickNotes.some(note => note.contentHtml.includes(idea)))
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await page.getByRole('button', { name: '关闭复盘助手' }).click()
  return { selectedStops: 2, verifiedStops: 1, missingEvidence: 1, outsideSelectionStayedEmpty: true,
    pendingEvidenceLink: 'TRD-8201', restoredAfterUndo: true, playbookSavedAndUndone: true, automaticNoteSavedAndUndone: true }
}

try {
  for (const mode of ['manual', 'weekly', 'shortcut', 'assistant']) {
    const library = join(root, mode, 'library')
    const profile = join(root, mode, 'profile')
    await mkdir(library, { recursive: true })
    const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '', TZ: 'Asia/Shanghai' }
    delete env.ELECTRON_RUN_AS_NODE
    const app = await electron.launch({
      executablePath: packagedExecutable ?? electronPath,
      args: [...(packagedExecutable ? [] : ['.']), '--user-data-dir=' + profile],
      env,
    })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10000)
      page.on('dialog', dialog => dialog.accept().catch(() => {}))
      const main = await app.evaluate(({ app }) => ({
        userData: app.getPath('userData'), identity: globalThis.__ATLAS_BUILD_IDENTITY__, appPath: app.getAppPath(),
        execPath: process.execPath, isPackaged: app.isPackaged, platform: process.platform, arch: process.arch,
        version: app.getVersion(),
      }))
      assert.equal(relative(profile, main.userData), '')
      assert.equal(main.isPackaged, Boolean(packagedExecutable))
      assert.equal(main.platform, process.platform)
      if (packagedExecutable) {
        assert.equal(relative(packagedExecutable, main.execPath), '')
        assert.equal(relative(join(dirname(packagedExecutable), 'resources', 'app.asar'), main.appPath), '')
        assert.equal(main.arch, 'x64')
      } else {
        assert.equal(relative(process.cwd(), main.appPath), '')
      }
      measurements.runtime = { isPackaged: main.isPackaged, platform: main.platform, arch: main.arch, version: main.version }
      await page.waitForFunction(() => window.__ATLAS_BUILD_IDENTITY__ && window.journalBridge?.isElectron)
      for (const identity of [main.identity, await page.evaluate(() => window.__ATLAS_BUILD_IDENTITY__)]) {
        assert.equal(identity.commit, expected.head)
        assert.equal(identity.dirty, expected.dirty)
      }
      const active = await page.evaluate(async ({ library, snapshot }) => {
        const bridge = window.journalBridge
        const created = await bridge.createNewLibrary(library)
        if (!created.ok) throw new Error(created.error)
        await bridge.storageOpen()
        await bridge.loadSnapshot()
        if (!await bridge.commitImport(snapshot, [], { pruneUnreferenced: true })) throw new Error('隔离样例导入失败。')
        return bridge.getLibraryPath()
      }, { library, snapshot })
      assert.equal(relative(library, active), '')
      const openWeek = () => page.evaluate(({ weekStart, id }) => {
        location.hash = '#/weekly-review?week=' + weekStart + '&review=' + encodeURIComponent(id)
      }, { weekStart, id: seedReview.id })
      await page.clock.setFixedTime(new Date('2026-08-16T08:00:00.000Z'))
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.getByText('桌面视觉样本', { exact: true }).first().waitFor()
      await openWeek()
      const period = page.getByText('2026年 · 8月10日 – 16日', { exact: true })
      await period.waitFor()
      const launcher = page.getByRole('button', { name: '复盘助手', exact: true })
      const input = page.getByRole('textbox', { name: '输入复盘问题' })
      const send = page.getByRole('button', { name: '发送问题' })
      const ask = async question => { await input.fill(question); await send.click() }
      const ops = []
      const step = async (label, run) => { await run(); ops.push(label) }
      const started = performance.now()
      if (mode === 'manual') {
        await step('打开券商账单核对', () => page.getByRole('button', { name: '核对券商账单', exact: true }).click())
      } else if (mode === 'weekly') {
        await step('从周复盘直接收尾', () => page.getByRole('button', {name:'对账并收尾', exact:true}).click())
      } else {
        await step('打开助手', () => launcher.click())
        if (mode === 'shortcut') {
          await step('点快捷工作流', () => page.getByRole('button', { name: '本周收尾', exact: true }).click())
        } else {
          await step('输入帮我把本周收尾', () => input.fill('帮我把本周收尾'))
          await step('发送指令', () => send.click())
        }
      }
      const dialog = page.getByRole('dialog', { name: mode === 'manual' ? '核对券商账单' : '本周收尾' })
      await dialog.waitFor()
      await step('选中券商 CSV', () => dialog.locator('input[type=file]').setInputFiles(csvFile))
      await dialog.getByText('查看 97 笔已对上的交易', { exact: true }).waitFor()
      assert.equal(await dialog.locator('.weekly-reconcile-row').count(), 3)
      const previewReady = performance.now() - started
      if (mode === 'manual') {
        await step('保存三笔修正', () => dialog.getByRole('button', { name: '保存 3 笔核对结果', exact: true }).click())
        await dialog.getByText('已保存 3 笔核对结果', { exact: true }).waitFor()
        await step('打开摘要预览', () => dialog.getByRole('button', { name: '预览对账摘要', exact: true }).click())
      }
      const preview = mode === 'manual' ? page.getByRole('dialog', { name: '预览对账摘要' }) : dialog
      const adopt = preview.getByRole('button', { name: '同时采用下周行动建议' })
      assert.equal(await adopt.getAttribute('aria-pressed'), 'false')
      await step('采用下周行动', () => adopt.click())
      if (mode === 'assistant') await page.screenshot({ path: join(output, 'closeout-differences.png'), animations: 'disabled' })
      await step('保存结果', () => preview.getByRole('button', { name: mode === 'manual' ? '保存对账摘要' : '保存本周收尾', exact: true }).click())
      await preview.waitFor({ state: 'hidden' })

      const read = () => page.evaluate(() => window.journalBridge.loadSnapshot())
      const saved = await read()
      const result = saved.weeklyReviews.find(review => review.weekStart === weekStart)
      assert.deepEqual(result.reconciliationSummary, { matched: 100, pending: 0, saved: 3 })
      assert.equal(result.commitmentText, '补齐每笔已平仓交易的复盘正文')
      assert.equal(result.commitmentCriteria, '本周无缺少复盘正文的平仓交易')
      assert.equal(result.contentHtml, manualContent)
      assert.equal(result.status, 'draft')
      assert.equal(result.emotionScore, 4)
      assert.equal(saved.trades.length, 110)
      assert(saved.trades.filter(trade => trade.id.startsWith('benchmark-')).every(trade =>
        trade.settlement.executions[0].attachedStopPrice === 1.11))
      assert.equal(saved.trades.find(trade => trade.ref === 'TRD-8001').note, '')
      const postFileOps = ops.length - ops.indexOf('选中券商 CSV') - 1
      measurements[mode] = { operations: ops.length, postFileOps, steps: ops, previewReadyMs: Math.round(previewReady),
        savedMs: Math.round(performance.now() - started) }
      console.log(JSON.stringify({ mode, ...measurements[mode] }))
      if (mode !== 'assistant') continue

      await launcher.click()
      await ask('找出本周缺截图的交易，给它们加上“隔离批量验证”标签。')
      const card = page.getByRole('region', { name: 'Agent 执行计划' })
      await card.getByText(/等 100 条/).waitFor()
      const beforeTagging = (await read()).trades
      assert(!beforeTagging.some(trade => trade.tags.includes('隔离批量验证')))
      await page.screenshot({ path: join(output, 'batch-plan.png'), animations: 'disabled' })
      await card.getByRole('button', { name: '执行已选 1 项' }).click()
      const receipt = page.getByRole('region', { name: '执行结果回执' })
      await receipt.getByText(/已修改 100 条.*已跳过 0 条/).waitFor()
      const tagged = (await read()).trades.filter(trade => trade.tags.includes('隔离批量验证'))
      assert.deepEqual(tagged.map(trade => trade.id).sort(), trades.map(trade => trade.id).sort())
      await receipt.getByRole('button', { name: '一键整批撤销' }).click()
      await receipt.getByText('已撤销本次批次').waitFor()
      assert(!(await read()).trades.some(trade => trade.tags.includes('隔离批量验证')))
      await ask('帮我找出本周缺复盘正文的交易，给它们加上“待复盘”标签，正文我自己写。')
      const missingNotePlan = page.getByRole('region', { name: 'Agent 执行计划' }).last()
      await missingNotePlan.getByRole('button', { name: '执行已选 1 项' }).click()
      const missingNoteReceipt = page.getByRole('region', { name: '执行结果回执' }).last()
      await missingNoteReceipt.getByText(/已修改 1 条/).waitFor()
      const missingNote = (await read()).trades.filter(trade => trade.tags.includes('待复盘'))
      assert.deepEqual(missingNote.map(trade => trade.ref), ['TRD-8001'])
      assert.equal(missingNote[0].note, '')
      assert.equal(missingNote[0].reviewStatus, trades[1].reviewStatus)
      await missingNoteReceipt.getByRole('button', { name: '一键整批撤销' }).click()
      await missingNoteReceipt.getByText('已撤销本次批次').waitFor()

      await ask('帮我把本周收尾')
      await dialog.waitFor()
      await dialog.locator('input[type=file]').setInputFiles({ name: '无效账单.csv', mimeType: 'text/csv', buffer: Buffer.from('非法,文件\n1,2') })
      await dialog.getByRole('alert').waitFor()
      await page.screenshot({ path: join(output, 'closeout-invalid-file.png'), animations: 'disabled' })
      await dialog.locator('input[type=file]').setInputFiles(csvFile)
      await dialog.getByText('查看 100 笔已对上的交易', { exact: true }).waitFor()
      await dialog.getByText(/^复盘资料已检查 100 笔/).click()
      await dialog.getByText('待补复盘正文 · TRD-8001', { exact: true }).waitFor()
      const geometry = async () => dialog.evaluate(element => {
        const body = element.querySelector('.modal-shell-body')
        const footer = element.querySelector('.modal-shell-footer')
        return {
          viewport: [innerWidth, innerHeight, devicePixelRatio],
          horizontalOverflow: body.scrollWidth > body.clientWidth + 1,
          footerVisible: footer.getBoundingClientRect().bottom <= innerHeight,
          bodyFont: getComputedStyle(body.querySelector('.weekly-reconcile-meta')).fontSize,
        }
      })
      measurements.desktop = { standard: await geometry() }
      await page.screenshot({ path: join(output, 'closeout-review.png'), animations: 'disabled' })
      const beforeResize = await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        const size = window.getSize()
        window.setSize(...window.getMinimumSize())
        return size
      })
      await page.waitForFunction(oldWidth => innerWidth < oldWidth, beforeResize[0])
      measurements.desktop.minimum = await geometry()
      for (const size of Object.values(measurements.desktop)) assert(!size.horizontalOverflow && size.footerVisible, JSON.stringify(size))
      await page.screenshot({ path: join(output, 'closeout-review-narrow.png'), animations: 'disabled' })
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), beforeResize)
      await dialog.getByRole('button', { name: '保存本周收尾', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert.deepEqual((await read()).weeklyReviews.find(review => review.weekStart === weekStart), result)
      await page.getByRole('button', { name: '核对复盘证据', exact: true }).click()
      await page.getByText('上周行动核对', { exact: true }).last().waitFor()
      await page.getByRole('button', { name: '关闭复盘助手' }).click()
      await launcher.click()
      await ask('只看 TRD-8001 缺不缺止损点数')
      await page.getByText(/未登记|缺少止损点数/).last().waitFor()
      assert.equal((await read()).trades.find(trade => trade.ref === 'TRD-8001').stopLossPips ?? null, null)
      await ask('把 TRD-8001 缺的止损点数补上')
      await page.getByRole('button', { name: '确认补录 1 笔' }).click()
      await page.getByRole('region', { name: '自动补录回执' }).last().getByText('已补录 1 笔交易的初始止损距离').waitFor()
      const repaired = (await read()).trades.find(trade => trade.ref === 'TRD-8001')
      assert.equal(repaired.stopLossPips, 50)
      assert.equal(repaired.initialStopLoss ?? null, trades[1].initialStopLoss ?? null)
      assert.equal((await read()).trades.find(trade => trade.ref === 'TRD-8002').stopLossPips ?? null, null)
      await page.getByRole('button', { name: '关闭复盘助手' }).click()
      measurements.stopRegistration = { ref: 'TRD-8001', readOnlyDidNotWrite: true, filledPips: 50, neighborStayedEmpty: true }
      if (liveSettingsFile) measurements.realModel = await testRealModel(page, ask, read, launcher, profile)
      else measurements.modelIPC = await testConfiguredModel(page, ask, read, launcher)

      await page.getByRole('button', { name: '完成本周复盘', exact: true }).click()
      await page.getByRole('button', { name: '重新打开', exact: true }).waitFor()
      await page.waitForFunction(async week => (await window.journalBridge.loadSnapshot())
        .weeklyReviews.find(item => item.weekStart === week)?.status === 'completed', weekStart)
      await page.clock.setFixedTime(new Date('2026-08-24T08:00:00.000Z'))
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.getByRole('button', { name: '下一条复盘' }).click()
      await page.getByText('2026年 · 8月17日 – 23日', { exact: true }).waitFor()
      await page.getByText('上次行动', { exact: true }).click()
      await page.getByText('已检查 10 笔平仓交易，1 笔缺少复盘正文。', { exact: true }).waitFor()
      await page.getByRole('button', { name: '采用验收建议' }).click()
      await page.waitForFunction(async week => {
        const snapshot = await window.journalBridge.loadSnapshot()
        const review = snapshot.weeklyReviews.find(item => item.weekStart === week)
        return review?.previousCommitmentResult === 'partial' && review.previousCommitment.evidence[0]?.id === 'next-1'
      }, nextWeek)
      await openWeek()
      await page.getByRole('region', { name: '对账摘要' }).getByText('100 笔', { exact: true }).waitFor()
      await page.clock.setFixedTime(new Date('2026-08-17T09:00:00.000Z'))
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await launcher.click()
      await ask('上周纽约盘的净盈亏是多少？')
      await page.getByText('+$8（1 笔）', { exact: true }).last().waitFor()
      await ask('那伦敦盘呢？')
      await page.getByText('+$16（2 笔）', { exact: true }).last().waitFor()
      await page.getByRole('button', { name: '关闭复盘助手' }).click()

      await page.evaluate(tag => { location.hash = '#/list?tag=' + encodeURIComponent(tag) }, scopeTag)
      const selectFirst = page.getByRole('checkbox', { name: '选择 TRD-8000', exact: true })
      const selectSecond = page.getByRole('checkbox', { name: '选择 TRD-8001', exact: true })
      await selectFirst.waitFor()
      await selectSecond.waitFor()
      assert.equal(await page.getByRole('checkbox', { name: '选择 TRD-8002', exact: true }).count(), 0)
      await launcher.click()
      await ask('上周纽约盘的净盈亏是多少？')
      await page.getByText('+$8（1 笔）', { exact: true }).last().waitFor()
      await ask('那伦敦盘呢？')
      await page.getByText('+$8（1 笔）', { exact: true }).nth(1).waitFor()
      assert.equal(await page.getByText('+$16（2 笔）', { exact: true }).count(), 0)
      await page.getByRole('button', { name: '关闭复盘助手' }).click()
      await selectFirst.click()
      await launcher.click()
      await ask('只核对勾选交易的净盈亏和纳入笔数。')
      await page.getByText('+$8（1 笔）', { exact: true }).nth(2).waitFor()
      await ask('那按品种呢？')
      await page.getByText('+$8（1 笔）', { exact: true }).nth(3).waitFor()
      await page.screenshot({ path: join(output, 'selected-metric-followup.png'), animations: 'disabled' })
      await ask('把勾选记录上的“冲动”标签去掉')
      const selectedPlan = page.getByRole('region', { name: 'Agent 执行计划' }).last()
      await selectedPlan.getByRole('button', { name: '执行已选 1 项' }).click()
      await page.getByRole('region', { name: '执行结果回执' }).last().getByText(/已修改 1 条/).waitFor()
      const afterTag = await read()
      assert(!afterTag.trades.find(trade => trade.ref === 'TRD-8000').tags.includes('冲动'))
      assert(afterTag.trades.find(trade => trade.ref === 'TRD-8001').tags.includes('冲动'))
      assert(afterTag.tagPresets.includes('冲动'))
      await ask('从标签库删除“冲动”')
      const globalPlan = page.getByRole('region', { name: 'Agent 执行计划' }).last()
      await globalPlan.getByText('移除标签「冲动」', { exact: true }).waitFor()
      assert(await globalPlan.getByRole('button', { name: '执行已选 0 项' }).isDisabled())
      assert((await read()).tagPresets.includes('冲动'))
      await globalPlan.getByRole('checkbox', { name: '移除标签「冲动」' }).click()
      await globalPlan.getByRole('button', { name: '执行已选 1 项' }).click()
      const globalReceipt = page.getByRole('region', { name: '执行结果回执' }).last()
      await globalReceipt.getByText(/从 1 条记录移除/).waitFor()
      const globalSaved = await read()
      assert(!globalSaved.tagPresets.includes('冲动'))
      assert(!globalSaved.trades.some(trade => trade.tags.includes('冲动')))
      await globalReceipt.getByRole('button', { name: '一键整批撤销' }).click()
      await globalReceipt.getByText('已撤销本次批次').waitFor()
      assert((await read()).tagPresets.includes('冲动'))
      await page.getByRole('button', { name: '关闭复盘助手' }).click()
      measurements.scopes = { weeklyNewYork: 8, weeklyLondon: 16, filteredNewYork: 8, filteredLondon: 8,
        selectedTagRemoved: 1, globalTagPreservedBeforeConfirmation: true, globalDeleteSavedAndUndone: true }
      measurements.intentBoundaries = await testNamedMemoryAndSelectedStops(page, ask, read, launcher)

      await page.clock.setFixedTime(new Date('2026-08-24T08:00:00.000Z'))
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await openWeek()
      await page.getByRole('region', { name: '对账摘要' }).getByText('100 笔', { exact: true }).waitFor()
      await page.screenshot({ path: join(output, 'closeout-saved.png'), animations: 'disabled' })
      measurements.verification = { matched: 100, corrected: 3, currentMissingNotes: 1,
        taggedThenUndone: 100, missingNoteTaggedWithoutWriting: 1, repeatedSaveUnchanged: true, nextWeekChecked: 10, nextWeekMissingNotes: 1 }
      if (keepOpen) {
        await app.evaluate(({ app, BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].show()
          app.focus({ steal: true })
        })
        retained.push(app)
        measurements.isolation = { library, profile }
      }
    } catch (error) {
      const page = app.windows()[0]
      if (page) {
        await page.screenshot({ path: join(output, mode + '-error.png') }).catch(() => {})
        console.error(await page.locator('body').innerText({ timeout: 1000 }).then(text => text.slice(-2200)).catch(() => 'unavailable'))
      }
      throw error
    } finally {
      if (!retained.includes(app)) await app.close()
    }
  }
  const report = { commit: expected.head, dirty: expected.dirty, platform: process.platform, ...measurements }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
  if (retained.length) await new Promise(resolve => retained[0].on('close', resolve))
} finally {
  modelServer?.closeAllConnections()
  modelServer?.close()
  await rm(root, { recursive: true, force: true })
}
