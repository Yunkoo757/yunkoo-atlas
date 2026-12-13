import { cpSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { websiteCopyPlan, showcaseFiles } from './public-files.mjs'
import { renderHome } from './render-home.mjs'

const root = path.dirname(fileURLToPath(import.meta.url))
const output = path.join(root, 'dist')
const copies = websiteCopyPlan(root)
for (const { source, directory, requiredChildren } of copies) {
  const stat = statSync(source)
  if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('Invalid website source: ' + source)
  for (const child of requiredChildren) {
    const filename = path.join(source, child)
    if (!statSync(filename).isFile()) throw new Error('Invalid website source: ' + filename)
  }
}
const photos = path.resolve(root, '../atlas-docs-site/assets/product/showcase')
const manifest = JSON.parse(readFileSync(path.join(photos, 'manifest.json'), 'utf8'))
for (const file of showcaseFiles) {
  const shot = manifest.captures.find(shot => shot.key + '.png' === file)
  const bytes = readFileSync(path.join(photos, file))
  if (shot?.sha256 !== createHash('sha256').update(bytes).digest('hex') ||
      bytes.readUInt32BE(16) !== shot.width || bytes.readUInt32BE(20) !== shot.height) {
    throw new Error('Showcase capture does not match manifest: ' + file)
  }
}
const home = renderHome()
rmSync(output, { recursive: true, force: true })
mkdirSync(output, { recursive: true })
for (const { source, relative, directory } of copies) {
  const target = path.join(output, relative)
  mkdirSync(path.dirname(target), { recursive: true })
  if (relative === 'index.html') writeFileSync(target, home, 'utf8')
  else if (directory) cpSync(source, target, { recursive: true })
  else copyFileSync(source, target)
}
console.log('Built standalone static website and /guide/ at', output)
