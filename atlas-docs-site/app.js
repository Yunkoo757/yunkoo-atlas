import { siteHeader } from './site-shell.js?v=precession';
import { lessons, lessonGroups, searchLessons } from './content.js?v=precession';
import { maintenanceOptions, shortcutRows, sourceCards, teachingStats, teachingTrade } from './data.js?v=precession';
import { icon } from './icons.js?v=precession';

const STORAGE_KEY = 'atlas-teaching-progress-v1';
const chapter = id => lessons.find(lesson => lesson.id === id);
const stepLabels = ['观察', '操作', '理解', '确认'];
const byId = id => document.getElementById(id);
const escapeHtml = text => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const safeStep = value => Number.isInteger(value) && value >= 0 && value < stepLabels.length ? value : 0;
const nativeMac = /Mac/.test(navigator.platform);
const state = load();
const guide = byId('app');
const current = () => chapter(state.lessonId);
const step = () => current().steps[state.stepIndex];
const isComplete = id => state.completedLessons.includes(id);
const progress = () => isComplete(state.lessonId) ? 3 : safeStep(state.lessonProgress[state.lessonId]);
const nextChapter = () => {
  const index = lessons.indexOf(current());
  return [...lessons.slice(index + 1), ...lessons.slice(0, index)].find(l => !isComplete(l.id));
};

function load(resetProgress = false) {
  let saved;
  try {
    if (!resetProgress) saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    // Private windows may disable storage. All lessons also work in memory.
  }
  const demo = saved?.demo;
  const lessonId = chapter(saved?.lessonId)?.id ?? lessons[0].id;
  const migrated = {
    lessonId,
    stepIndex: safeStep(saved?.stepIndex),
    lessonProgress: Object.fromEntries(lessons.map(l => [l.id, safeStep(saved?.lessonProgress?.[l.id])])),
    completedLessons: lessons.filter(l => Array.isArray(saved?.completedLessons) && saved.completedLessons.includes(l.id)).map(l => l.id),
    platform: ['macos', 'windows'].includes(saved?.platform) ? saved.platform : nativeMac ? 'macos' : 'windows',
    quizSelection: saved?.quizSelection ?? null,
    quizCorrect: Boolean(saved?.quizCorrect),
    quizIncorrect: Boolean(saved?.quizIncorrect),
    finished: Boolean(Array.isArray(saved?.completedLessons) && saved.completedLessons.includes(lessonId) && saved.finished !== false),
    demo: {
      ...demo,
      record: { ...demo?.record },
      case: { ...demo?.case },
      detail: { ...demo?.detail, summary: String(demo?.detail?.summary ?? '') },
      review: { ...demo?.review, fact: String(demo?.review?.fact ?? ''), action: String(demo?.review?.action ?? '') },
      shortcut: { ...demo?.shortcut },
      // Two independent activities used to share a single selection.
      sources: { ...(demo?.source ? { [lessonId]: demo.source } : {}), ...demo?.sources },
    },
  };
  const record = migrated.demo.record;
  if (record.strategy === 'qa') record.strategy = 'uncategorized';
  if (record.status && !record.kind) record.kind = 'live';
  if (migrated.demo.review.rating === 'familiar') migrated.demo.review.rating = 'recheck';
  return migrated;
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    byId('progress-note').textContent = '浏览器未开放存储，进度仅保留到本页关闭。';
  }
}

function resetQuiz() {
  Object.assign(state, { quizSelection: null, quizCorrect: false, quizIncorrect: false });
}

function restoreRoute({ direct = false } = {}) {
  const linked = chapter(new URL(location.href).searchParams.get('lesson'));
  const requested = linked ?? chapter(history.state?.lessonId);
  // Links from the product page open the instructions. Reload and history keep the active step.
  if (requested && (requested.id !== state.lessonId || (direct && linked))) {
    state.lessonId = requested.id;
    state.stepIndex = 0;
    state.finished = false;
    resetQuiz();
  }
  if (!direct && history.state?.lessonId === state.lessonId) {
    state.stepIndex = Math.min(safeStep(history.state.stepIndex), progress());
    state.finished = Boolean(history.state.finished && isComplete(state.lessonId));
  }
}

function navigate(id, index, { finished = false, focus = true } = {}) {
  if (!chapter(id)) return;
  const changed = state.lessonId !== id;
  state.lessonId = id;
  state.stepIndex = index ?? (isComplete(id) ? 0 : progress());
  state.lessonProgress[id] = Math.max(state.stepIndex, progress());
  state.finished = finished;
  resetQuiz();
  const url = new URL(location.href);
  url.searchParams.set('lesson', id);
  url.hash = '';
  history[changed ? 'pushState' : 'replaceState']({ lessonId: id, stepIndex: state.stepIndex, finished }, '', url);
  renderPage(focus);
}

function renderMenu() {
  const count = state.completedLessons.length;
  const menu = byId('chapter-list');
  const top = menu.scrollTop;
  const left = menu.scrollLeft;
  menu.innerHTML = lessonGroups.map(group => `
    <section class="map-section">
      <h2>${group.label}</h2>
      <ol>${lessons.filter(l => l.kind === group.id).map(l => `
        <li><a class="map-button" href="?lesson=${l.id}" data-lesson="${l.id}" ${l === current() ? 'aria-current="step"' : ''}>
          <span class="map-number">${l.number}</span><span>${l.navLabel}</span>
          ${isComplete(l.id) ? icon('check', 'sm', '已完成') : ''}
        </a></li>`).join('')}
      </ol>
    </section>`).join('');
  menu.scrollTop = top;
  byId('search-keys').textContent = state.platform === 'macos' ? '⌘ K' : 'Ctrl K';
  byId('done-count').textContent = `${count} / ${lessons.length}`;
  byId('progress').value = count;
  menu.scrollLeft = left;
  const item = menu.querySelector('[aria-current]').getBoundingClientRect();
  const area = menu.getBoundingClientRect();
  if (menu.scrollWidth > menu.clientWidth) {
    if (item.right > area.right) menu.scrollLeft += item.right - area.right;
    if (item.left < area.left) menu.scrollLeft -= area.left - item.left;
  }
  if (menu.scrollHeight > menu.clientHeight) {
    if (item.bottom > area.bottom) menu.scrollTop += item.bottom - area.bottom;
    if (item.top < area.top) menu.scrollTop -= area.top - item.top;
  }
}

function renderPlatformSwitch() {
  return `<div class="platform-switch" role="group" aria-label="快捷键平台">
    ${[['windows', 'Windows'], ['macos', 'macOS']].map(([value, label]) => `
      <button type="button" data-platform="${value}" aria-pressed="${state.platform === value}">
        ${icon(value === 'macos' ? 'apple' : 'monitor', 'sm')}${label}
      </button>`).join('')}
  </div>`;
}

function renderPage(focus = false) {
  const lesson = current();
  document.title = lesson.title + ' · 使用指南 · Trader Atlas';
  renderMenu();
  byId('lesson-main').innerHTML = `
    <header class="lesson-header">
      <div class="lesson-tools">
        <span><span class="guide-label">使用指南 <span aria-hidden="true">/</span></span> 第 ${lesson.number} 章</span>
        ${renderPlatformSwitch()}
      </div>
      <h1 class="lesson-title" tabindex="-1">${lesson.title}</h1>
      <p class="objective">${lesson.objective}</p>
    </header>
    <nav class="step-progress" aria-label="本章步骤">
      ${lesson.steps.map((item, index) => `
        <button type="button" data-step="${index}" ${index > Math.max(1, progress()) ? 'disabled' : ''}
          ${index === state.stepIndex && !state.finished ? 'aria-current="step"' : ''}>
          ${icon(index < progress() || isComplete(lesson.id) ? 'check' : ['eye', 'pointer', 'book', 'checkCircle'][index])}
          ${stepLabels[index]}
        </button>`).join('')}
    </nav>
    <section id="guide-step" aria-labelledby="step-heading">${state.finished ? renderCompletion() : renderStep()}</section>`;
  save();
  if (focus) {
    document.querySelector('.lesson-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function renderCompletion() {
  const next = nextChapter();
  return `
    <h2 id="step-heading">${next ? '本章已完成' : '已完成全部章节'}</h2>
    <p>${step().explanation}</p>
    ${next ? `<p class="next-topic">下一章 · ${next.title}</p><p>${next.objective}</p>` : ''}
    <div class="lesson-footer">
      <button type="button" class="secondary-button" data-review-lesson>回看本章</button>
      ${next
        ? `<button type="button" class="next-button" data-next-lesson>进入下一章 ${icon('arrow')}</button>`
        : '<a href="/#download" class="next-button">下载 Trader Atlas</a>'}
    </div>`;
}

function renderStep() {
  const item = step();
  return `
    <h2 id="step-heading">${item.title}</h2>
    ${(item.body ?? []).map(line => `<p>${line}</p>`).join('')}
    ${item.productView ? `
      <figure class="screenshot-figure">
        <product-shot view="${item.productView}" eager></product-shot>
        <figcaption>Trader Atlas 桌面版 · Yunkoo 示例资料库</figcaption>
      </figure>` : ''}
    ${item.demo ? illustration(item.demo) : ''}
    ${item.action ? `<section class="exercise" aria-label="示例练习">${exercise(item.action)}</section>` : ''}
    ${item.type === 'quiz' ? quiz() : ''}
    <div class="lesson-footer">
      ${state.stepIndex ? `<button type="button" class="back-button" data-previous>${icon('arrow')} 上一步</button>` : '<span class="footer-note">示例练习仅保存在此浏览器</span>'}
      ${item.type === 'quiz' && !state.quizCorrect
        ? `<button type="button" class="next-button" data-quiz-submit ${!state.quizSelection ? 'disabled' : ''}>验证答案</button>`
        : `<button type="button" class="next-button" data-next ${item.action && !ready() ? 'disabled' : ''}>
            ${['开始练习', '继续', '回答问题', '完成本章'][state.stepIndex]} ${icon('arrow')}
          </button>`}
    </div>`;
}

const recordFields = [
  ['instrument', '品种', [['BTCUSDT', 'BTCUSDT'], ['ETHUSDT', 'ETHUSDT']]],
  ['direction', '方向', [['long', '做多'], ['short', '做空']]],
  ['kind', '记录类型', [['live', '实盘'], ['paper', '模拟盘']]],
  ['strategy', '策略', [['uncategorized', '未分类'], ['breakout', '突破确认']]],
];

function ready() {
  const { demo, lessonId } = state;
  switch (step().action) {
    case 'intent': return Boolean(demo.intent);
    case 'recordFields': return recordFields.every(([key]) => demo.record[key]);
    case 'detailFields': return demo.detail.attributes && demo.detail.supplemental && demo.detail.summary.trim();
    case 'reviewFields': return demo.review.completed && demo.review.fact.trim() && demo.review.action.trim();
    case 'caseLink': return demo.case.added && demo.case.sourceViewed;
    case 'statsScope': return Boolean(demo.statsScope);
    case 'reviewRating': return Boolean(demo.review.rating);
    case 'sourceMapping': return lessonId === 'quick-notes' ? demo.sources[lessonId] === 'notes' : Boolean(demo.sources[lessonId]);
    case 'maintenanceChoice': return Boolean(demo.maintenance);
    case 'shortcutPractice': return demo.shortcut.opened;
    default: return true;
  }
}

function table(rows) {
  return `<dl class="examples">${rows.map(([label, text]) => `<div><dt>${label}</dt><dd>${text}</dd></div>`).join('')}</dl>`;
}

function illustration(name) {
  switch (name) {
    case 'flow': return table([['交易日志', '在回踩时记录了当时的截图。'], ['单笔复盘', '对照原计划，发现提前执行了。'], ['案例库', '提炼成错题，标出下次需要检查的条件。']]);
    case 'record-state': return table(recordFields.map(([key, label, values]) => [label, values.find(([id]) => id === state.demo.record[key])?.[1] ?? '未选择']));
    case 'detail-roles': return table([['正文', '记录判断过程，把相关截图放在对应段落。'], ['属性', '核对方向、结果和交易时间，用策略或标签归类。']]);
    case 'review-editor': return table([['事实', '我在预定的确认时间之前执行了计划。'], ['下一次动作', '在截图旁记录计划时间和实际执行时间，盘后逐笔核对。']]);
    case 'note-actions': return table([['保留随记', '今天有点着急，频繁切换不同周期看盘。'], ['转为交易', '已有具体品种和方向，想整理成一条交易计划。'], ['转为案例', '这段观察值得反复回看，想整理成一篇案例。']]);
    case 'stats-reading': return metrics();
    case 'source-rule': return table(sourceCards.map(card => [card.label, card.scope]));
    case 'maintenance-rule': return table(maintenanceOptions.map(item => [item.label, item.action]));
    case 'maintenance-steps': return table([['核对目标', '当前打开的是要恢复的资料库吗？'], ['检查归档', '备份时间、文件和内容与预期一致吗？'], ['保留副本', '现有数据已另行备份，且备份可用吗？']]);
    case 'settings-rule': return table(shortcutRows.map(row => [row.label, `<kbd>${row[state.platform]}</kbd>`]));
    case 'download': return `<a class="guide-link" href="/#download">查看桌面版下载选项 ${icon('arrow')}</a>`;
    default: return '';
  }
}

function metrics() {
  const stats = teachingStats[state.demo.statsScope] ?? teachingStats.live;
  return `<div class="metrics" aria-live="polite">
    <dl><div><dt>已平仓交易</dt><dd>${stats.trades} 笔</dd></div>
    <div><dt>胜率</dt><dd>${(stats.wins / stats.trades * 100).toFixed(1)}%</dd></div>
    <div><dt>总 R</dt><dd>${stats.result}</dd></div></dl>
    <p>${stats.label} · ${stats.note}</p></div>`;
}

function choices(items, selected, field = '') {
  return `<div class="choices">${items.map(([id, label, detail]) => `
    <button type="button" class="demo-choice" data-demo-option="${step().action}" data-field="${field}" data-value="${id}" aria-pressed="${selected === id}">
      <strong>${label}</strong>${detail ? `<span>${detail}</span>` : ''}
    </button>`).join('')}</div>`;
}

function feedback(text) {
  return text ? `<p class="feedback" role="status">${text}</p>` : '';
}

function exercise(action) {
  const { demo, lessonId } = state;
  switch (action) {
    case 'intent':
      return choices([
        ['process', '改进执行', '核对计划和实际执行的差异'],
        ['memory', '积累案例', '找回值得反复看的情境'],
        ['risk', '管理风险', '回看每周的风控评分'],
      ], demo.intent) + feedback({
        process: '练习时写下原计划和实际动作，盘后对照这两条记录。',
        memory: '先保存原交易的截图，提炼案例时再标出关键差异。',
        risk: '从一笔记录里的仓位和止损信息开始，周末再整理自评。',
      }[demo.intent]);
    case 'recordFields':
      return `<div class="fields">${recordFields.map(([key, label, values]) => `
        <fieldset><legend>${label}</legend>${choices(values, demo.record[key], key)}</fieldset>`).join('')}</div>`;
    case 'detailFields':
      return `<button type="button" class="secondary-button" data-demo-action="open-attributes" aria-expanded="${!!demo.detail.attributes}">属性栏 ${icon('chevron')}</button>
        ${demo.detail.attributes ? table([['品种', teachingTrade.symbol], ['方向', '做多']]) : ''}
        <label>现场摘要<textarea data-input="detailSummary" placeholder="用一句话描述截图中的变化">${escapeHtml(demo.detail.summary)}</textarea></label>
        <button type="button" class="secondary-button" data-demo-action="open-supplement" aria-expanded="${!!demo.detail.supplemental}">补充信息 ${icon('chevron')}</button>
        ${demo.detail.supplemental ? table([['市场叙事', '横盘后出现快速拉升。'], ['心理状态', '担心错过，提前行动。']]) : ''}`;
    case 'reviewFields':
      return `<div class="fields">
        <label>事实<textarea data-input="reviewFact" placeholder="当时发生了什么？">${escapeHtml(demo.review.fact)}</textarea></label>
        <label>下一次动作<textarea data-input="reviewAction" placeholder="下次如何检查？">${escapeHtml(demo.review.action)}</textarea></label>
      </div>
      <button type="button" class="secondary-button" data-demo-action="complete-review" ${!demo.review.fact.trim() || !demo.review.action.trim() || demo.review.completed ? 'disabled' : ''}>${demo.review.completed ? '已复盘' : '完成复盘'}</button>`;
    case 'caseLink':
      return `${table([['交易日志', teachingTrade.ref + ' · ' + teachingTrade.symbol]])}
        <button type="button" class="secondary-button" data-demo-action="add-case" ${demo.case.added ? 'disabled' : ''}>${demo.case.added ? '已提炼为案例' : '提炼为案例'}</button>
        ${demo.case.added ? `${table([['案例库', 'CAS-1 · 提前执行的原因']])}<button type="button" class="secondary-button" data-demo-action="view-source">查看原交易 ${icon('arrow')}</button>` : ''}
        ${demo.case.sourceViewed ? feedback(`来源交易 · ${teachingTrade.ref} · ${teachingTrade.symbol} · 做多`) : ''}`;
    case 'statsScope':
      return choices(Object.entries(teachingStats).map(([id, item]) => [id, item.label]), demo.statsScope) + (demo.statsScope ? metrics() : '');
    case 'reviewRating':
      return choices([
        ['unfamiliar', '还没掌握', '3 天后再看'],
        ['recheck', '基本理解', '7 天后复看'],
        ['mastered', '已经掌握', '完成本条'],
      ], demo.review.rating) + feedback(demo.review.rating && (demo.review.rating === 'recheck' ? '「基本理解」会安排 7 天后复看，符合这个例子。' : '如果希望下周再看，可改选「基本理解」。'));
    case 'sourceMapping': {
      const notes = lessonId === 'quick-notes';
      const selected = demo.sources[lessonId];
      const cards = notes ? sourceCards.slice(0, 4) : sourceCards;
      const match = cards.find(item => item.id === selected);
      return choices(cards.map(item => [item.id, item.label, item.description]), selected)
        + feedback(match && (notes && !ready() ? '这次只有感受，没有具体的交易机会。试试「随记」。' : match.scope));
    }
    case 'maintenanceChoice':
      return choices(maintenanceOptions.map(item => [item.id, item.label, item.action]), demo.maintenance)
        + feedback(maintenanceOptions.find(item => item.id === demo.maintenance)?.description);
    case 'shortcutPractice':
      return `<button type="button" class="secondary-button" data-demo-action="open-command" aria-expanded="${!!demo.shortcut.opened}">
        打开命令面板 <kbd>${shortcutRows[0][state.platform]}</kbd></button>
        ${demo.shortcut.opened ? table(shortcutRows.slice(1).map(row => [row.label, `<kbd>${row[state.platform]}</kbd>`])) : ''}`;
    default: return '';
  }
}

function quiz() {
  return `<div class="quiz-options" role="radiogroup" aria-labelledby="step-heading">
    ${step().options.map((option, i) => {
      const selected = state.quizSelection === option.value;
      return `<button type="button" class="quiz-option" role="radio" data-quiz-option="${option.value}"
        aria-checked="${selected}" tabindex="${state.quizSelection ? selected ? 0 : -1 : i ? -1 : 0}">
        ${option.label}
      </button>`;
    }).join('')}
    ${state.quizCorrect ? feedback(step().explanation) : ''}
    ${state.quizIncorrect ? '<p role="alert">再试一次。可以回到上一步查看示例。</p>' : ''}
  </div>`;
}

guide.innerHTML = `
  ${siteHeader('guide')}
  <div class="site-layout">
    <aside class="learning-map" aria-label="学习路径">
      <button type="button" data-search-toggle aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">
        ${icon('search')} 搜索章节 <kbd id="search-keys" aria-hidden="true"></kbd>
      </button>
      <nav id="chapter-list" aria-label="章节目录"></nav>
      <div class="map-footer">
        <div>学习进度 <span id="done-count"></span></div>
        <progress id="progress" aria-label="已完成的章节" max="${lessons.length}"></progress>
        <p id="progress-note">进度仅保存在此浏览器</p>
        <button type="button" data-reset aria-haspopup="dialog">${icon('rotate', 'sm')} 重置进度</button>
      </div>
    </aside>
    <main id="lesson-main" class="lesson-stage" tabindex="-1"></main>
  </div>
  <dialog class="search-dialog" id="search" aria-labelledby="search-heading">
    <header><h2 id="search-heading">搜索章节</h2><button type="button" data-close-search aria-label="关闭搜索">${icon('close')}</button></header>
    <input type="search" id="search-input" data-search-input aria-label="搜索关键词" autofocus placeholder="查找交易日志、复盘、备份…">
    <div class="search-results"></div>
  </dialog>
  <dialog id="reset" class="reset-dialog" aria-labelledby="reset-heading">
    <header><h2 id="reset-heading">重置学习进度？</h2><button type="button" data-close-reset aria-label="关闭确认">${icon('close')}</button></header>
    <p>将清除当前浏览器保存的章节进度、练习选择和输入内容。桌面客户端的资料库不受影响。</p>
    <div class="reset-actions">
      <button type="button" class="secondary-button" data-close-reset autofocus>取消</button>
      <button type="button" class="next-button" data-confirm-reset>清除并重新开始</button>
    </div>
  </dialog>`;

const search = byId('search');
const reset = byId('reset');
const searchInput = byId('search-input');
const results = search.querySelector('.search-results');

function showResults() {
  const matches = searchLessons(searchInput.value);
  results.innerHTML = matches.length ? matches.map(l => `
    <button type="button" class="search-result" data-search-result="${l.id}">
      <span>${l.number}</span><span><strong>${l.title}</strong><small>${l.searchDescription}</small></span>
    </button>`).join('') : '<p class="empty-result" role="status">没有找到匹配章节。试试「复盘」「数据」或「快捷键」。</p>';
  results.scrollTop = 0;
}

function openSearch() {
  if (reset.open) return;
  searchInput.value = '';
  showResults();
  search.showModal();
  searchInput.focus();
}

for (const dialog of [search, reset]) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
}

function updateExercise(button) {
  const panel = byId('guide-step');
  const selectors = [...button.attributes].filter(a => a.name.startsWith('data-')).map(a => `[${a.name}="${a.value}"]`).join('');
  panel.innerHTML = renderStep();
  const replacement = panel.querySelector(selectors);
  const fallback = panel.querySelector('[data-demo-action="view-source"], [data-next], [data-quiz-option][aria-checked=true]');
  (replacement && !replacement.disabled ? replacement : fallback)?.focus({ preventScroll: true });
  save();
}

function selectOption(button) {
  const { demo } = state;
  const { demoOption, value, field } = button.dataset;
  switch (demoOption) {
    case 'intent': demo.intent = value; break;
    case 'recordFields': demo.record[field] = value; break;
    case 'statsScope': demo.statsScope = value; break;
    case 'reviewRating': demo.review.rating = value; break;
    case 'sourceMapping': demo.sources[state.lessonId] = value; break;
    case 'maintenanceChoice': demo.maintenance = value; break;
  }
  updateExercise(button);
}

function runAction(button) {
  const { demo } = state;
  switch (button.dataset.demoAction) {
    case 'open-attributes': demo.detail.attributes = !demo.detail.attributes; break;
    case 'open-supplement': demo.detail.supplemental = !demo.detail.supplemental; break;
    case 'complete-review': demo.review.completed = true; break;
    case 'add-case': demo.case.added = true; break;
    case 'view-source': demo.case.sourceViewed = true; break;
    case 'open-command': demo.shortcut.opened = !demo.shortcut.opened; break;
  }
  updateExercise(button);
}

guide.addEventListener('click', event => {
  const button = event.target.closest('button, a[data-lesson]');
  if (!button || button.disabled || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const data = button.dataset;
  if (data.lesson) {
    event.preventDefault();
    navigate(data.lesson);
  } else if (data.searchToggle !== undefined) openSearch();
  else if (data.closeSearch !== undefined) search.close();
  else if (data.reset !== undefined) reset.showModal();
  else if (data.closeReset !== undefined) reset.close();
  else if (data.confirmReset !== undefined) {
    reset.close();
    const platform = state.platform;
    Object.assign(state, load(true), { platform });
    navigate(lessons[0].id, 0);
  } else if (data.searchResult) {
    search.close();
    navigate(data.searchResult);
  } else if (data.platform) {
    if (state.platform === data.platform) return;
    state.platform = data.platform;
    state.demo.shortcut.platform = data.platform;
    if (state.lessonId === 'settings-efficiency') {
      renderPage();
      guide.querySelector(`[data-platform="${data.platform}"]`).focus({ preventScroll: true });
    } else {
      byId('search-keys').textContent = state.platform === 'macos' ? '⌘ K' : 'Ctrl K';
      guide.querySelectorAll('[data-platform]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      save();
    }
  } else if (data.demoOption) selectOption(button);
  else if (data.demoAction) runAction(button);
  else if (data.quizOption) {
    resetQuiz();
    state.quizSelection = data.quizOption;
    updateExercise(button);
  } else if (data.quizSubmit !== undefined) {
    state.quizCorrect = step().options.some(o => o.value === state.quizSelection && o.correct);
    state.quizIncorrect = !state.quizCorrect;
    updateExercise(button);
  } else if (data.next !== undefined) {
    const finished = step().type === 'quiz';
    if (finished && !state.quizCorrect) return;
    if (finished && !isComplete(state.lessonId)) state.completedLessons.push(state.lessonId);
    navigate(state.lessonId, finished ? 3 : state.stepIndex + 1, { finished });
  } else if (data.step !== undefined) navigate(state.lessonId, Number(data.step));
  else if (data.previous !== undefined) navigate(state.lessonId, state.stepIndex - 1);
  else if (data.nextLesson !== undefined) navigate(nextChapter().id);
  else if (data.reviewLesson !== undefined) navigate(state.lessonId, 0);
});

searchInput.addEventListener('input', showResults);

guide.addEventListener('input', event => {
  const field = event.target.dataset.input;
  if (!field) return;
  const { demo } = state;
  if (field === 'detailSummary') demo.detail.summary = event.target.value;
  else {
    demo.review[field === 'reviewFact' ? 'fact' : 'action'] = event.target.value;
    demo.review.completed = false;
    const button = guide.querySelector('[data-demo-action="complete-review"]');
    button.disabled = !demo.review.fact.trim() || !demo.review.action.trim();
    button.textContent = '完成复盘';
  }
  guide.querySelector('[data-next]').disabled = !ready();
  save();
});

document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !reset.open) {
    event.preventDefault();
    if (search.open) searchInput.select();
    else openSearch();
  } else if (search.open) {
    const items = [...results.querySelectorAll('button')];
    const index = items.indexOf(event.target);
    if (event.key === 'Enter' && event.target === searchInput) {
      event.preventDefault();
      items[0]?.click();
    } else if (items.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const next = index + (event.key === 'ArrowDown' ? 1 : -1);
      if (index === -1 && next < 0) items.at(-1).focus();
      else (items[next] ?? searchInput).focus();
    }
  } else if (event.target.matches('[data-quiz-option]') && ['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(event.key)) {
    event.preventDefault();
    const options = [...guide.querySelectorAll('[data-quiz-option]')];
    const delta = ['ArrowDown','ArrowRight'].includes(event.key) ? 1 : -1;
    options[(options.indexOf(event.target) + delta + options.length) % options.length].click();
  }
});

window.addEventListener('popstate', () => {
  search.close();
  reset.close();
  restoreRoute();
  renderPage(true);
});

restoreRoute({ direct: performance.getEntriesByType('navigation')[0]?.type === 'navigate' });
history.replaceState({ lessonId: state.lessonId, stepIndex: state.stepIndex, finished: state.finished }, '');
renderPage();
