/**
 * Generate Electron / favicon / NSIS installer assets from the checked-in product icon SVG master.
 * Usage: node scripts/generate-app-icon.mjs
 *
 * NSIS 侧栏/顶栏按逻辑尺寸的 2× 出图。MUI 使用 GDI LoadImage 缩放位图，
 * 2× 在 Windows 常见 100%–200% DPI 下更接近目标控件尺寸，减少非整数下采样锯齿。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const svgPath = path.join(root, 'build/icon.svg')
const traySvgPath = path.join(root, 'build/trayTemplate.svg')
const buildDir = path.join(root, 'build')
const publicDir = path.join(root, 'public')

const BRAND = {
  bg: '#101012',
  accent: '#B8B9BC',
  ink: '#F2F1ED',
  mute: '#A7A7AA',
}

/** NSIS MUI 逻辑尺寸；实际 BMP 按 SCALE 输出。 */
const SIDEBAR_LOGIC = { w: 164, h: 314 }
const HEADER_LOGIC = { w: 150, h: 57 }
const NSIS_BMP_SCALE = 2

/** Pack PNG buffers into a multi-size .ico (PNG-in-ICO, Vista+) */
function pngsToIco(pngBuffers) {
  const count = pngBuffers.length
  const headerSize = 6 + count * 16
  let offset = headerSize
  const entries = []
  for (const buf of pngBuffers) {
    const meta = readPngSize(buf)
    entries.push({ buf, width: meta.width, height: meta.height, offset, size: buf.length })
    offset += buf.length
  }
  const out = Buffer.alloc(offset)
  out.writeUInt16LE(0, 0)
  out.writeUInt16LE(1, 2)
  out.writeUInt16LE(count, 4)
  let entryAt = 6
  for (const e of entries) {
    out.writeUInt8(e.width >= 256 ? 0 : e.width, entryAt)
    out.writeUInt8(e.height >= 256 ? 0 : e.height, entryAt + 1)
    out.writeUInt8(0, entryAt + 2)
    out.writeUInt8(0, entryAt + 3)
    out.writeUInt16LE(1, entryAt + 4)
    out.writeUInt16LE(32, entryAt + 6)
    out.writeUInt32LE(e.size, entryAt + 8)
    out.writeUInt32LE(e.offset, entryAt + 12)
    e.buf.copy(out, e.offset)
    entryAt += 16
  }
  return out
}

function readPngSize(buf) {
  if (buf[0] !== 0x89 || buf[1] !== 0x50) throw new Error('Not a PNG')
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

function renderIconPng(svg, size) {
  return sharp(svg, { density: 144 }).resize(size, size).png().toBuffer()
}

/** NSIS 需要 24-bit BMP；从 RGBA raw 编码（无 alpha）。 */
function encodeBmp24(width, height, rgba) {
  const rowStride = Math.ceil((width * 3) / 4) * 4
  const pixelBytes = rowStride * height
  const fileSize = 54 + pixelBytes
  const out = Buffer.alloc(fileSize)

  out.write('BM', 0)
  out.writeUInt32LE(fileSize, 2)
  out.writeUInt32LE(0, 6)
  out.writeUInt32LE(54, 10)

  out.writeUInt32LE(40, 14)
  out.writeInt32LE(width, 18)
  out.writeInt32LE(height, 22)
  out.writeUInt16LE(1, 26)
  out.writeUInt16LE(24, 28)
  out.writeUInt32LE(0, 30)
  out.writeUInt32LE(pixelBytes, 34)
  out.writeInt32LE(2835, 38)
  out.writeInt32LE(2835, 42)
  out.writeUInt32LE(0, 46)
  out.writeUInt32LE(0, 50)

  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y
    const destRow = 54 + y * rowStride
    for (let x = 0; x < width; x++) {
      const src = (srcY * width + x) * 4
      const dest = destRow + x * 3
      out[dest] = rgba[src + 2]
      out[dest + 1] = rgba[src + 1]
      out[dest + 2] = rgba[src]
    }
  }
  return out
}

async function pngToBmp24(pngBuffer) {
  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return encodeBmp24(info.width, info.height, data)
}

async function buildInstallerSidebar(iconPng) {
  const w = SIDEBAR_LOGIC.w * NSIS_BMP_SCALE
  const h = SIDEBAR_LOGIC.h * NSIS_BMP_SCALE
  const mark = 96 * NSIS_BMP_SCALE
  const markTop = 78 * NSIS_BMP_SCALE
  const markLeft = Math.round((w - mark) / 2)

  const markPng = await sharp(iconPng)
    .resize(mark, mark, { kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer()

  const caption = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="glow" x1="${w / 2}" y1="${40 * NSIS_BMP_SCALE}" x2="${w / 2}" y2="${220 * NSIS_BMP_SCALE}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${BRAND.accent}" stop-opacity="0.1"/>
      <stop offset="1" stop-color="${BRAND.bg}" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="${BRAND.bg}"/>
  <rect width="${w}" height="${h}" fill="url(#glow)"/>
  <text x="${w / 2}" y="${212 * NSIS_BMP_SCALE}" text-anchor="middle" fill="${BRAND.ink}"
    font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="${15 * NSIS_BMP_SCALE}" font-weight="600">Trader Atlas</text>
  <text x="${w / 2}" y="${234 * NSIS_BMP_SCALE}" text-anchor="middle" fill="${BRAND.mute}"
    font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="${10 * NSIS_BMP_SCALE}">交易工作台</text>
  <rect x="${62 * NSIS_BMP_SCALE}" y="${258 * NSIS_BMP_SCALE}" width="${40 * NSIS_BMP_SCALE}" height="${2 * NSIS_BMP_SCALE}" rx="${NSIS_BMP_SCALE}" fill="${BRAND.accent}"/>
</svg>`)

  const composed = await sharp(caption)
    .composite([{ input: markPng, top: markTop, left: markLeft }])
    .png()
    .toBuffer()
  return pngToBmp24(composed)
}

async function buildInstallerHeader(iconPng) {
  const w = HEADER_LOGIC.w * NSIS_BMP_SCALE
  const h = HEADER_LOGIC.h * NSIS_BMP_SCALE
  const mark = 36 * NSIS_BMP_SCALE
  const markTop = Math.round((h - mark) / 2)
  const markLeft = 10 * NSIS_BMP_SCALE

  const markPng = await sharp(iconPng)
    .resize(mark, mark, { kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer()

  const caption = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <rect width="${w}" height="${h}" fill="${BRAND.bg}"/>
  <text x="${56 * NSIS_BMP_SCALE}" y="${27 * NSIS_BMP_SCALE}" fill="${BRAND.ink}"
    font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="${13 * NSIS_BMP_SCALE}" font-weight="600">Trader Atlas</text>
  <text x="${56 * NSIS_BMP_SCALE}" y="${43 * NSIS_BMP_SCALE}" fill="${BRAND.mute}"
    font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="${9 * NSIS_BMP_SCALE}">安装向导</text>
</svg>`)

  const composed = await sharp(caption)
    .composite([{ input: markPng, top: markTop, left: markLeft }])
    .png()
    .toBuffer()
  return pngToBmp24(composed)
}

async function main() {
  if (!fs.existsSync(svgPath)) throw new Error(`Missing selected Logo master ${svgPath}`)
  fs.mkdirSync(buildDir, { recursive: true })
  fs.mkdirSync(publicDir, { recursive: true })

  const svg = fs.readFileSync(svgPath)
  // Sharp 按母版尺寸栅格化后再缩放，不能靠 SVG 媒体查询选择小图形。
  const compactSvg = Buffer.from(svg.toString('utf8').replace('</svg>',
    '  <style>#standard { display: none } #compact { display: inline }</style>\n</svg>'))
  const png1024 = await renderIconPng(svg, 1024)
  const png512 = await renderIconPng(svg, 512)
  fs.writeFileSync(path.join(buildDir, 'icon.png'), png1024)

  const png32 = await renderIconPng(compactSvg, 32)
  const png180 = await renderIconPng(svg, 180)
  for (const destination of [publicDir, path.join(root, 'atlas-website/assets'), path.join(root, 'atlas-docs-site/assets')]) {
    fs.writeFileSync(path.join(destination, 'favicon.svg'), svg)
  }
  fs.writeFileSync(path.join(publicDir, 'favicon-32.png'), png32)
  fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), png180)
  fs.writeFileSync(path.join(publicDir, 'icon.png'), png512)

  const icoSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  const icoPngs = []
  for (const size of icoSizes) {
    icoPngs.push(await renderIconPng(size <= 32 ? compactSvg : svg, size))
  }
  const ico = pngsToIco(icoPngs)
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico)
  fs.writeFileSync(path.join(publicDir, 'icon.ico'), ico)

  const sidebarBmp = await buildInstallerSidebar(png512)
  const headerBmp = await buildInstallerHeader(png512)
  fs.writeFileSync(path.join(buildDir, 'installerSidebar.bmp'), sidebarBmp)
  fs.writeFileSync(path.join(buildDir, 'installerHeader.bmp'), headerBmp)

  // macOS 随系统外观着色，菜单栏只需要前景轮廓的透明蒙版。
  const traySvg = Buffer.from(compactSvg.toString('utf8').replace('</svg>',
    '  <style>#tile { display: none } #mark { fill: black }</style>\n</svg>'))
  fs.writeFileSync(traySvgPath, traySvg)
  const tray1x = await renderIconPng(traySvg, 18)
  const tray2x = await renderIconPng(traySvg, 36)
  fs.writeFileSync(path.join(buildDir, 'trayTemplate.png'), tray1x)
  fs.writeFileSync(path.join(buildDir, 'trayTemplate@2x.png'), tray2x)

  const sidebarW = SIDEBAR_LOGIC.w * NSIS_BMP_SCALE
  const sidebarH = SIDEBAR_LOGIC.h * NSIS_BMP_SCALE
  const headerW = HEADER_LOGIC.w * NSIS_BMP_SCALE
  const headerH = HEADER_LOGIC.h * NSIS_BMP_SCALE

  console.log('Generated:')
  console.log('  build/icon.svg')
  console.log('  build/icon.png (1024)')
  console.log('  build/icon.ico (16/20/24/32/40/48/64/128/256)')
  console.log(`  build/installerSidebar.bmp (${sidebarW}×${sidebarH}, 24-bit, ${NSIS_BMP_SCALE}× for HiDPI)`)
  console.log(`  build/installerHeader.bmp (${headerW}×${headerH}, 24-bit, ${NSIS_BMP_SCALE}× for HiDPI)`)
  console.log('  build/trayTemplate.png (18, monochrome template)')
  console.log('  build/trayTemplate@2x.png (36, monochrome template)')
  console.log('  build/trayTemplate.svg and all three site/app favicon.svg copies')
  console.log('  public/favicon-32.png')
  console.log('  public/apple-touch-icon.png')
  console.log('  public/icon.ico (Windows window icon)')
  console.log('  public/icon.png (512, window)')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
