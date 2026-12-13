import { results, sampleRow, notes, caseIds, detail } from './demo-data.mjs'

// 官网是独立静态产物。此处仅使用与 showcase-fixture 同一批虚构示例，不依赖客户端或资料库。
const screens = {
  journal: '交易日志', cases: '案例库', random: '随机复盘', stats: '统计分析',
  period: '周期复盘', notes: '随记', backtest: '回测项目',
}
const paths = {
  sidebar: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 4v16',
  back: 'm14 6-6 6 6 6', forward: 'm10 6 6 6-6 6', down: 'm6 9 6 6 6-6',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  edit: 'M19 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5M17 3l4 4-9 9-5 1 1-5Z',
  journal: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM9 3v18m3-12h6m-6 5h3',
  cases: 'M5 4h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 21h10a4 4 0 0 0 4-4V9M6 8h6',
  random: 'M3 4v6h6M3 10a9 9 0 1 1 1 7m7-9 5 4-5 4Z',
  stats: 'M4 19v-6h2v6Zm7 0V5h2v14Zm7 0V9h2v10Z',
  period: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM8 3v5m8-5v5m-9 6h5',
  notes: 'M5 3h14a2 2 0 0 1 2 2v9l-7 7H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM14 21v-5a2 2 0 0 1 2-2h5M7 8h10',
  backtest: 'M2 7a3 3 0 0 1 3-3h4l3 3h7a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3ZM5 16l4-4 4 3 5-5',
  trend: 'm3 17 6-6 4 4 8-9m-6 0h6v6', range: 'M4 7h16l-4-4m4 14H4l4 4',
  break: 'M14 2 4 14h7l-1 8 10-12h-7Z', event: 'M19 8h3v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4h15v14a2 2 0 0 0 2 2M7 9h7m-7 5h5',
  filter: 'M3 4h18l-7 9v7l-4-2v-5Z', list: 'M4 6h.1M8 6h12M4 12h.1M8 12h12M4 18h.1M8 18h12',
  board: 'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z',
  win: 'm5 12 5 5 9-10', loss: 'M6 6l12 12M6 18 18 6', flat: 'M5 12h14', missed: 'M3 18v-3a5 5 0 0 1 5-5h12m-6-6 6 6-6 6',
  star: 'm12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z',
}
const icon = name => `<svg class="st-icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#st-${name}"/></svg>`
const strategies = [['trend', '趋势延续'], ['range', '均值回归'], ['break', '突破确认'], ['event', '事件驱动']]
const glyphs = ['₿', 'Au', '€', '♦', '£', '◎']
const statusNames = { win: '盈利', loss: '亏损', flat: '保本', missed: '错过' }

function row(r, index) {
  const sample = sampleRow(index)
  const { dayIndex, instrument, symbol, timeframe, session, tag: setup, idea, mistakeTags } = sample
  const date = new Date(sample.day)
  const month = date.getUTCMonth() + 1
  const direction = sample.side === 'long' ? '多' : '空'
  const [strategyIcon, strategy] = strategies[sample.strategyIndex]
  const status = sample.status === 'breakeven' ? 'flat' : sample.status
  const mistake = mistakeTags[0]
  const glyph = glyphs[instrument]
  const result = r === null ? '—' : (r > 0 ? '+' : '') + r.toFixed(1) + 'R'
  const caseIndex = caseIds.indexOf(index)
  const caseType = { win: '优秀范例', loss: '错误案例', missed: '错过机会', flat: '模糊决策' }[status]
  const tags = [status, dayIndex < 5 && 'week', month === 12 && 'month', [0, 7].includes(index) && 'star']
  if (caseIndex >= 0) tags.push('case', caseIndex % 5 === 0 && 'focus', caseIndex % 5 === 2 ? 'mastered' : 'pending')
  return `<button type="button" class="st-row" tabindex="${index ? -1 : 0}" data-stage-open="detail" data-record="${index}" data-status="${status}" data-month="${month}" data-tags="${tags.filter(Boolean).join(' ')}" data-idea="${idea}">
    <span class="st-status" role="img" aria-label="${statusNames[status]}">${icon(status)}</span>
    <span class="st-symbol"><b aria-hidden="true" class="st-currency st-c${instrument}">${glyph}</b>${symbol}</span>
    <span class="st-direction" data-side="${direction}">${direction}</span>
    <span class="st-tags"><span class="st-strategy">${icon(strategyIcon)}${strategy}</span>
      ${caseIndex >= 0 ? `<span class="st-case-type">${caseType}</span>` : ''}<span class="st-session">${session}盘</span>
      ${mistake ? `<span class="st-mistake">${mistake}</span>` : ''}<span class="st-setup">${setup}</span></span>
    <span class="st-time">${timeframe}</span>
    <span class="st-result">${result}</span><span class="st-date">${month}月${date.getUTCDate()}日</span>
    ${tags.includes('star') ? `<span class="st-star" role="img" aria-label="星标">${icon('star')}</span>` : ''}
  </button>`
}

function filters(view, labels) {
  return `<div class="st-filters" role="group" aria-label="${screens[view]}快捷视图" data-scopes="${view}" ${view === 'journal' ? '' : 'hidden'}>
    ${Object.entries(labels).map(([key, label]) => `<button type="button" data-filter="${view === 'journal' ? key : 'cases-'+key}" data-scope="${key}" aria-pressed="${key === 'all'}">${label}</button>`).join('')}
  </div>`
}

function recordList() {
  const months = [12, 11].map(month => `<div data-month-group="${month}">
    <button type="button" class="st-group" aria-expanded="true">${icon('down')}${icon('period')}2026年${month}月 <span>${month === 12 ? 27 : 33}</span></button>
    <div class="st-group-body">${results.map((r, i) => (i < 27) === (month === 12) ? row(r, i) : '').join('')}</div></div>`)
  return `<div data-view="journal" class="st-list">
    <div class="st-bar">
      ${filters('journal', { all: '全部', week: '本周', month: '本月', loss: '亏损', star: '星标交易', missed: '错过机会' })}
      ${filters('cases', { all: '全部', win: '交易案例', focus: '重点案例', loss: '错题', missed: '错过案例', pending: '待复看', mastered: '已掌握' })}
      <span class="st-range">当前阶段<i></i>实盘</span>
      <button class="st-filter" type="button" data-search aria-expanded="false">${icon('filter')}筛选</button>
      <span class="st-modes"><button type="button" data-layout="list" aria-pressed="true" aria-label="列表">${icon('list')}</button><button type="button" data-layout="board" aria-pressed="false" aria-label="看板">${icon('board')}</button></span>
    </div>
    <div class="st-find" hidden>${icon('search')}<input type="search" aria-label="筛选记录" placeholder="搜索品种、策略、标签…" maxlength="40"><button type="button" data-search>取消</button></div>
    <div class="st-records">
      <div class="st-months">${months.join('')}</div>
      <div class="st-board" hidden>${Object.entries(statusNames).map(([key, name]) => `<div data-column="${key}"><b>${name} <span></span></b></div>`).join('')}</div>
      <div class="st-empty" hidden>没有符合条件的记录<button type="button" class="st-link" data-clear>清除筛选</button></div>
    </div>
  </div>`
}

function metrics(scope) {
  const closed = scope.filter(r => r !== null)
  const net = Math.round(closed.reduce((sum, r) => sum + r, 0) * 100)
  const rate = Math.round(closed.filter(r => r > 0).length / closed.length * 100)
  return `<div class="st-metrics"><div>净盈亏 · USD<strong>+$${net.toLocaleString('en-US')}</strong></div><div>平均 R<strong>+${(net / 100 / closed.length).toFixed(2)}R</strong></div><div>平仓交易<strong>${closed.length}</strong></div><div>胜率<strong>${rate}%</strong></div></div>`
}

function analysis() {
  const closed = results.filter(r => r !== null).reverse()
  let total = 0
  const points = closed.map((r, i) => {
    total += Math.round(r * 100)
    return `${i * 12},${(160 - total / 10).toFixed(1)}`
  }).join(' ')
  return `<div data-view="stats" class="st-page" hidden>
      <div class="st-inline"><strong>当前阶段 · 实盘</strong><button type="button" class="st-link" data-stage-open="journal">查看交易 ${icon('forward')}</button></div>
      <div class="st-paper">${metrics(results)}
      <svg class="st-chart" role="img" aria-label="示例 56 笔平仓交易的累计盈亏曲线" viewBox="0 0 660 184" preserveAspectRatio="none">
        <path d="M0 20H660M0 55H660M0 90H660M0 125H660M0 160H660" stroke="var(--border-default)" fill="none"/>
        <polygon points="0,160 ${points} 660,160" fill="var(--nav-active-icon)" opacity=".08"/>
        <polyline points="${points}" fill="none" stroke="var(--nav-active-icon)" stroke-width="2" vector-effect="non-scaling-stroke"/>
      </svg>
      <div class="st-inline"><span>11月16日</span>逐笔累计<span>12月11日</span></div></div>
      <div class="st-inline"><strong>本周交易分析</strong><button type="button" class="st-link" data-stage-open="period">周期复盘 ${icon('forward')}</button></div>
      ${metrics(results.slice(0, 15))}
    </div>
    <div data-view="period" class="st-page" hidden>
      <div class="st-inline"><strong>2026年 · 12月7日 – 13日</strong>当前阶段</div>
      <h3>本周交易</h3>${metrics(results.slice(0, 15))}
      <h3>本周判断</h3><div class="st-paper"><h4>这周最值得留下的两笔交易</h4><p>周三比特币刚越过前高，我就提前入场。周五 BTC 第二次回踩时，我等到 15 分钟收线才按计划执行。</p>
      <button type="button" class="st-link" data-stage-open="detail" data-id="6">周三 · 提前进场 ${icon('forward')}</button>
      <button type="button" class="st-link" data-stage-open="detail" data-id="0">周五 · 回踩确认 ${icon('forward')}</button></div>
      <h3>下周行动</h3><p>每次入场前，记下确认信号和收线时间。周五逐笔核对入场时间，标记提前进场的记录。</p>
    </div>`
}

function notebook() {
  return `<div data-view="notes" class="st-notes" hidden>
    <div class="st-note-index">${notes.map(([title, body], i) => `<button type="button" data-note="${i}" aria-pressed="${i === 0}"><strong>${title}</strong><span>${body.match(/<p>(.*?)<\/p>/)[1]}</span></button>`).join('')}</div>
    <div class="st-page">${notes.map(([title, body], i) => `<div data-entry="${i}" ${i === 0 ? '' : 'hidden'}><h3>${title}</h3>${body}</div>`).join('')}
    </div>
  </div>`
}

function reader() {
  const example = detail.replace(/<(\/?)h2>/g, '<$1h4>')
    .replace(/src="journal-asset:[^"]+"/, 'src="/assets/btc-retest.png" width="2400" height="930" loading="lazy"')
  return `<div data-view="detail" class="st-page st-reader" hidden>
    <div class="st-inline"><button type="button" class="st-link" data-return>${icon('back')}返回</button>
      <button type="button" class="st-link" data-next>下一条复盘 ${icon('forward')}</button></div>
    <h3 class="st-heading"></h3><p class="st-context"></p>
    <div class="st-insight" hidden><h4>案例洞见</h4><p></p></div>
    <h4>交易复盘</h4><div class="st-paper">
      <div class="st-first">${example}</div>
      <div class="st-other"><h4></h4><p></p><p></p></div>
    </div>
  </div>`
}

export function renderStage() {
  const nav = key => `<button type="button" data-stage="${key}" aria-label="${screens[key]}" title="${screens[key]}"${key === 'journal' ? ' aria-current="page" class="is-active"' : ''}>${icon(key)}<span>${screens[key]}</span></button>`
  return `<div class="hero-stage-frame" data-stage-view="journal">
    <svg width="0" height="0" aria-hidden="true" style="position:absolute"><defs>${Object.entries(paths).map(([name, d]) => `<path id="st-${name}" d="${d}"/>`).join('')}</defs></svg>
    <div class="st-titlebar">
      <div class="st-window"><span class="st-dots" aria-hidden="true"></span>
        <button type="button" class="st-collapse" aria-expanded="true" aria-label="切换侧栏">${icon('sidebar')}</button>
        <button type="button" data-history="-1" aria-label="后退" disabled>${icon('back')}</button><button type="button" data-history="1" aria-label="前进" disabled>${icon('forward')}</button></div>
      <strong class="st-title" aria-live="polite">交易日志</strong>
      <button class="st-search" type="button" data-search aria-expanded="false" aria-label="搜索记录">${icon('search')}</button>
    </div>
    <div class="st-sidebar">
      <div class="st-profile"><img src="/guide/assets/yunkoo.jpg" width="28" height="28" alt=""><strong>Yunkoo</strong>
        <a href="/guide/?lesson=record-first-trade" aria-label="学习记录第一笔交易" title="学习记录第一笔交易">${icon('edit')}</a></div>
      <nav class="hero-stage-nav" aria-label="工作区">
        <p>工作区</p>${['journal', 'cases', 'random', 'stats', 'period'].map(nav).join('')}
        <p>我的空间</p>${nav('notes')}${nav('backtest')}
        ${strategies.map(([key, label]) => `<button type="button" data-strategy="${label}">${icon(key)}${label}</button>`).join('')}
      </nav>
      <a class="st-help" href="/guide/?lesson=risk-maintenance">风险与资料库 ${icon('forward')}</a>
    </div>
    <div class="st-content">${recordList()}${analysis()}${notebook()}${reader()}
      <div data-view="backtest" class="st-page" hidden><h3>回测项目</h3><div class="st-paper"><h4>还没有进行中的项目</h4><p>在桌面端新建回测项目，选择品种和历史开始日期，写下参与规则。项目中的回测记录与实盘交易分开统计。</p><a class="st-link" href="/guide/?lesson=special-records">了解不同记录类型 ${icon('forward')}</a></div></div>
    </div>
  </div>`
}
