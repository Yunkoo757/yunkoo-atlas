import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { readRepositoryBuildExpectation } from './bundle-build-identity.mjs'
import { createAssistantWeekendFixture } from './fixtures/assistant-weekend-seed.mjs'

const root = await mkdtemp(join(await realpath(tmpdir()), 'atlas-manual-review-'))
const library = join(root, 'library')
const userData = join(root, 'profile')
const output = resolve('test-results/assistant-manual-review')
await mkdir(library)
await mkdir(output, { recursive: true })
const { repository } = await readRepositoryBuildExpectation()
const { snapshot, trades } = createAssistantWeekendFixture()
const [written, blank] = trades
const caseRecord = {
  ...written, id: 'qa-review-case', ref: 'CAS-9201', tradeKind: 'case', caseType: 'exemplar', masteryState: 'new',
  sourceTradeId: written.id, sourceNoteHtml: written.note, note: '<p>必须等结构确认后才执行。</p>',
}
snapshot.trades = [...snapshot.trades.filter(trade => !trade.deletedAt), ...trades.slice(0, 10), caseRecord]
const originalReview = snapshot.weeklyReviews[0]
const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '', TZ: 'Asia/Shanghai' }
delete env.ELECTRON_RUN_AS_NODE

const launch = () => electron.launch({ executablePath: electronPath, args: ['.', '--user-data-dir=' + userData], env })
let app = await launch()
let keepOpen = false
let page
const capture = name => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const initial = await app.evaluate(({ app, BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows()[0]
    return { identity: globalThis.__ATLAS_BUILD_IDENTITY__, userData: app.getPath('userData'), size: main.getSize() }
  })
  assert.equal(initial.userData, userData)
  await page.waitForFunction(() => window.journalBridge?.isElectron && window.__ATLAS_BUILD_IDENTITY__)
  const renderer = await page.evaluate(() => window.__ATLAS_BUILD_IDENTITY__)
  for (const identity of [initial.identity, renderer]) {
    assert.equal(identity.commit, repository.head)
    assert.equal(identity.dirty, repository.dirty)
  }
  const active = await page.evaluate(async ({ library, snapshot, written, originalReview }) => {
    const bridge = window.journalBridge
    const created = await bridge.createNewLibrary(library)
    if (!created.ok) throw new Error(created.error)
    if (await bridge.getLibraryPath() !== library) throw new Error('Isolation failed')
    await bridge.storageOpen()
    await bridge.loadSnapshot()
    if (!await bridge.commitImport(snapshot, [], { pruneUnreferenced: true })) throw new Error('Unable to seed isolated library')

    const scope = { kind: 'record', tradeId: written.id, librarySession: 0 }
    const question = '旧对话里的执行计划'
    const plan = { scope, topic: { kind: 'general', question }, refs: [written.ref], symbols: [],
      facets: { strategyIds: [], sessions: [] }, question }
    const oldBody = '旧版模型正文，不得保存'
    const item = (id, title, payload) => ({ id, title, summary: oldBody, risk: 'L1', diffs: [], payload })
    const items = [
      item('legacy-note', '为 TRD-8000 追加复盘正文', { kind: 'append_trade_note', tradeId: written.id, tradeRef: written.ref, noteMarkdown: oldBody }),
      item('legacy-status', '标记已复盘', { kind: 'update_trades', tradeIds: [written.id], tradeRefs: [written.ref], patch: { reviewStatus: 'reviewed' } }),
      item('legacy-score', '填写周自评', { kind: 'fill_weekly_review', weekStart: originalReview.weekStart,
        stageId: originalReview.liveStageId, executionScore: 5, riskScore: 5, emotionScore: 5 }),
      item('legacy-tag', '添加独立测试标签', { kind: 'update_trades', tradeIds: [written.id], tradeRefs: [written.ref],
        patch: { addTags: ['旧计划安全标签'] } }),
    ]
    items.at(-1).summary = '将标签添加到样例记录'
    const answer = { blocks: [{ text: '请核对旧计划。', evidence: [] }], actions: [],
      rich: { actionPlan: { id: 'legacy-test', librarySession: 0, items } } }
    let hash = 2166136261
    for (let i = 0; i < library.length; i++) hash = Math.imul(hash ^ library.charCodeAt(i), 16777619)
    localStorage.setItem('atlas.reviewAssistant.history.v1.' + (hash >>> 0).toString(36), JSON.stringify([{
      scopeKey: 'record:' + written.id, scopeLabel: written.ref, scope, chosen: null, updatedAt: Date.now(),
      turns: [{ id: 'legacy-turn', question, answer, plan, source: 'deepseek' }],
    }]))
    return bridge.getLibraryPath()
  }, { library, snapshot, written, originalReview })
  assert.equal(active, library)

  const launcher = () => page.getByRole('button', { name: '复盘助手', exact: true })
  const openAssistant = async () => {
    if ((await launcher().getAttribute('aria-expanded')) !== 'true') await launcher().click()
  }
  const closeAssistant = async () => {
    if ((await launcher().getAttribute('aria-expanded')) === 'true') await launcher().click()
    await page.locator('#atlas-review-assistant-workspace').waitFor({ state: 'hidden' })
  }
  const ask = async question => {
    await page.getByRole('textbox', { name: '输入复盘问题' }).fill(question)
    await page.getByRole('button', { name: '发送问题' }).click()
  }
  const openTrade = async ref => {
    await page.evaluate(ref => { location.hash = '#/trade/' + ref }, ref)
    await page.waitForFunction(ref => location.hash === '#/trade/' + ref, ref)
    await page.locator('[aria-label="复盘正文"][contenteditable]').waitFor()
  }
  const readback = () => page.evaluate(() => window.journalBridge.loadSnapshot())

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByText('桌面视觉样本', { exact: true }).first().waitFor()
  await openTrade(written.ref)
  await openAssistant()
  const plan = page.getByRole('region', { name: 'Agent 执行计划' })
  await plan.getByText('3 项已拦截', { exact: true }).waitFor()
  assert.equal(await plan.locator('[role="checkbox"][disabled][aria-checked="false"]').count(), 3)
  assert.equal(await plan.getByText(/旧版模型正文，不得保存/).count(), 0)
  await capture('旧对话写入保护')
  await plan.getByRole('button', { name: '执行已选 1 项' }).click()
  await page.getByText('已执行 1 项操作', { exact: true }).waitFor()
  const afterPlan = await readback()
  const savedTrade = afterPlan.trades.find(trade => trade.id === written.id)
  assert(savedTrade.tags.includes('旧计划安全标签'))
  assert.equal(savedTrade.reviewStatus, written.reviewStatus)
  assert.equal(savedTrade.note, written.note)
  const sameWeek = afterPlan.weeklyReviews.find(review => review.id === originalReview.id)
  for (const key of ['executionScore', 'riskScore', 'emotionScore', 'contentHtml']) assert.equal(sameWeek[key], originalReview[key])

  await closeAssistant()
  await page.getByRole('link', { name: '交易日志', exact: true }).click()
  await openAssistant()
  await ask('帮我复盘 ' + blank.ref + '。')
  const reminder = page.getByRole('region', { name: '待补复盘正文' }).last()
  await reminder.getByText('这条记录还没有复盘正文。').waitFor()
  assert.equal(await reminder.locator('.assistant-action-plan, .assistant-facts').count(), 0)
  const original = reminder.getByRole('link', { name: '打开原交易 ' + blank.ref })
  assert.match(await original.getAttribute('href'), new RegExp('/trade/' + blank.ref + '$'))
  await capture('空白正文提醒')
  await original.click()
  await page.waitForFunction(ref => location.hash === '#/trade/' + ref, blank.ref)
  assert.equal((await readback()).trades.find(trade => trade.id === blank.id).note, '')
  await page.locator('[aria-label="复盘正文"][contenteditable]').fill('本人在原交易填写的复盘意见。')
  await page.getByRole('button', { name: '完成复盘', exact: true }).click()
  await page.waitForFunction(id => window.journalBridge.loadSnapshot().then(snapshot => {
    const trade = snapshot.trades.find(record => record.id === id)
    return trade?.reviewStatus === 'reviewed' && trade.note.includes('本人在原交易填写的复盘意见。')
  }), blank.id)

  await openTrade(written.ref)
  await openAssistant()
  await ask('核对这笔交易的复盘证据。')
  const evidence = () => page.getByRole('region', { name: '证据补充' }).last()
  await evidence().getByText('OANDA 券商账单').waitFor()
  await evidence().getByText('Atlas 登记').waitFor()
  const caseLink = () => evidence().getByRole('link', { name: '打开案例 ' + caseRecord.ref })
  assert.match(await caseLink().getAttribute('href'), new RegExp('/trade/' + caseRecord.ref + '$'))
  assert.match(await evidence().getByRole('link', { name: '打开交易详情 ' + written.ref }).first().getAttribute('href'),
    new RegExp('/trade/' + written.ref + '$'))
  await capture('正文独立证据')
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setSize(...window.getMinimumSize())
  })
  await page.waitForFunction(width => innerWidth < width, initial.size[0])
  const geometry = await evidence().evaluate(element => {
    const panel = element.closest('#atlas-review-assistant-workspace')
    const scroll = element.closest('.assistant-workspace-scroll')
    const reading = element.querySelector('.assistant-answer-content')
    return { viewport: [innerWidth, innerHeight, devicePixelRatio],
      panelWithinWindow: panel.getBoundingClientRect().right <= innerWidth,
      horizontalOverflow: scroll.scrollWidth > scroll.clientWidth + 1,
      text: [getComputedStyle(reading).fontSize, getComputedStyle(reading).lineHeight] }
  })
  assert(geometry.panelWithinWindow && !geometry.horizontalOverflow, JSON.stringify(geometry))
  await capture('窄窗独立证据')
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), initial.size)
  await page.waitForFunction(() => Object.keys(localStorage).some(key =>
    key.startsWith('atlas.reviewAssistant.history.v1.') && localStorage.getItem(key)?.includes('review-case-0')))
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  await page.getByText('桌面视觉样本', { exact: true }).first().waitFor()
  assert.equal(await page.evaluate(() => window.journalBridge.getLibraryPath()), library)
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), userData)
  await openTrade(written.ref)
  await openAssistant()
  await caseLink().click()
  await page.waitForFunction(ref => location.hash === '#/trade/' + ref, caseRecord.ref)
  await page.getByText('必须等结构确认后才执行。', { exact: true }).waitFor()
  assert.equal((await readback()).trades.find(trade => trade.id === written.id).note, written.note)
  console.log(JSON.stringify({ protectedActions: 3, allowedActions: 1, blankLink: blank.ref, evidenceSources: [written.ref, caseRecord.ref], geometry }))
  if (process.env.ATLAS_KEEP_MANUAL_REVIEW_PREVIEW === '1') {
    await openTrade(written.ref)
    await openAssistant()
    await evidence().waitFor()
    keepOpen = true
    await app.evaluate(({ app }) => app.focus({ steal: true }))
    console.log(JSON.stringify({ isolatedLibrary: library, isolatedProfile: userData }))
    await new Promise(resolve => app.on('close', resolve))
  }
} catch (error) {
  if (page) {
    await capture('调试').catch(() => {})
    console.error(await page.locator('body').innerText({ timeout: 1000 }).then(text => text.slice(-2800)).catch(() => 'unavailable'))
  }
  throw error
} finally {
  if (!keepOpen) await app.close()
  await rm(root, { recursive: true, force: true })
}
