import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { _electron as electron } from 'playwright'
import electronPath from 'electron'
import { readRepositoryBuildExpectation } from './bundle-build-identity.mjs'
import { createAssistantWeekendFixture } from './fixtures/assistant-weekend-seed.mjs'

const [variant, executable, baselineRevision] = process.argv.slice(2)
if (!['baseline', 'candidate', 'released'].includes(variant) || (variant !== 'candidate' && (!executable || !baselineRevision))) {
  throw new Error('Usage: node scripts/qa-assistant-weekend.mjs {baseline|released} <packaged executable> <git revision> | candidate [packaged executable]')
}
const candidate = variant !== 'baseline'
const closeoutPath = process.env.ATLAS_WEEKEND_CLOSEOUT_PATH
if (closeoutPath) assert(candidate && ['assistant', 'weekly'].includes(closeoutPath))
const expectation = await readRepositoryBuildExpectation()
const commit = variant === 'candidate' ? expectation.repository.head
  : execFileSync('git', ['rev-parse', '--verify', baselineRevision + '^{commit}'], { encoding: 'utf8' }).trim()
const dirty = variant === 'candidate' && !executable && expectation.repository.dirty
const executablePath = executable ? await realpath(executable) : electronPath
const root = await mkdtemp(join(await realpath(tmpdir()), 'atlas-weekend-qa-'))
const output = resolve(process.env.ATLAS_WEEKEND_QA_OUTPUT ?? 'test-results/assistant-weekend')
await mkdir(output, { recursive: true })
const keepOpen = candidate && process.env.ATLAS_KEEP_WEEKEND_PREVIEW === '1'
const { snapshot, weekStart, nextWeek, trades, nextTrades, csv } = createAssistantWeekendFixture()
snapshot.trades = [...trades, ...nextTrades]
const manualContent = '<p>本人复盘：确认信号出现以后才下单。</p>'
snapshot.weeklyReviews = [{ ...snapshot.weeklyReviews[0], weekStart,
  contentHtml: candidate ? manualContent : '', commitmentText: '', commitmentCriteria: '', emotionScore: 4, highlightTradeIds: [], mistakeTradeIds: [], followUpTradeIds: [] }]
const action = '补齐每笔已平仓交易的复盘正文'
const criteria = '本周无缺少复盘正文的平仓交易'
const paragraphs = [
  'OANDA 合并账单已匹配 100 笔，已保存修正 3 笔，0 项仍待核实。',
  'Atlas 本周平仓 100 笔，已复盘 0 笔，错过机会 0 条。',
  '按 Atlas 统计口径，100 笔纳入 USD 净盈亏，合计 +$800。',
]
const runs = []
let retainedWindow
try {
  for (let sample = 0; sample < (candidate ? 4 : 3); sample++) {
    const library = join(root, 'library-' + sample)
    const userData = join(root, 'profile-' + sample)
    await mkdir(library)
    const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '', TZ: 'Asia/Shanghai' }
    delete env.ELECTRON_RUN_AS_NODE
    const app = await electron.launch({
      executablePath,
      args: [...(executable ? [] : ['.']), '--user-data-dir=' + userData], env,
    })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10000)
      const main = await app.evaluate(({ app }) => ({ userData: app.getPath('userData'), identity: globalThis.__ATLAS_BUILD_IDENTITY__ }))
      assert.equal(main.userData, userData)
      const runtime = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, appPath: app.getAppPath() }))
      assert.equal(runtime.packaged, Boolean(executable))
      const expectedPath = executable ? join(dirname(dirname(executablePath)), 'Resources', 'app.asar') : process.cwd()
      assert.equal(runtime.appPath, expectedPath)
      await page.waitForFunction(() => window.__ATLAS_BUILD_IDENTITY__ && window.journalBridge?.isElectron)
      const renderer = await page.evaluate(() => window.__ATLAS_BUILD_IDENTITY__)
      for (const identity of [main.identity, renderer]) {
        assert.equal(identity.commit, commit)
        assert.equal(identity.dirty, dirty)
      }
      assert.equal(await page.evaluate(async ({ library, snapshot }) => {
        const bridge = window.journalBridge
        const created = await bridge.createNewLibrary(library)
        if (!created.ok) throw new Error(created.error)
        await bridge.storageOpen()
        await bridge.loadSnapshot()
        if (!await bridge.commitImport(snapshot, [], { pruneUnreferenced: true })) throw new Error('Unable to seed isolated library')
        return bridge.getLibraryPath()
      }, { library, snapshot }), library)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.getByText('桌面视觉样本', { exact: true }).first().waitFor()
      await page.evaluate(({ weekStart, reviewId }) => {
        location.hash = '#/weekly-review?week=' + weekStart + '&review=' + encodeURIComponent(reviewId)
      }, { weekStart, reviewId: snapshot.weeklyReviews[0].id })
      await page.getByText('2026年 · 8月10日 – 16日', { exact: true }).waitFor()
      const editor = page.locator('[contenteditable][aria-label=周复盘正文]')
      await editor.waitFor()
      const reconcile = page.getByRole('dialog', { name: closeoutPath ? '本周收尾' : '核对券商账单' })
      const draft = page.getByRole('dialog', { name: '预览对账摘要' })
      const timings = {}
      let operations = 0
      const step = async fn => { await fn(); operations++ }
      const started = performance.now()
      if (closeoutPath === 'assistant') {
        await step(() => page.getByRole('button', { name: '复盘助手', exact:true }).click())
        await step(() => page.getByRole('button', { name: '本周收尾', exact:true }).click())
      } else {
        await step(() => page.getByRole('button', { name: closeoutPath ? '对账并收尾' : '核对券商账单', exact:true }).click())
      }
      await step(() => reconcile.locator('input[type=file]').setInputFiles({
        name: '隔离周末对账.csv', mimeType: 'text/csv', buffer: Buffer.from(csv),
      }))
      await reconcile.getByText('查看 97 笔已对上的交易', { exact: true }).waitFor()
      assert.equal(await reconcile.locator('.weekly-reconcile-row').count(), 3)
      if (closeoutPath) {
        const adopt = reconcile.getByRole('button', {name:/采用下周行动建议/})
        assert.equal(await adopt.getAttribute('aria-pressed'), 'false')
        await step(() => adopt.click())
        if (sample === 3) {
          await page.screenshot({path:join(output,'closeout-desktop.png'),animations:'disabled'})
          await app.evaluate(({BrowserWindow}) => { const win = BrowserWindow.getAllWindows()[0]; win.setSize(...win.getMinimumSize()) })
          await adopt.scrollIntoViewIfNeeded()
          assert(await adopt.isVisible())
          const geometry = await reconcile.evaluate(el => {
            const body = el.querySelector('.modal-shell-body')
            const footer = el.querySelector('.modal-shell-footer').getBoundingClientRect()
            return {width:innerWidth, overflow:body.scrollWidth > body.clientWidth + 1, footerVisible:footer.bottom <= innerHeight + 1}
          })
          assert(!geometry.overflow && geometry.footerVisible, JSON.stringify(geometry))
          await page.screenshot({path:join(output,'closeout-narrow.png'),animations:'disabled'})
          const row = reconcile.locator('.weekly-reconcile-row').last()
          await row.getByRole('combobox').click()
          await page.getByRole('option', {name:'暂不处理', exact:true}).click()
        }
        await step(() => reconcile.getByRole('button', {name:'保存本周收尾', exact:true}).click())
        await reconcile.waitFor({state:'hidden'})
        timings.reconciled = performance.now() - started
        const panel = page.getByRole('button', {name:'关闭复盘助手',exact:true})
        if (await panel.isVisible()) await step(() => panel.click())
      } else {
        await step(() => reconcile.getByRole('button', { name: '保存 3 笔核对结果', exact: true }).click())
        await reconcile.getByText('已保存 3 笔核对结果', { exact: true }).waitFor()
        timings.reconciled = performance.now() - started
        if (candidate) {
          await step(() => reconcile.getByRole('button', { name: '预览对账摘要', exact: true }).click())
          await draft.getByText('100 笔', { exact: true }).waitFor()
          await draft.getByText('3 笔', { exact: true }).waitFor()
          const adopt = draft.getByRole('button', { name: '同时采用下周行动建议' })
          assert.equal(await adopt.getAttribute('aria-pressed'), 'false')
          if (sample === 3) {
            await page.screenshot({ path: join(output, 'desktop-draft.png'), animations: 'disabled' })
            const originalSize = await app.evaluate(({ BrowserWindow }) => {
              const window = BrowserWindow.getAllWindows()[0]
              const size = window.getSize()
              window.setSize(...window.getMinimumSize())
              return size
            })
            await page.waitForFunction(width => innerWidth < width, originalSize[0])
            const geometry = await draft.evaluate(element => {
              const body = element.querySelector('.modal-shell-body')
              const footer = element.querySelector('.modal-shell-footer')
              return { viewport: [innerWidth, innerHeight, devicePixelRatio],
                horizontalOverflow: body.scrollWidth > body.clientWidth + 1,
                footerVisible: footer.getBoundingClientRect().bottom <= innerHeight }
            })
            assert(!geometry.horizontalOverflow && geometry.footerVisible, JSON.stringify(geometry))
            await page.screenshot({ path: join(output, 'desktop-draft-narrow.png'), animations: 'disabled' })
            await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), originalSize)
          }
          if (sample !== 3) await step(() => adopt.click())
          await step(() => draft.getByRole('button', { name: '保存对账摘要', exact: true }).click())
          await draft.waitFor({ state: 'hidden' })
          await editor.getByText('本人复盘：确认信号出现以后才下单。', { exact: true }).waitFor()
          await page.getByRole('region', { name: '对账摘要' }).getByText('100 笔', { exact: true }).waitFor()
          if (sample === 3) {
            assert.equal(await page.getByRole('textbox', { name: '要做的一件事' }).inputValue(), '')
            const beforeAdoption = await page.evaluate(async week => (await window.journalBridge.loadSnapshot())
              .weeklyReviews.find(review => review.weekStart === week), weekStart)
            assert.equal(beforeAdoption.commitmentText, '')
            assert.equal(beforeAdoption.contentHtml, manualContent)
            await page.getByRole('textbox', { name: '要做的一件事' }).fill(action)
            await page.getByRole('textbox', { name: '验收标准', exact: true }).fill(criteria)
          }
        } else {
          await step(() => reconcile.locator('.modal-shell-footer').getByRole('button', { name: '关闭', exact: true }).click())
          await step(() => editor.fill(['券商账单与本周执行', ...paragraphs].join('\n')))
          await step(() => page.getByRole('textbox', { name: '要做的一件事' }).fill(action))
          await step(() => page.getByRole('textbox', { name: '验收标准', exact: true }).fill(criteria))
        }
      }
      const complete = page.getByRole('button', { name: '完成本周复盘', exact: true })
      await step(() => complete.click())
      await page.getByRole('button', { name: '重新打开', exact: true }).waitFor()
      timings.completed = performance.now() - started
      await step(() => page.getByRole('button', { name: '下一条复盘' }).click())
      await page.getByText('2026年 · 8月17日 – 23日', { exact: true }).waitFor()
      await step(() => page.getByText('上次行动', { exact: true }).click())
      if (candidate) {
        await page.getByText('已检查 10 笔平仓交易，1 笔缺少复盘正文。', { exact: true }).waitFor()
        assert.equal(await page.evaluate(async week => (await window.journalBridge.loadSnapshot())
          .weeklyReviews.find(review => review.weekStart === week)?.previousCommitmentResult ?? null, nextWeek), null)
        if (sample === 3) {
          await page.getByText('查看缺少正文的交易', { exact: true }).click()
          const evidence = page.getByRole('link', { name: /TRD-8201/ })
          assert.match(await evidence.getAttribute('href'), /TRD-8201$/)
          await evidence.scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(output, 'desktop-acceptance.png'), animations: 'disabled' })
        }
        await step(() => page.getByRole('button', { name: '采用验收建议' }).click())
      } else {
        await step(() => page.getByRole('combobox', { name: '上次行动验收' }).click())
        await step(() => page.getByRole('option', { name: '部分做到' }).click())
        await step(() => page.getByRole('combobox', { name: '关联验收证据' }).click())
        await step(() => page.getByRole('option', { name: /TRD-8201/ }).click())
      }
      await page.getByRole('link', { name: /TRD-8201/ }).waitFor()
      await page.waitForFunction(async ({ weekStart, nextWeek, action, criteria, paragraphs, candidate, manualContent, partial }) => {
        const saved = await window.journalBridge.loadSnapshot()
        const previous = saved.weeklyReviews.find(review => review.weekStart === weekStart)
        const next = saved.weeklyReviews.find(review => review.weekStart === nextWeek)
        return previous?.status === 'completed' && previous.commitmentText === action && previous.commitmentCriteria === criteria &&
          (candidate ? previous.contentHtml === manualContent && previous.executionScore === 4 && previous.riskScore === 3 &&
            previous.emotionScore === 4 && previous.reconciliationSummary?.matched === (partial ? 99 : 100) &&
            previous.reconciliationSummary?.saved === (partial ? 2 : 3) && previous.reconciliationSummary?.pending === (partial ? 1 : 0)
            : paragraphs.every(text => previous.contentHtml.includes(text))) &&
          next?.previousCommitmentResult === 'partial' &&
          next.previousCommitment.evidence.length === 1 && next.previousCommitment.evidence[0].id === 'next-1' &&
          saved.trades.filter(trade => trade.id.startsWith('benchmark-') && trade.settlement.executions[0].attachedStopPrice === 1.11).length === (partial ? 99 : 100)
      }, { weekStart, nextWeek, action, criteria, paragraphs, candidate, manualContent, partial:Boolean(closeoutPath && sample === 3) }, { polling: 50 })
      timings.verified = performance.now() - started
      if (sample < 3) {
        runs.push({ operations, timings, viewport: await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]) })
        console.log(JSON.stringify({ variant, sample, ...runs.at(-1) }))
      }
      if (keepOpen && sample === 3) {
        await app.evaluate(({ app, BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].show()
          app.focus({ steal: true })
        })
        retainedWindow = app
        console.log(JSON.stringify({ isolatedLibrary: library, isolatedProfile: userData }))
      }
    } catch (error) {
      const page = app.windows()[0]
      if (page) {
        await page.screenshot({ path: join(output, variant + '-error.png') }).catch(() => {})
        console.error(await page.locator('body').innerText({ timeout: 1000 }).then(text => text.slice(-2200)).catch(() => 'unavailable'))
      }
      throw error
    } finally {
      if (app !== retainedWindow) await app.close()
    }
  }
  const report = { variant, closeoutPath, revision: commit, packaged: Boolean(executable), runs, timed: 'Automated desktop interaction through durable readback. No human reading or typing time.' }
  await writeFile(join(output, 'desktop-' + variant + '.json'), JSON.stringify(report, null, 2) + '\n')
  if (retainedWindow) await new Promise(resolve => retainedWindow.on('close', resolve))
} finally {
  await rm(root, { recursive: true, force: true })
}
