// 固定一段虚构的交易日历。复盘、图表、随记和列表共用同一组演示数据。
export const reviewWeek = '2026-12-07'
export const noteTitle = '本周复盘：等这根 K 线走完'
export const journalChartId = 'showcase-btc-retest'
const chart = '<img src="journal-asset://' + journalChartId + '" alt="BTCUSDT 15 分钟回踩示例图">'
export const detail = '<h2>为什么等到第二次回踩？</h2>' +
  '<p>第一次下探时，价格还在区间里。第二次回踩没有跌破前一次的低点，15 分钟收线重新站上 96,200。</p>' +
  chart + '<h2>执行记录</h2><p>在 96,240 按计划入场，初始止损放在 95,740。回看 18:00 的回落，原先的判断仍然成立，我保留了原止损。</p>' +
  '<h2>下次复盘</h2><p>把收线前的截图也留下来，对照当时能看到的信息。</p>'

export const symbols = [
  // 品种、价格、头寸、最小报价精度
  ['BTCUSDT', 96240, 0.2, 0], ['XAUUSD', 3821.5, 10, 2], ['EURUSD', 1.16452, 50000, 5],
  ['ETHUSDT', 3384, 4, 2], ['GBPUSD', 1.34562, 50000, 5], ['SOLUSDT', 144.75, 50, 2],
]
export const setups = [
  ['回踩确认', '前高回踩后收回，先把支撑失效的位置标出来。'],
  ['区间上沿', '价格回到昨天的区间上沿，记录第一次接触后的反应。'],
  ['结构突破', '记录收盘时的位置，区分刺穿前高和站稳前高。'],
  ['开盘观察', '开盘后的第一段波动很快，等第二次测试再复核计划。'],
  ['前低反应', '价格接近前低时，检查上一段走势有没有明显放缓。'],
  ['趋势跟随', '记录回撤幅度，对照进场前标注的无效区。'],
]
export const mistakes = ['提前进场', '离场过早', '追价', '漏设提醒']
export const notes = [
  [noteTitle, '<h2>盘中观察</h2><p>周一和周三，我都在 15 分钟收线前做了决定。把截图并排放在一起，才看见两次进场都发生在区间内部。</p>' +
    '<h2>周五做对了什么？</h2><p>第一次回踩时先写下预期。第二次回踩形成更高的低点，我才把观察改成交易计划。</p>' +
    '<ul><li>保留第一次触碰关键位时的截图。</li><li>写下什么情况会让我放弃这笔交易。</li></ul>' +
    '<h2>下周的一个调整</h2><p>在入场记录里写清收线时间。周五回看，数一数还有几次提前进场。</p>'],
  ['盘中观察：第二次回踩', '<p>10:45，价格第一次回落到早盘区间上沿，等下一根收线。</p>'],
  ['两次提前进场的共同点', '<p>都发生在突破后第一根回落里，尚未等到收线。</p>'],
  ['伦敦盘前的三道问题', '<p>关键位置在哪？什么条件会失效？今天还有多少风险额度？</p>'],
  ['错过行情后，先记下当时的判断', '<p>提醒没有响和主动放弃，应该分开记录。</p>'],
  ['如何整理一组相似的案例', '<p>按进场依据分类，再补上当时的观察和疑问。</p>'],
  ['月初回看：出场节奏', '<p>挑出三笔离场前改过计划的交易，看看修改的依据。</p>'],
]

// null 表示错过机会，不参与收益统计。每个交易日依次安排亚洲、伦敦时段的记录。
export const results = [
  1.6, -1, 0.7, 0, 1.2, -0.6, -1, 2.1, null, 0.4, -0.8, 1.3, 0, -1, 0.6,
  1.8, null, -1, -0.7, 0.9, -0.8, 0, 1.4, null, 1.2, -0.7, 1.6, 0, -1, 0.4,
  -0.5, -0.9, 1.4, -1, 0.7, 0.6, 2.2, -0.6, 1.1, 0, -0.7, null, 1.7, -1, -0.7,
  -0.9, 1.2, 0.5, -1, 0.9, 1.4, 0, -0.5, -1, 0.8, 1.1, 1.2, -0.4, -0.6, 1.3,
]
export const caseIds = [0, 1, 2, 3, 7, 8, 10, 12, 13, 15, 16, 21, 23, 25, 27, 28, 41]

export function sampleRow(index) {
  const dayIndex = Math.floor(index / 3)
  const offset = dayIndex + 2 * Math.floor(dayIndex / 5)
  const day = new Date(Date.UTC(2026, 11, 11 - offset)).toISOString().slice(0, 10)
  const r = results[index]
  const instrument = (index + Math.floor(index / 11)) % symbols.length
  const [symbol, price, size, precision] = symbols[instrument]
  const side = [0, 2, 3, 6].includes(index % 7) ? 'long' : 'short'
  const status = r === null ? 'missed' : r > 0 ? 'win' : r < 0 ? 'loss' : 'breakeven'
  const session = index % 3 === 0 ? '伦敦' : '亚洲'
  const [tag, idea] = setups[(index + Math.floor(index / 8)) % setups.length]
  const mistakeTags = r === null ? ['漏设提醒'] : r < 0 ? [mistakes[index === 6 ? 0 : (index + 2) % 3]] : []
  const strategyIndex = (index + Math.floor(index / 7)) % 4
  const timeframe = ['15M', '1H', '15M', '4H', '1H'][index % 5]
  return { day, dayIndex, instrument, symbol, price, size, precision, side, status, session, tag,
    idea, mistakeTags, strategyIndex, timeframe }
}
