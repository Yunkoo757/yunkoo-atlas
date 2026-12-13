import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import { createShowcaseSnapshot, createShowcaseAssets, journalChartId, noteTitle, reviewWeek } from './showcase-fixture.mjs'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const output = join(root, 'atlas-docs-site/assets/product/showcase')
const size = { width: 1440, height: 960, scale: 3 }
const screens = [
  ['journal', '/list', '.trade-list [data-trade-id="showcase-live-0"]'],
  ['cases', '/review-cases', '.trade-list [data-trade-id="showcase-case-0"]'],
  ['board', '/review-cases/board', '.board-scroll [data-trade-id="showcase-case-0"]'],
  ['detail', '/trade/showcase-live-0', '.trade-detail-layout img[alt="BTCUSDT 15 分钟回踩示例图"]'],
  ['notes', '/notes/showcase-note-0', '.quick-notes-list-item.is-active'],
  ['stats', '/dashboard?range=all', '.db-performance .db-card-value'],
  ['period', '/weekly-review?week=' + reviewWeek, '.wr-shell .wr-content'],
  ['random', '/review-session', '.review-session-start'],
]

const snapshot = createShowcaseSnapshot()
mkdirSync(join(root, 'test-results'), { recursive: true })
const isolation = realpathSync(mkdtempSync(join(root, 'test-results/website-showcase-')))
const library = join(isolation, 'library')
const profile = join(isolation, 'profile')
const staging = join(isolation, 'capture')
mkdirSync(staging)
const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '' }
for (const key of ['ELECTRON_RUN_AS_NODE', 'TRADER_ATLAS_FORCED_KILL_MODE', 'TRADER_ATLAS_QA']) delete env[key]
console.log('本轮官网隔离样例', isolation)

const app = await electron.launch({
  executablePath: require('electron'), cwd: root, env,
  args: ['.', '--user-data-dir=' + profile, '--force-device-scale-factor=' + size.scale],
})
const captures = []
try {
  const page = await app.firstWindow({ timeout: 30000 })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const host = await app.evaluate(({ app }) => ({
    profile: app.getPath('userData'), library: process.env.TRADER_ATLAS_LIBRARY, version: app.getVersion(),
    build: globalThis.__ATLAS_BUILD_IDENTITY__, electron: process.versions.electron, platform: process.platform,
  }))
  assert.equal(realpathSync(host.profile), profile)
  assert.equal(host.library, library)
  await page.waitForFunction(() => window.journalBridge && window.__ATLAS_BUILD_IDENTITY__)
  assert.deepEqual(host.build, await page.evaluate(() => window.__ATLAS_BUILD_IDENTITY__))
  assert.equal(host.build.commit, head, '请先用 pnpm build:app 构建当前版本')
  const initial = await page.evaluate(() => window.journalBridge.getLibraryStatus())
  assert.equal(resolve(initial.configuredPath), library)
  assert.equal(initial.kind, 'unavailable')

  mkdirSync(library)
  const created = await page.evaluate(path => window.journalBridge.createNewLibrary(path), library)
  assert.ok(created.ok, created.error)
  assert.equal(realpathSync(await page.evaluate(() => window.journalBridge.getLibraryPath())), library)
  // 新资料库激活后建立写入会话，再导入演示记录和附件。只在这个全新的隔离库执行。
  const assets = await page.evaluate(createShowcaseAssets, journalChartId)
  writeFileSync(join(staging, 'btc-retest.png'), Buffer.from(assets[0].data, 'base64'))
  const imported = await page.evaluate(async ({ snapshot, assets }) => {
    const bridge = window.journalBridge
    await bridge.storageOpen()
    await bridge.loadSnapshot()
    return bridge.commitImport(snapshot, assets, { pruneUnreferenced: true })
  }, { snapshot, assets })
  assert.ok(imported, '演示资料库导入失败')
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) win.unmaximize()
    win.setContentSize(size.width, size.height)
  }, size)
  await page.reload()
  const avatar = page.locator('.sb-ws img[alt="Yunkoo"]')
  await avatar.waitFor()
  assert.equal(await avatar.getAttribute('src'), snapshot.profile.customAvatarDataUrl)
  assert.equal(await page.locator('.sb-ws-name').innerText(), 'Yunkoo')
  assert.equal(realpathSync(await page.evaluate(() => window.journalBridge.getLibraryPath())), library)

  for (const [key, path, selector] of screens) {
    await page.evaluate(path => { location.hash = '#' + path }, path)
    await page.locator(selector).first().waitFor()
    if (key === 'notes') {
      await page.locator('.quick-notes-list-item.is-active').filter({ hasText: noteTitle }).waitFor()
      await page.locator('.quick-notes-editor-body').getByText('周五做对了什么？').waitFor()
    }
    if (key === 'period') await page.getByText('这周最值得留下的两笔交易').waitFor()
    if (key === 'random') {
      await page.getByRole('button', { name: /开始复盘，近期多看/ }).click()
      await page.locator('.review-session-gallery-slot.is-ready img').waitFor()
      await page.locator('.review-session-assessment').waitFor()
    }
    if (key === 'stats') await page.locator('.db-strats').getByText('趋势延续').waitFor()
    await page.mouse.move(4, 300)
    const actualSize = await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].filter(image => image.getClientRects().length).map(image => image.decode()))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return { width: innerWidth, height: innerHeight, scale: devicePixelRatio }
    })
    assert.deepEqual(actualSize, size)
    assert.equal((await page.evaluate(() => location.hash)).split('?')[0], '#' + path.split('?')[0])
    // 等待图表入场、悬停反馈和滚动条淡出，避免把中间帧写进官网。
    await page.waitForTimeout(950)
    const png = await page.screenshot({ path: join(staging, key + '.png'), scale: 'device', animations: 'disabled' })
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
    assert.equal(width, size.width * size.scale)
    assert.equal(height, size.height * size.scale)
    captures.push({ key, path, width, height, sha256: createHash('sha256').update(png).digest('hex') })
    console.log(key, width, height)
  }
  assert.deepEqual(errors, [])
  const manifest = {
    capturedAt: new Date().toISOString(), source: 'Trader Atlas Electron · Yunkoo 隔离示例资料库',
    version: host.version, build: host.build, electron: host.electron, platform: host.platform, viewport: size, captures,
  }
  writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
} finally {
  await app.close()
}

// 任一页面校验失败都保留原先整组截图。
mkdirSync(output, { recursive: true })
copyFileSync(join(staging, 'btc-retest.png'), join(root, 'atlas-website/assets/btc-retest.png'))
for (const file of [...captures.map(({ key }) => key + '.png'), 'manifest.json']) {
  copyFileSync(join(staging, file), join(output, file))
}
console.log('官网实拍完成', output)
