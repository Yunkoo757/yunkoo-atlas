// 取景坐标使用 4320 × 2880 原图像素。只在官网切出重点，指南默认保留完整窗口。
const views = {
  journal: { title: '交易日志，按月查看品种、策略、错因与 R 倍数', crop: [732, 120, 3564] },
  cases: { title: '案例库，按类型和掌握程度筛选案例', crop: [732, 120, 3564] },
  board: { title: '案例看板，按错过、盈利、保本和亏损分列', crop: [732, 0, 3552] },
  detail: { title: '单笔复盘，结合回踩图和交易属性回看执行记录', crop: [756, 420, 3528] },
  notes: { title: '随记，记录盘中观察和下周调整', crop: [1584, 126, 2700] },
  stats: { title: '统计分析，查看累计盈亏、策略表现与 R 倍数分布', crop: [744, 275, 3552] },
  period: { title: '周期复盘，核对本周交易并写下行动和验收标准', crop: [768, 123, 3510] },
  random: { title: '随机复盘，对照案例洞见与来源交易的图文记录', crop: [732, 170, 3564] },
}
const revision = '5e2fa1c1'
const stageCrop = [0, 0, 4320]

class ProductShot extends HTMLElement {
  static observedAttributes = ['view', 'framing', 'eager']

  constructor() {
    super()
    this.attachShadow({ mode: 'open' })
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; position: relative; aspect-ratio: 3/2; overflow: hidden; border-radius: var(--atlas-radius-media); background: var(--atlas-bg) }
        :host([framing="focus"]), :host([framing="stage"]) { aspect-ratio: var(--atlas-shot-focus-ratio, 16/9) }
        img { position: absolute; display: block; height: auto; max-width: none; pointer-events: none; user-select: none; -webkit-user-drag: none }
      </style>
      <img width="4320" height="2880" draggable="false" decoding="async">
    `
    this.image = this.shadowRoot.querySelector('img')
  }

  connectedCallback() { this.render() }
  attributeChangedCallback() { if (this.isConnected) this.render() }

  render() {
    const key = this.getAttribute('view') || 'cases'
    if (!Object.hasOwn(views, key)) return
    const { title, crop } = views[key]
    const framing = this.getAttribute('framing')
    const cropped = framing === 'focus' || framing === 'stage'
    const [x, y, width] = framing === 'focus' ? crop : stageCrop
    const image = this.image
    image.style.width = (4320 / width * 100) + '%'
    image.style.left = (-x / width * 100) + '%'
    image.style.top = (-y / (width * 9 / 16) * 100) + '%'
    image.alt = 'Trader Atlas ' + title + '（Yunkoo 示例数据，' + (cropped ? '界面局部' : '完整工作台') + '）'
    image.loading = this.hasAttribute('eager') ? 'eager' : 'lazy'
    const url = new URL('assets/product/showcase/' + key + '.png', import.meta.url)
    url.searchParams.set('v', revision)
    if (image.src !== url.href) image.src = url.href
  }
}

customElements.define('product-shot', ProductShot)
