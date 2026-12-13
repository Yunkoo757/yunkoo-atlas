import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { lessons } from '../atlas-docs-site/content.js'

const base = process.env.ATLAS_WEBSITE_BASE_URL || 'http://127.0.0.1:4175'
const out = 'test-results/website-polish'
const report = []
const errors = []
const api = 'https://api.github.com/repos/Yunkoo757/yunkoo-atlas/releases/latest'
const download = 'https://github.com/Yunkoo757/yunkoo-atlas/releases/download/'
const suffixes = ['win-x64.exe', 'mac-arm64.dmg', 'mac-x64.dmg']
const installer = (version, suffix) => download + 'v' + version + '/Trader-Atlas-' + version + '-' + suffix
mkdirSync(out, { recursive: true })

async function verifyStage(page) {
  const q = selector => page.locator('#hero-stage ' + selector)
  const click = selector => q(selector).click()
  const count = async n => assert.equal(await q('[data-record]:visible').count(), n)
  const avatar = q('.st-profile img')
  assert.equal(await q('.st-profile strong').innerText(), 'Yunkoo')
  assert.deepEqual(await avatar.evaluate(async img => {
    await img.decode()
    return [img.naturalWidth, img.naturalHeight, img.clientWidth, img.clientHeight]
  }), [128, 128, 28, 28])
  const response = await page.request.get(await avatar.evaluate(img => img.currentSrc))
  assert.deepEqual(await response.body(), readFileSync(new URL('../atlas-docs-site/assets/yunkoo.jpg', import.meta.url)))
  await count(60)
  await click('[data-filter=loss]')
  await count(23)
  await click('[data-record="1"]')
  assert.match(await q('.st-heading').textContent(), /XAUUSD/)
  const detail = page.url()
  await page.keyboard.press('Escape')
  await count(23)
  assert.ok(await q('[data-record="1"]').evaluate(el => el === document.activeElement))
  await click('[data-filter=all]')
  await click('[data-month-group="12"] .st-group')
  await click('[data-record="31"]')
  await click('[data-history="-1"]')
  assert.equal(await q('[data-month-group="12"] .st-group').getAttribute('aria-expanded'), 'false')
  assert.ok(await q('[data-record="31"]').evaluate(el => el === document.activeElement &&
    el.getBoundingClientRect().bottom <= el.closest('.st-records').getBoundingClientRect().bottom + 1))
  await click('[data-history="1"]')
  await page.keyboard.press('Escape')
  await count(33)
  await click('[data-layout=board]')
  await count(60)
  await click('[data-stage=cases]')
  await count(17)
  await click('[data-filter=cases-focus]')
  await count(4)
  await click('.st-search')
  await q('input[type=search]').fill('no-such-symbol')
  await count(0)
  await click('[data-clear]')
  await click('[data-record="0"]')
  await page.waitForFunction(() => document.querySelector('.st-first img').naturalWidth === 2400)
  await click('[data-return]')
  await click('[data-stage=notes]')
  await click('[data-note="2"]')
  assert.match(await q('.st-note-index [aria-pressed=true]').innerText(), /两次提前/)
  await click('[data-stage=random]')
  const before = await q('.st-context').textContent()
  await click('[data-next]')
  assert.notEqual(await q('.st-context').textContent(), before)
  await click('[data-stage=random]')
  await click('[data-return]')
  assert.ok(await q('[data-view=notes]').isVisible())
  await click('[data-stage=stats]')
  await click('[data-stage-open=period]')
  assert.ok(await q('[data-stage=period]').evaluate(el => el === document.activeElement))
  await page.goto(detail.split('#')[0] + '#hero-stage')
  assert.match(await q('.st-heading').textContent(), /XAUUSD/)
  await page.locator('#hero-stage').focus()
  await page.keyboard.press('Escape')
  await count(60)
}

async function verifyHome(page, width) {
  await page.goto(base + '/')
  assert.equal(await page.locator('h1').count(), 1)
  await verifyStage(page)
  const cards = page.locator('#feature-rail article')
  assert.equal(await cards.count(), 9)
  assert.ok(await cards.evaluateAll(items => items.every(e => e.scrollHeight <= e.clientHeight + 2)))
  const rail = page.locator('#feature-rail')
  await rail.press('End')
  await page.waitForFunction(() => document.querySelector('[data-rail="1"]').disabled)
  await rail.press('Home')
  await page.waitForFunction(() => document.querySelector('[data-rail="-1"]').disabled)
  const links = await page.locator('a[href^="/guide/?lesson="]').evaluateAll(items => items.map(e => e.href))
  for (const href of links) assert.ok(lessons.some(lesson => lesson.id === new URL(href).searchParams.get('lesson')), href)
  const tabs = page.getByRole('tab')
  assert.equal(await tabs.count(), 7)
  let height
  for (const tab of await tabs.all()) {
    await tab.click()
    const view = await tab.getAttribute('data-tab')
    const shot = page.locator('#preview-demo')
    await shot.scrollIntoViewIfNeeded()
    const dimensions = await shot.locator('img').evaluate(async img => {
      await img.decode()
      return [new URL(img.src).pathname.split('/').pop(), img.naturalWidth, img.naturalHeight]
    })
    assert.deepEqual(dimensions, [view + '.png', 4320, 2880])
    const lesson = await tab.getAttribute('data-lesson')
    assert.ok(lessons.some(item => item.id === lesson))
    assert.equal(await page.locator('#preview-guide').getAttribute('href'), '/guide/?lesson=' + lesson)
    const measured = await shot.evaluate(el => ({ h: el.clientHeight, w: el.clientWidth }))
    assert.equal(measured.h, height ?? measured.h)
    height = measured.h
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    report.push({ width, view, lesson, ...measured })
  }
  await tabs.last().press('Home')
  assert.equal(await tabs.first().getAttribute('aria-selected'), 'true')
  await tabs.first().press('End')
  assert.equal(await tabs.last().getAttribute('aria-selected'), 'true')
  await page.locator('#preview-demo img').evaluate(img => img.decode())
  await page.screenshot({ path: out + '/gallery-' + width + '.png' })
  await page.locator('.answers summary').first().click()
  assert.equal(await page.locator('.answers details[open]').count(), 1)
  await page.locator('#preview-guide').click()
  await page.getByRole('button', { name: /开始练习/ }).click()
  await page.screenshot({ path: out + '/learning-' + width + '.png' })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.keyboard.press('Control+k')
  const search = page.getByRole('searchbox', { name: '搜索关键词' })
  const input = await search.elementHandle()
  await search.fill('置顶')
  assert.equal(await page.locator('[data-search-result]').getAttribute('data-search-result'), 'quick-notes')
  assert.ok(await input.evaluate(el => el.isConnected && document.activeElement === el))
  await search.fill('没有这个章节')
  await page.locator('.empty-result').waitFor()
  await page.keyboard.press('Escape')
}

async function verifyDownloads(page) {
  const next = '99.0.0'
  const files = [...suffixes, 'win-x64.exe.blockmap', 'mac-arm64.zip', 'mac-x64.zip'].map(s => 'Trader-Atlas-' + next + '-' + s)
  const assets = [...files, 'latest.yml'].map(name => ({
    name, state: 'uploaded', size: 1024, browser_download_url: download + 'v' + next + '/' + name,
  }))
  const release = { tag_name: 'v' + next, assets }
  const initial = await page.locator('#release-version').innerText()
  for (const candidate of [null, { ...release, assets: assets.slice(0, 3) }, { ...release, prerelease: true }, release]) {
    await page.route(api, route => candidate ? route.fulfill({ json: candidate }) : route.fulfill({ status: 503 }), { times: 1 })
    const loaded = page.waitForResponse(api)
    await page.goto(base + '/?test=' + (candidate?.assets.length ?? 0) + (candidate?.prerelease ? 'rc' : '') + '#download')
    await loaded
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const version = candidate === release ? release.tag_name : initial
    assert.equal(await page.locator('#release-version').innerText(), version)
    const links = await page.locator('[data-installer]').evaluateAll(items => items.map(item => item.href))
    assert.deepEqual(links, suffixes.map(s => installer(version.slice(1), s)))
  }
}

const browser = await chromium.launch()
try {
  for (const width of [1440, 1100]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
    page.setDefaultTimeout(6000)
    page.on('pageerror', error => errors.push(error.message))
    await page.route(api, route => route.fulfill({ status: 503 }))
    if (width === 1440) {
      await page.goto(base + '/')
      await verifyDownloads(page)
    }
    await verifyHome(page, width)
    await page.close()
  }
  assert.deepEqual(errors, [])
  writeFileSync(out + '/report.json', JSON.stringify(report, null, 2) + '\n')
  console.log('PASS: profile, stage, keyboard, gallery, guide, FAQ and all three installer links across four release states.')
} finally {
  await browser.close()
}
