import { readFileSync } from 'node:fs'
import { icon } from '../atlas-docs-site/icons.js'
import { siteBrand, siteHeader } from '../atlas-docs-site/site-shell.js'
import { renderStage } from './stage.mjs'

const features = [
  ['book', '交易日志', '把入场依据、策略和图表存进同一笔记录。按品种、标签或日期找回它。', 'record-first-trade'],
  ['target', '单笔复盘', '对照当时的计划和最终执行，标出提前进场、过早离场等具体偏差。', 'complete-review'],
  ['chart', '统计分析', '分阶段看累计盈亏、胜率和 R 倍数分布，再回到对应的交易。', 'read-statistics'],
  ['calendar', '周期复盘', '核对本周交易，记下做得好的一笔，给下周留一个能验证的改进。', 'review-loop'],
  ['layers', '案例库', '把值得重看的交易提炼为案例，按类型和掌握程度整理。', 'case-library'],
  ['rotate', '随机复盘', '抽取旧案例，重新判断当时的选择，再记录这一次的掌握程度。', 'review-loop'],
  ['note', '随记', '盘中写下观察，盘后补充图表。想法成形了，再转为交易或案例。', 'quick-notes'],
  ['case', '回测项目', '用历史行情检验同一套规则。单独记录参与情况与结果，和实盘分开统计。', 'special-records'],
  ['database', '风险与资料库', '设置风险额度，查看备份状态，换电脑时连同原始图片一起迁移。', 'risk-maintenance'],
]
const gallery = [
  ['detail', '单笔复盘', '把进场时的图表放回记录里，对照实际执行与当时的判断。', 'complete-review'],
  ['stats', '统计分析', '从累计盈亏看到策略表现，再检查哪些交易影响了结果。', 'read-statistics'],
  ['period', '周期复盘', '核对本周交易，写下下周要改变的动作和验收标准。', 'review-loop'],
  ['cases', '案例库', '挑出反复出现的错题，集中回看当时的判断。', 'case-library'],
  ['board', '案例看板', '把错过、盈利、保本和亏损的案例放在一起对照。', 'case-library'],
  ['random', '随机复盘', '抽取一个旧案例，结合原始记录重新判断。', 'review-loop'],
  ['notes', '随记', '把临盘观察和盘后思考留在一起，重要笔记可以置顶。', 'quick-notes'],
]

// Verified public release, independent of the development version.
const version = '1.5.23'
const installers = [
  ['windows', 'Windows', 'x64', 'win-x64.exe'],
  ['apple', 'macOS', 'Apple 芯片', 'mac-arm64.dmg'],
  ['apple', 'macOS', 'Intel', 'mac-x64.dmg'],
]
const release = 'https://github.com/Yunkoo757/yunkoo-atlas/releases'
const join = (rows, render) => rows.map(render).join('\n')

export function renderHome() {
  const parts = {
    header: siteHeader(),
    stage: renderStage(),
    brand: siteBrand(),
    version: 'v' + version,
    features: join(features, ([symbol, title, body, lesson]) => `
      <article>
        <a href="/guide/?lesson=${lesson}" aria-label="${title}使用指南">
          <h3>${icon(symbol, 20)}${title}${icon('external')}</h3>
          <p>${body}</p>
        </a>
      </article>`),
    tabs: join(gallery, ([key, title, caption, lesson], i) => `
      <button type="button" role="tab" id="tab-${key}" data-tab="${key}" data-lesson="${lesson}"
        data-caption="${caption}" aria-controls="preview-panel" aria-selected="${!i}" tabindex="${i ? -1 : 0}">${title}</button>`),
    'first-caption': gallery[0][2],
    installers: join(installers, ([symbol, platform, arch, suffix]) => `
      <a class="installer" data-installer="${suffix}" href="${release}/download/v${version}/Trader-Atlas-${version}-${suffix}">
        ${icon(symbol, 25)}<span>${platform}<small>${arch} · ${suffix.split('.')[1].toUpperCase()}</small></span>${icon('download', 18)}
      </a>`),
  }
  const template = readFileSync(new URL('index.html', import.meta.url), 'utf8')
  return template
    .replace(/{{(\w+)}}/g, (_, name) => icon(['left', 'down'].includes(name) ? 'arrow' : name))
    .replace(/<!-- ([\w-]+) -->/g, (_, key) => {
      if (!Object.hasOwn(parts, key)) throw new Error('Unknown website template part: ' + key)
      return parts[key]
    })
}
