import http from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { websiteCopyPlan } from './public-files.mjs'
import { renderHome } from './render-home.mjs'

const root = path.dirname(fileURLToPath(import.meta.url))
const built = process.argv.includes('--dist')
const plan = websiteCopyPlan(root)
const port = Number(process.env.ATLAS_WEBSITE_PORT || 4175)
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2',
}
http.createServer((req, res) => {
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end()
  let url, pathname
  try {
    url = new URL(req.url, 'http://localhost')
    pathname = decodeURIComponent(url.pathname)
  } catch { return res.writeHead(400).end() }
  if (pathname === '/guide') return res.writeHead(308, {Location: '/guide/' + url.search}).end()
  let name = pathname.slice(1)
  if (!name || name.endsWith('/')) name += 'index.html'
  const item = plan.find(entry => entry.relative === name ||
    (entry.directory && entry.requiredChildren.some(file => entry.relative + '/' + file === name)))
  const filename = !item ? null : built ? path.join(root, 'dist', name) :
    item.directory ? path.join(item.source, path.basename(name)) : item.source
  if (!filename || !statSync(filename, {throwIfNoEntry: false})?.isFile()) {
    return res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'}).end('页面不存在')
  }
  res.writeHead(200, {'Content-Type': mime[path.extname(filename)], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff'})
  if (req.method === 'HEAD') return res.end()
  if (!built && name === 'index.html') return res.end(renderHome())
  createReadStream(filename).on('error', () => res.destroy()).pipe(res)
}).listen(port, '127.0.0.1', () => console.log(`Atlas ${built ? '构建预览' : '官网'} http://127.0.0.1:${port}/`))
