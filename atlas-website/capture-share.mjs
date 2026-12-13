// 与页面复用组合标志、双色标题和实拍日志，直接渲染社交卡片。
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const base = new URL('./', import.meta.url)
const asset = name => new URL(name, base).href
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
  await page.goto(asset('assets/'))
  const markup = readFileSync(new URL('index.html', base), 'utf8')
  const title = markup.match(/<h1 id="headline">([\s\S]+?)<\/h1>/)[1]
  await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <link rel="stylesheet" href="${asset('../atlas-docs-site/styles/tokens.css')}">
    <link rel="stylesheet" href="${asset('../atlas-docs-site/styles/brand.css')}">
    <style>
      body { margin:0; background:radial-gradient(ellipse at 15% 18%,var(--accent-bg),transparent 45%),
          radial-gradient(ellipse at 90% 45%,var(--accent-bg),transparent 45%),var(--atlas-bg);
        color:var(--atlas-text); text-align:center; font-family:var(--atlas-font); overflow:hidden }
      .brand {width:196px; margin:36px auto 18px}
      h1 {font-weight:550; font-size:60px; line-height:1.28; letter-spacing:-.04em; padding-left:.5em; margin:0}
      .focus-line {color:var(--atlas-accent);display:inline-flex;gap:.13em}
      p {font-size:20px; color:var(--atlas-body); margin:14px 0 38px}
      .app {width:1056px; border:1px solid #535761; box-shadow:0 0 0 7px #dce0ff0d,0 10px 80px #687faa20; border-radius:14px}
    </style>
    <img class="brand" src="${asset('../atlas-docs-site/assets/precession.svg')}" alt="Trader Atlas">
    <h1>${title}</h1><p>本地交易日志与复盘工作台</p>
    <img class="app" src="${asset('../atlas-docs-site/assets/product/showcase/journal.png')}" alt="交易日志">
  </html>`)
  await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())))
  await page.screenshot({path: fileURLToPath(new URL('assets/atlas-share.png', base))})
} finally { await browser.close() }
