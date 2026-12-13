import {icon} from './icons.js?v=precession'

export function siteBrand() {
  return '<a class="atlas-brand" href="/" aria-label="Trader Atlas 首页"><img src="/guide/assets/precession.svg" alt="Trader Atlas" width="154" height="36"></a>'
}

export function siteHeader(active = 'home') {
  const nav = `
    <a href="/#workflow">产品功能</a>
    <a href="/#preview">软件预览</a>
    <a href="/guide/"${active === 'guide' ? ' aria-current="page"' : ''}>使用指南</a>
    <a href="/#faq">常见问题</a>`
  return `<header class="atlas-header">
    <div class="atlas-header-inner">
      ${siteBrand()}
      <nav class="atlas-links" aria-label="主导航">${nav}</nav>
      <a class="button small atlas-download" href="/#download">${icon('download')} 下载<span>客户端</span></a>
      <details class="atlas-menu">
        <summary aria-label="导航菜单">${icon('menu', 'xl')}</summary>
        <nav aria-label="主导航">${nav}</nav>
      </details>
    </div>
  </header>`
}

// A native disclosure also works with JavaScript disabled on the product page.
if (typeof document !== 'undefined') {
  const menu = () => document.querySelector('.atlas-menu[open]')
  document.addEventListener('click', event => {
    const open = menu()
    if (open && (!open.contains(event.target) || event.target.closest('a'))) open.open = false
  })
  document.addEventListener('focusin', event => {
    const open = menu()
    if (open && !open.contains(event.target)) open.open = false
  })
  document.addEventListener('keydown', event => {
    const open = menu()
    if (event.key === 'Escape' && open) {
      open.open = false
      open.querySelector('summary').focus()
    }
  })
}
