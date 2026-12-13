import assert from 'node:assert/strict'
import { _electron as electron } from 'playwright'
import { createRequire } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { readFileSync, realpathSync } from 'node:fs'
import { noteTitle } from './showcase-fixture.mjs'

const require = createRequire(import.meta.url)
const root = realpathSync(resolve(process.argv[2] || ''))
const allowed = realpathSync('test-results')
assert.match(relative(allowed, root), /^website-showcase-[a-z0-9_-]+$/i, '必须指定演示库目录')
const library = join(root, 'library')
const profile = join(root, 'profile')
assert.equal(realpathSync(library), library)
assert.equal(realpathSync(profile), profile)
// 已保存的配置优先于环境变量。启动前核对，避免把切换过资料库的旧窗口当成演示库。
const config = JSON.parse(readFileSync(join(profile, 'library-config.json'), 'utf8'))
assert.equal(realpathSync(config.libraryPath), library)
const env = { ...process.env, TRADER_ATLAS_LIBRARY: library, VITE_DEV_SERVER_URL: '' }
for (const key of ['ELECTRON_RUN_AS_NODE', 'TRADER_ATLAS_FORCED_KILL_MODE', 'TRADER_ATLAS_QA']) delete env[key]
const app = await electron.launch({
  executablePath: require('electron'), args: ['.', '--user-data-dir=' + profile], cwd: resolve('.'), env,
})
try {
  const page = await app.firstWindow()
  assert.equal(realpathSync(await app.evaluate(({ app }) => app.getPath('userData'))), profile)
  await page.waitForFunction(() => !!window.journalBridge)
  assert.equal(realpathSync(await page.evaluate(() => window.journalBridge.getLibraryPath())), library)
  await page.evaluate(() => { location.hash = '#/notes/showcase-note-0' })
  await page.locator('.quick-notes-list-item.is-active').filter({ hasText: noteTitle }).waitFor()
  console.log('已打开 Yunkoo 隔离演示库的随记页', root)
  await new Promise(resolve => app.once('close', resolve))
} catch (error) {
  await app.close()
  throw error
}
