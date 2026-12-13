import {icon} from '/guide/icons.js?v=precession'
import {observeLiquidEther} from './fluid-loader.js'

const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const $ = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const tokens = getComputedStyle(document.documentElement)
const value = name => parseFloat(tokens.getPropertyValue('--atlas-' + name))

function bindGallery() {
  const tabs = all('[data-tab]')
  const current = () => tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true')
  const preview = $('#preview-demo')
  const number = n => String(n).padStart(2, '0')

  function select(index, focus = false) {
    const tab = tabs[(index + tabs.length) % tabs.length]
    for (const item of tabs) {
      item.tabIndex = item === tab ? 0 : -1
      item.setAttribute('aria-selected', String(item === tab))
    }
    if (focus) tab.focus({preventScroll: true})
    const strip = tab.parentElement
    if (tab.offsetLeft < strip.scrollLeft || tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollTo({left: tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2})
    }
    preview.setAttribute('view', tab.dataset.tab)
    $('#preview-panel').setAttribute('aria-labelledby', tab.id)
    $('#preview-copy').textContent = tab.dataset.caption
    $('#preview-guide').href = '/guide/?lesson=' + tab.dataset.lesson
    $('.deck-count').textContent = number(current() + 1) + ' / ' + number(tabs.length)
    if (!reduced.matches) {
      preview.getAnimations().forEach(animation => animation.cancel())
      preview.animate([{opacity: .6}, {opacity: 1}], {duration: value('motion-fast'), easing: 'ease-out'})
    }
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(i))
    tab.addEventListener('keydown', event => {
      const target = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1}[event.key]
      if (target === undefined) return
      event.preventDefault()
      select(target, true)
    })
  })
  for (const button of all('[data-deck]')) {
    button.addEventListener('click', () => select(current() + Number(button.dataset.deck)))
  }
}

function bindFeatures() {
  const rail = $('#feature-rail')
  const [previous, next] = all('[data-rail]')
  const toggle = $('#flow-toggle')
  const max = () => Math.max(0, rail.scrollWidth - rail.clientWidth)
  const speed = value('marquee-speed')
  let frame, last, position, direction = 1, paused = false, visible = false

  function refresh() {
    previous.disabled = rail.scrollLeft < 1
    next.disabled = max() - rail.scrollLeft < 1
  }
  function stop() {
    cancelAnimationFrame(frame)
    frame = null
    last = null
  }
  function advance(time) {
    // Accumulate fractional pixels separately on displays with integer scrollLeft.
    if (last) position += direction * speed * Math.min(time - last, 80) / 1000
    last = time
    if (position >= max() || position <= 0) {
      position = Math.min(max(), Math.max(0, position))
      direction = position === 0 ? 1 : -1
    }
    rail.scrollLeft = position
    frame = requestAnimationFrame(advance)
  }
  function sync() {
    stop()
    toggle.hidden = reduced.matches || !max()
    refresh()
    if (!visible || paused || toggle.hidden || document.hidden || rail.matches(':hover, :focus-within')) return
    position = rail.scrollLeft
    frame = requestAnimationFrame(advance)
  }
  function setPaused(state) {
    if (state === paused) return
    paused = state
    toggle.setAttribute('aria-pressed', String(paused))
    toggle.setAttribute('aria-label', paused ? '继续功能滚动' : '暂停功能滚动')
    toggle.innerHTML = icon(paused ? 'play' : 'pause')
    sync()
  }
  function move(target) {
    setPaused(true)
    rail.scrollTo({left: target, behavior: reduced.matches ? 'instant' : 'smooth'})
  }
  function step() {
    const column = rail.children[2].offsetLeft - rail.children[0].offsetLeft
    return column * Math.max(1, Math.floor(rail.clientWidth / column))
  }
  previous.addEventListener('click', () => move(rail.scrollLeft - step()))
  next.addEventListener('click', () => move(rail.scrollLeft + step()))
  toggle.addEventListener('click', () => setPaused(!paused))
  rail.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const target = {ArrowLeft: rail.scrollLeft - step(), ArrowRight: rail.scrollLeft + step(), Home: 0, End: max()}[event.key]
    event.preventDefault()
    if (event.target !== rail) rail.focus({preventScroll: true})
    move(target)
  })
  rail.addEventListener('scroll', refresh, {passive: true})
  rail.addEventListener('wheel', event => { if (event.deltaX) setPaused(true) }, {passive: true})
  rail.addEventListener('pointerdown', () => setPaused(true))
  for (const event of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) {
    rail.addEventListener(event, () => requestAnimationFrame(sync))
  }
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync() }).observe(rail)
  new ResizeObserver(sync).observe(rail)
  reduced.addEventListener('change', sync)
  document.addEventListener('visibilitychange', sync)
}

// Three.js cannot parse CSS Color 4 color(srgb …). Resolve all stops in sRGB
// once, on WebGL startup, so that color-mix() never silently falls back to white.
function fluidPalette() {
  const canvas = document.createElement('canvas')
  canvas.width = 3
  canvas.height = 1
  const ctx = canvas.getContext('2d')
  for (let i = 0; i < canvas.width; i++) {
    ctx.fillStyle = tokens.getPropertyValue('--atlas-fluid-color-' + (i + 1)).trim()
    ctx.fillRect(i, 0, 1, 1)
  }
  const bytes = ctx.getImageData(0, 0, canvas.width, 1).data
  return [0, 4, 8].map(i => (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2])
}

function bindMasthead() {
  const pill = $('.typewriter-pill')
  const text = $('.typewriter-text')
  const phrases = [text.textContent, '用随记留下盘中的观察与反思', '把代表性交易沉淀为案例', '在周期复盘中找到下一步']
  const interval = value('typewriter-key')
  const hold = value('typewriter-hold')
  const line = $('.focus-line')
  const words = all('.focus-token')
  const toggle = $('#focus-toggle')
  let selected = 1, focusTimer, paused = false
  let active = false, timer, index = 0, deleting = true

  function highlight(i) {
    line.classList.toggle('focus-moving', selected !== i)
    selected = i
    words.forEach((word, n) => word.classList.toggle('is-focused', n === i))
    const word = words[i]
    line.style.setProperty('--focus-start', word.offsetLeft + 'px')
    line.style.setProperty('--focus-end', (word.offsetLeft + word.offsetWidth) + 'px')
  }
  function cycle() {
    clearTimeout(focusTimer)
    if (!line.classList.contains('focus-enabled') || line.matches(':hover, :focus-within')) return
    focusTimer = setTimeout(() => {
      highlight((selected + 1) % words.length)
      cycle()
    }, 2200)
  }
  function tick() {
    const phrase = phrases[index]
    const length = text.textContent.length + (deleting ? -1 : 1)
    text.textContent = phrase.slice(0, length)
    if (!length) {
      index = (index + 1) % phrases.length
      deleting = false
    } else if (length === phrase.length) deleting = true
    timer = setTimeout(tick, length === phrase.length ? hold : interval * (deleting ? .5 : 1))
  }
  function sync() {
    clearTimeout(timer)
    const enabled = active && !document.hidden && !paused && !reduced.matches
    toggle.hidden = reduced.matches
    line.classList.toggle('focus-enabled', enabled)
    line.tabIndex = enabled ? 0 : -1
    if (enabled) highlight(selected)
    cycle()
    if (!enabled || pill.matches(':hover, :focus-within')) {
      if (reduced.matches) index = 0
      text.textContent = phrases[index]
      deleting = true
      return
    }
    timer = setTimeout(tick, hold)
  }
  toggle.addEventListener('click', () => {
    paused = !paused
    toggle.setAttribute('aria-pressed', String(paused))
    toggle.setAttribute('aria-label', paused ? '播放首屏文字动效' : '暂停首屏文字动效')
    toggle.innerHTML = icon(paused ? 'play' : 'pause')
    sync()
  })
  words.forEach((word, i) => word.addEventListener('pointerenter', () => highlight(i)))
  line.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    highlight((selected + (event.key === 'ArrowLeft' ? -1 : 1) + words.length) % words.length)
  })
  for (const name of ['pointerenter', 'pointerleave', 'focus', 'blur']) line.addEventListener(name, cycle)
  new ResizeObserver(() => highlight(selected)).observe(line)
  new IntersectionObserver(([entry]) => { active = entry.isIntersecting; sync() }).observe($('.masthead'))
  for (const name of ['pointerenter', 'pointerleave', 'focus', 'blur']) pill.addEventListener(name, sync)
  document.addEventListener('visibilitychange', sync)
  reduced.addEventListener('change', sync)
  observeLiquidEther($('.ambient-fluid'), () => {
    const options = Object.fromEntries(Object.entries({
      visibilityGain: 'visibility', mouseForce: 'force', cursorSize: 'cursor', viscous: 'viscosity',
      resolution: 'resolution', autoSpeed: 'speed', autoIntensity: 'intensity', autoResumeDelay: 'resume',
    }).map(([key, token]) => [key, value('fluid-' + token)]))
    return {...options, colors: fluidPalette()}
  })
}

function bindNavigation() {
  const links = all('.atlas-header nav a[href^="/#"]')
  const sections = all('main > section[id]')
  const bar = $('.atlas-header')
  let scheduled = false
  function update() {
    scheduled = false
    const line = bar.offsetHeight + innerHeight * .24
    const end = Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight
    const active = end ? 'download' : sections.findLast(section => section.getBoundingClientRect().top <= line)?.id
    for (const link of links) {
      if (link.hash === '#' + active) link.setAttribute('aria-current', 'location')
      else link.removeAttribute('aria-current')
    }
  }
  function schedule() {
    if (!scheduled) requestAnimationFrame(update)
    scheduled = true
  }
  window.addEventListener('scroll', schedule, {passive: true})
  new ResizeObserver(schedule).observe(document.body)
  update()
}

// Retain the verified static links when offline, rate-limited or during an incomplete release.
function bindDownloads() {
  const observer = new IntersectionObserver(async ([entry]) => {
    if (!entry.isIntersecting) return
    observer.disconnect()
    const owner = 'Yunkoo757/yunkoo-atlas'
    try {
      const response = await fetch('https://api.github.com/repos/' + owner + '/releases/latest', {
        credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(4500),
      })
      if (!response.ok) return
      const release = await response.json()
      const tag = release.tag_name
      if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(tag)) return
      const version = $('#release-version')
      if (tag.localeCompare(version.textContent, 'en', {numeric: true}) <= 0) return
      const links = all('[data-installer]')
      const prefix = 'Trader-Atlas-' + tag.slice(1) + '-'
      const files = links.map(link => prefix + link.dataset.installer)
      const required = [...files, files[0] + '.blockmap', 'latest.yml', prefix + 'mac-arm64.zip', prefix + 'mac-x64.zip']
      const url = name => 'https://github.com/' + owner + '/releases/download/' + tag + '/' + name
      if (!required.every(name => release.assets.some(asset => asset.name === name &&
        asset.size > 0 && asset.state === 'uploaded' && asset.browser_download_url === url(name)))) return
      links.forEach((link, i) => { link.href = url(files[i]) })
      version.textContent = tag
    } catch { /* Static installers remain usable without an API response. */ }
  }, {rootMargin: '300px'})
  observer.observe($('#download'))
}

bindGallery()
bindFeatures()
bindMasthead()
bindNavigation()
bindDownloads()
