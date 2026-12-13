import assert from 'node:assert/strict';
import { lessons, searchLessons } from './content.js';
import { readFileSync } from 'node:fs';

const ids = new Set(lessons.map(lesson => lesson.id));
assert.equal(lessons.length, 11, '教学站应包含 11 个章节');
assert.equal(ids.size, lessons.length, '章节 ID 必须唯一');
const manifest = JSON.parse(readFileSync(new URL('assets/product/showcase/manifest.json', import.meta.url), 'utf8'));
const views = new Set();

for (const [index, lesson] of lessons.entries()) {
  assert.equal(lesson.number, String(index + 1).padStart(2, '0'));
  assert.deepEqual(lesson.steps.map(step => step.type), ['observe', 'operate', 'understand', 'quiz']);
  assert(lesson.title && lesson.objective && lesson.searchDescription);
  for (const step of lesson.steps) {
    assert(step.title && (step.type === 'quiz' || step.body.length));
    if (step.productView) views.add(step.productView);
  }
  assert(lesson.steps[1].action, `${lesson.id} 缺少练习`);
  const quiz = lesson.steps[3];
  assert.equal(quiz.options.filter(o => o.correct).length, 1);
  assert.equal(new Set(quiz.options.map(o => o.value)).size, quiz.options.length);
  assert(searchLessons(lesson.searchDescription).includes(lesson));
  for (const prerequisite of lesson.prerequisite ?? []) assert(ids.has(prerequisite));
}

assert.deepEqual(views, new Set(manifest.captures.map(shot => shot.key)), '每个客户端实拍视图应有对应章节');
assert.deepEqual(new Set(searchLessons('').map(lesson => lesson.id)), ids);
assert.equal(searchLessons('')[0].id, 'quick-notes');
assert.deepEqual(searchLessons('  aTLaS  ').map(lesson => lesson.id), ['orientation']);
assert.deepEqual(searchLessons('置顶').map(lesson => lesson.id), ['quick-notes']);
assert.equal(searchLessons('CSV 备份')[0].id, 'risk-maintenance');
assert.equal(searchLessons('错题 看板')[0].id, 'case-library');
assert.equal(searchLessons('平仓日期 统计周期')[0].id, 'read-statistics');
assert.deepEqual(searchLessons('这个章节不存在'), []);
console.log('PASS: 11 chapters, 44 steps, 8 showcase views and search index.');

if (process.argv.includes('--browser')) {
  const { chromium } = await import('playwright');
  const base = new URL('/guide/', process.env.ATLAS_WEBSITE_BASE_URL || 'http://127.0.0.1:4175');
  assert(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), '教学站验证仅允许独立本地预览');
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    for (const [width, height] of [[1440, 900], [960, 640]]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
      page.setDefaultTimeout(4000);
      page.on('pageerror', e => errors.push(e.message));
      page.on('response', response => { if (response.status() >= 400) errors.push(response.url()); });
      const find = selector => page.locator(selector);
      const click = selector => find(selector).click();
      const checkStep = async index => {
        assert.equal(await find('.step-progress [aria-current]').getAttribute('data-step'), String(index));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (await find('product-shot img').count()) await find('product-shot img').evaluate(img => img.decode());
      };
      await page.goto(base.href);
      await click('[data-lesson=case-library]');
      await page.goBack();
      assert.equal(await find('.map-button[aria-current]').getAttribute('data-lesson'), 'orientation');
      await page.goForward();
      assert.equal(await find('.map-button[aria-current]').getAttribute('data-lesson'), 'case-library');
      await click('[data-search-toggle]');
      const input = find('[data-search-input]');
      const original = await input.elementHandle();
      await input.fill('没有此结果');
      await find('.empty-result').waitFor();
      await input.fill('置顶');
      assert(await original.evaluate(element => element === document.activeElement));
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.equal(new URL(page.url()).searchParams.get('lesson'), 'quick-notes');
      await click('[data-search-toggle]');
      await page.keyboard.press('Escape');
      assert(await find('[data-search-toggle]').evaluate(button => button === document.activeElement));

      for (const lesson of lessons) {
        await click(`[data-lesson="${lesson.id}"]`);
        await checkStep(0);
        await click('[data-next]');
        await checkStep(1);
        const action = name => click(`[data-demo-action="${name}"]`);
        const select = name => click(`[data-value="${name}"]`);
        switch (lesson.steps[1].action) {
          case 'intent': await select('process'); break;
          case 'recordFields':
            for (const value of ['BTCUSDT', 'long', 'paper', 'breakout']) await select(value);
            break;
          case 'detailFields':
            await action('open-attributes');
            await find('textarea').fill('盘中观察 <示例>');
            await action('open-supplement');
            await page.reload();
            assert.equal(await find('textarea').inputValue(), '盘中观察 <示例>');
            break;
          case 'reviewFields':
            await find('[data-input=reviewFact]').fill('提前行动');
            await find('[data-input=reviewAction]').fill('核对时间');
            await action('complete-review');
            await find('[data-input=reviewFact]').fill('提前执行');
            assert(await find('[data-next]').isDisabled());
            await action('complete-review');
            break;
          case 'caseLink': await action('add-case'); await action('view-source'); break;
          case 'statsScope': await select('paper'); await select('all'); break;
          case 'reviewRating': await select('recheck'); break;
          case 'sourceMapping':
            await select('live');
            if (lesson.id === 'quick-notes') {
              assert(await find('[data-next]').isDisabled());
              await select('notes');
            }
            break;
          case 'maintenanceChoice': await select('backup'); break;
          case 'shortcutPractice':
            await click('[data-platform=windows]');
            await find('.exercise').getByText('Ctrl + K').waitFor();
            await click('[data-platform=macos]');
            await action('open-command');
            break;
          default: assert.fail(lesson.id);
        }
        await click('[data-next]');
        await checkStep(2);
        await click('[data-next]');
        await checkStep(3);
        const quiz = lesson.steps[3].options;
        await click(`[data-quiz-option="${quiz.find(o => !o.correct).value}"]`);
        await click('[data-quiz-submit]');
        await find('[role=alert]').waitFor();
        await click(`[data-quiz-option="${quiz.find(o => o.correct).value}"]`);
        await click('[data-quiz-submit]');
        await click('[data-next]');
        assert.equal(await find('#done-count').textContent(), `${lessons.indexOf(lesson) + 1} / 11`);
      }
      await click('[data-review-lesson]');
      assert.equal(await find('#done-count').textContent(), '11 / 11');
      await click('[data-reset]');
      await page.keyboard.press('Escape');
      assert.equal(await find('#done-count').textContent(), '11 / 11');
      await click('[data-reset]');
      await click('[data-confirm-reset]');
      assert.equal(await find('#done-count').textContent(), '0 / 11');
      await page.close();
      console.log('PASS: full guide path, search, history, reload, quiz retry, review and reset at', width);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
