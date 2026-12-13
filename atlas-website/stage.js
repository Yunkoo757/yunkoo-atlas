// 只操作本页已有的示例记录。离开页面后不保留搜索、浏览或练习状态。
const root = document.querySelector('.hero-stage-frame')
const one = selector => root.querySelector(selector)
const all = selector => [...root.querySelectorAll(selector)]
const rows = all('[data-record]')
const cases = rows.filter(row => row.dataset.tags.split(' ').includes('case'))
const records = one('.st-records')
const search = one('.st-find input')
const nav = all('[data-stage]')
const labels = Object.fromEntries(nav.map(item => [item.dataset.stage, item.ariaLabel || item.getAttribute('aria-label')]))
const back = one('[data-history="-1"]')
const forward = one('[data-history="1"]')
const stack = []
let cursor = -1
let state

// 用方向键逐条浏览，Tab 只在组件间移动，避免遍历全部 60 条。
function selectRow(row) {
  for (const item of rows) item.tabIndex = item === row ? 0 : -1
}
function updateRecords() {
  const board = state.layout === 'board'
  const query = state.query.trim().toLowerCase()
  const matched = rows.filter(row =>
    (state.view !== 'cases' || cases.includes(row)) &&
    (state.scope === 'all' || row.dataset.tags.split(' ').includes(state.scope)) &&
    row.textContent.toLowerCase().includes(query))
  for (const button of all('[data-filter]')) button.setAttribute('aria-pressed', button.dataset.scope === state.scope)
  for (const button of all('[data-layout]')) button.setAttribute('aria-pressed', button.dataset.layout === state.layout)
  for (const button of all('[data-strategy]')) button.classList.toggle('is-active', button.dataset.strategy === query)
  one('.st-months').hidden = board
  one('.st-board').hidden = !board
  one('.st-empty').hidden = matched.length !== 0
  for (const row of rows) row.hidden = !matched.includes(row)

  // 列表和看板共用同一批节点，切换布局不复制按钮或重复键盘焦点。
  const groups = board ? all('[data-column]') : all('[data-month-group]')
  for (const group of groups) {
    const target = board ? group : group.querySelector('.st-group-body')
    const members = rows.filter(row => board
      ? row.dataset.status === group.dataset.column
      : row.dataset.month === group.dataset.monthGroup)
    const count = members.filter(row => !row.hidden).length
    if (members[0]?.parentElement !== target) target.append(...members)
    group.hidden = !count
    group.querySelector('span').textContent = count
    if (!board) {
      target.hidden = state.collapsed.has(group.dataset.monthGroup)
      group.querySelector('.st-group').setAttribute('aria-expanded', String(!target.hidden))
    }
  }
  selectRow(matched.find(row => board || !state.collapsed.has(row.dataset.month)))
  records.scrollTop = 0
  records.scrollLeft = 0
}

function toggleSearch(open) {
  one('.st-find').hidden = !open
  for (const button of all('[data-search][aria-expanded]')) button.setAttribute('aria-expanded', open)
  search.value = state.query = open ? state.query : ''
  if (!open) state.collapsed.clear()
  if (open) search.focus({ preventScroll: true })
  else one('.st-search').focus({ preventScroll: true })
  updateRecords()
}

function listForReader() {
  return state.origin === 'cases' || state.origin === 'journal'
    ? rows.filter(item => !item.hidden && !item.parentElement.hidden) : rows
}

function read(row) {
  const random = state.view === 'random'
  const text = selector => row.querySelector(selector)?.textContent.trim()
  const title = one('.st-heading')
  title.replaceChildren(row.querySelector('.st-symbol').cloneNode(true))
  one('.st-context').textContent = [
    'TRD-' + (101 - Number(row.dataset.record)), text('.st-date'), '做' + text('.st-direction'),
    text('.st-time'), text('.st-strategy'), text('.st-session'), text('.st-result'),
  ].join('　·　')
  one('.st-insight').hidden = !random && state.origin !== 'cases'
  one('.st-insight p').textContent = row === rows[0]
    ? '对比两次回踩时的情况，哪条信息改变了我的判断？'
    : '对照原记录，复查「' + (text('.st-mistake') || text('.st-setup')) + '」在这笔交易中的影响。'
  one('.st-first').hidden = row !== rows[0]
  one('.st-other').hidden = row === rows[0]
  one('.st-other h4').textContent = text('.st-setup')
  one('.st-other p').textContent = row.dataset.idea
  one('.st-other p + p').textContent = row.dataset.status === 'missed'
    ? '提醒遗漏，回看时补上关键价格。'
    : text('.st-mistake') ? '这笔交易的复盘重点是' + text('.st-mistake') + '。' : '按原定条件离场，保留当时的判断依据。'
  one('[data-next]').hidden = !random && listForReader().length < 2
  one('[data-next]').firstChild.textContent = random ? '再抽一条 ' : '下一条复盘 '
  one('[data-return]').lastChild.textContent = random ? '结束本轮' : '返回'
  one('.st-reader').scrollTop = 0
}

function show() {
  state = stack[cursor]
  const { view, row } = state
  const list = view === 'journal' || view === 'cases'
  root.dataset.stageView = view
  const active = view === 'detail' ? state.origin : view
  for (const button of nav) {
    const current = button.dataset.stage === active
    button.classList.toggle('is-active', current)
    if (current) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  }
  one('.st-title').textContent = labels[view] || '单笔复盘'
  one('.st-list').dataset.view = view === 'cases' ? 'cases' : 'journal'
  one('.st-reader').dataset.view = view === 'random' ? 'random' : 'detail'
  for (const pane of all('[data-view]')) pane.hidden = pane.dataset.view !== view
  one('.st-search').hidden = !list
  for (const button of all('[data-strategy]')) button.classList.remove('is-active')
  if (list) {
    for (const filters of all('[data-scopes]')) filters.hidden = filters.dataset.scopes !== view
    one('.st-range').hidden = view === 'cases'
    search.value = state.query
    one('.st-find').hidden = !state.query
    for (const button of all('[data-search][aria-expanded]')) button.setAttribute('aria-expanded', !!state.query)
    updateRecords()
    records.scrollTop = state.top || 0
    records.scrollLeft = state.left || 0
  } else if (row) read(row)
  back.disabled = cursor === 0
  forward.disabled = cursor === stack.length - 1
  syncAddress()
}

function syncAddress() {
  const { view, row } = state
  const url = new URL(location.href)
  if (view === 'journal') url.searchParams.delete('stage')
  else url.searchParams.set('stage', view)
  if (row) url.searchParams.set('record', row.dataset.record)
  else url.searchParams.delete('record')
  // Leave initial fragment navigation (e.g. /#download) to the browser.
  if (url.href !== location.href) history.replaceState(history.state, '', url)
}

function rememberScroll() {
  if (state && !one('.st-list').hidden) {
    state.top = records.scrollTop
    state.left = records.scrollLeft
  }
}

function visit(view, row, query = '') {
  rememberScroll()
  stack.splice(++cursor, Infinity, {
    view, row, query, scope: 'all', layout: 'list', collapsed: new Set(), origin: state?.view || 'journal',
  })
  show()
}

function focusView(previous) {
  const target = previous?.offsetWidth ? previous : one(state.row ? '[data-return]' : '[aria-current=page]')
  if (target.matches('[data-record]')) selectRow(target)
  target.focus({ preventScroll: true })
}

function move(delta) {
  if (!stack[cursor + delta]) return
  const previous = state.trigger
  rememberScroll()
  cursor += delta
  show()
  focusView(delta < 0 ? previous : null)
}

function returnToList() {
  if (cursor) move(-1)
  else {
    visit('journal')
    focusView()
  }
}

function drawCase(previous) {
  const pool = cases.filter(row => row !== previous)
  return pool[Math.floor(Math.random() * pool.length)]
}

root.addEventListener('click', event => {
  const button = event.target.closest('button')
  if (!button) return
  const data = button.dataset
  if (data.stage || data.stageOpen) {
    const view = data.stage || data.stageOpen
    const row = view === 'random' ? drawCase(state.row) : rows[data.record ?? data.id]
    if (view === 'random' && state.view === view) {
      state.row = row
      show()
      return
    }
    visit(view, row)
    state.trigger = button
    if (data.stageOpen) focusView()
  } else if (data.strategy) {
    visit('journal', null, data.strategy)
  } else if (data.history) {
    move(Number(data.history))
  } else if (data.filter || data.layout || 'clear' in data) {
    if (data.filter) {
      state.scope = data.scope
      state.collapsed.clear()
    }
    if (data.layout) state.layout = data.layout
    if ('clear' in data) {
      state.scope = 'all'
      toggleSearch(false)
    } else updateRecords()
  } else if ('search' in data) {
    toggleSearch(one('.st-find').hidden)
  } else if ('return' in data) {
    returnToList()
  } else if ('next' in data) {
    const pool = listForReader()
    state.row = state.view === 'random' ? drawCase(state.row) : pool[(pool.indexOf(state.row) + 1) % pool.length]
    read(state.row)
    syncAddress()
  } else if (data.note) {
    for (const entry of all('[data-entry]')) entry.hidden = data.note !== entry.dataset.entry
    for (const item of all('[data-note]')) item.setAttribute('aria-pressed', button === item)
    one('.st-notes .st-page').scrollTop = 0
  } else if (button.matches('.st-collapse')) {
    button.setAttribute('aria-expanded', !root.classList.toggle('st-compact'))
  } else if (button.matches('.st-group')) {
    const body = button.nextElementSibling
    body.hidden = !body.hidden
    const month = button.parentElement.dataset.monthGroup
    if (body.hidden) state.collapsed.add(month)
    else state.collapsed.delete(month)
    selectRow(rows.find(item => item.offsetWidth))
    button.setAttribute('aria-expanded', !body.hidden)
  }
})
search.addEventListener('input', () => {
  state.query = search.value
  state.collapsed.clear()
  updateRecords()
})
document.querySelector('#hero-stage').addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (!one('.st-reader').hidden) returnToList()
    else if (!one('.st-list').hidden && !one('.st-find').hidden) toggleSearch(false)
    return
  }
  if (event.target === search || event.altKey || event.metaKey || event.ctrlKey) return
  const row = event.target.matches('[data-record]')
  const keys = row ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  if (!keys.includes(event.key)) return
  const selector = row ? '.st-records' : '[data-scopes], .st-note-index'
  const group = event.target.closest(selector)
  if (!group) return
  const items = [...group.querySelectorAll(row ? '[data-record]' : 'button')].filter(item => item.offsetWidth)
  const at = items.indexOf(event.target)
  event.preventDefault()
  const next = items[(at + (event.key === keys[0] ? -1 : 1) + items.length) % items.length]
  if (row) selectRow(next)
  next.focus()
  if (!row) next.click()
})

const params = new URLSearchParams(location.search)
const requested = params.get('stage')
if (requested === 'detail' || requested === 'random') {
  const pool = requested === 'random' ? cases : rows
  visit(requested, pool.find(row => row.dataset.record === params.get('record')) || pool[0])
} else if (Object.hasOwn(labels, requested)) visit(requested)
else visit('journal')
