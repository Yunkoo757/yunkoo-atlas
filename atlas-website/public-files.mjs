import path from 'node:path'

export const showcaseFiles = [
  'journal', 'cases', 'board', 'detail', 'notes', 'stats', 'period', 'random',
].map(key => `${key}.png`)

export function websiteCopyPlan(root) {
  const guide = path.resolve(root, '../atlas-docs-site')
  const copies = []
  function include(base, file, directory = false, requiredChildren = []) {
    const relative = base === guide ? 'guide/' + file : file
    copies.push({ source: path.join(base, file), relative, directory, requiredChildren })
  }
  for (const file of [
    'index.html', 'style.css', 'app.js', 'stage.js', 'stage.css', 'fluid-loader.js',
    'assets/favicon.svg', 'assets/orbits.svg', 'assets/atlas-share.png', 'assets/btc-retest.png',
  ]) include(root, file)
  include(root, 'vendor', true, ['liquid-ether.js', 'three.module.js', 'three.core.js', 'LIQUID-ETHER-LICENSE.txt', 'THREE-LICENSE.txt'])
  for (const file of [
    'index.html', 'app.js', 'content.js', 'data.js', 'icons.js', 'product-shot.js', 'site-shell.js',
    'assets/favicon.svg', 'assets/inter-variable.woff2', 'assets/precession.svg', 'assets/yunkoo.jpg',
    'styles/tokens.css', 'styles/site.css', 'styles/brand.css', 'styles/learning.css', 'styles/site-shell.css',
  ]) include(guide, file)
  for (const file of ['manifest.json', ...showcaseFiles]) include(guide, 'assets/product/showcase/' + file)
  return copies
}
