import { captureStoreForPersistence } from '@/store/persistedRevision'
import { waitFor } from '../test/browserTiming'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Trade } from '@/data/trades'
import { activeRiskPolicy } from '@/lib/activeRiskPolicy'
import { applySnapshotToStore } from '@/lib/snapshotStore'
import { matchesStageScope } from '@/lib/stageArchive'
import { forLiveStage, riskSetupStateForStage } from '@/test/fixtures/stageRisk'
import { getTradingDayKey } from '@/lib/periods'
import { StageOwnershipRepairView } from '@/views/StageOwnershipRepairView'
import { StageOwnershipHealthEntry } from '@/views/settings/DataSettingsPanel'
import { StorageRevisionConflictError } from '@/storage/adapter'
import { disablePersistWrites, enablePersistWrites, flushPersistNow, hasPendingChanges, setPreFlushCallback } from '@/storage/persist'
import { getStorage } from '@/storage/provider'
import { createFullPersistedSnapshotFixture } from '@/storage/fixtures/fullPersistedSnapshot'
import type { PersistedSnapshot } from '@/storage/types'
import { assertValidPersistedSnapshot } from '@/storage/snapshotValidation'
import { useStore } from '@/store/useStore'
import { useSaveStatus } from '@/store/saveStatus'
import {
  noteDraftKey,
  flushNoteDraftsToStore,
  flushNoteDraftToStore,
  hasNoteDraft,
  resetNoteDraftsForTests,
  setNoteDraft,
} from '@/storage/noteDrafts'
import '@/styles/tokens.css'
import '@/styles/global.css'
import '@/views/settings/SettingsLayout.css'

declare global {
  interface Window {
    __stageOwnershipRepairViewBrowserTest?: Promise<void>
    __atlasBrowserAllowedErrors?: string[]
  }
}

window.__atlasBrowserAllowedErrors = [
  'Persist failed Error: repair persistence failure',
  'Persist failed Error: rollback persistence failure',
  'Persist failed StorageRevisionConflictError',
]

const PREPARATION_ID = 'weekly-risk-preparation:null:2026-06-08'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function trade(id: string, overrides: Partial<Trade> = {}): Trade {
  return {
    id,
    ref: `TRD-${id}`,
    symbol: 'BTCUSDT',
    side: 'long',
    status: 'win',
    conviction: 'medium',
    strategyId: 'strategy-contract',
    tags: [],
    mistakeTags: [],
    reviewStatus: 'reviewed',
    reviewCategory: 'normal',
    tradeKind: 'live',
    liveStageId: null,
    entry: 100,
    exit: 110,
    size: 1,
    pnl: 100,
    cashCurrency: 'USD',
    rMultiple: 1,
    resultSource: 'imported',
    openedAt: '2026-06-15',
    recordedAt: '2026-06-16T08:00:00.000Z',
    closedAt: '2026-06-17',
    closedTradingDayKey: '2026-06-17',
    note: '<p>迁移原始正文</p>',
    ...overrides,
  } as Trade
}

function plannedTrade(id: string, openedAt: string): Trade {
  return {
    id,
    ref: `TRD-${id}`,
    symbol: 'BTCUSDT',
    side: 'long',
    status: 'planned',
    conviction: 'medium',
    strategyId: 'strategy-contract',
    tradeKind: 'live',
    liveStageId: 'stage-current',
    tags: [],
    mistakeTags: [],
    reviewStatus: 'unreviewed',
    reviewCategory: 'normal',
    entry: 0,
    exit: null,
    size: 0,
    pnl: null,
    rMultiple: null,
    openedAt,
    closedAt: null,
    note: '',
  }
}

function seed(): void {
  const fixture = createFullPersistedSnapshotFixture()
  const currentTradingDayKey = getTradingDayKey(new Date(), 0)
  const currentMonthKey = currentTradingDayKey.slice(0, 7)
  const currentInstant = new Date().toISOString()
  const source = trade('source', { liveStageId: 'stage-current' })
  useStore.setState({
    liveStages: [{
      id: 'stage-old',
      sequence: 1,
      name: '历史训练期',
      status: 'archived',
      startsOn: '2026-06-01',
      endsOn: '2026-06-30',
      createdAt: '2026-06-01T00:00:00.000Z',
      archivedAt: '2026-07-01T00:00:00.000Z',
    }, {
      id: 'stage-current',
      sequence: 2,
      name: '当前执行期',
      status: 'current',
      startsOn: '2026-07-01',
      endsOn: null,
      createdAt: '2026-07-01T00:00:00.000Z',
      archivedAt: null,
    }],
    currentLiveStageId: 'stage-current',
    trades: [
      trade('live'),
      trade('missed', { status: 'missed', missReason: 'hesitation' }),
      source,
      trade('case', { tradeKind: 'case', sourceTradeId: source.id }),
      plannedTrade('risk-gate-target', currentTradingDayKey),
    ],
    weeklyReviews: [{
      ...fixture.weeklyReviews![0]!,
      id: 'review',
      liveStageId: null,
      weekStart: '2026-06-08',
      weekEnd: '2026-06-14',
      highlightTradeIds: [],
      mistakeTradeIds: [],
      followUpTradeIds: [],
      riskSnapshot: undefined,
    }, {
      ...fixture.weeklyReviews![0]!,
      id: 'invalid-review',
      liveStageId: null,
      weekStart: '2026-02-30',
      weekEnd: '2026-03-08',
      legacyPeriodQuarantine: true,
      highlightTradeIds: [],
      mistakeTradeIds: [],
      followUpTradeIds: [],
      riskSnapshot: undefined,
    }],
    weeklyRiskPreparations: [{
      ...fixture.weeklyRiskPreparations[0]!,
      id: PREPARATION_ID,
      liveStageId: null,
      weekStart: '2026-06-08',
      confirmedPolicyVersionId: 'policy',
    }],
    riskPolicyVersions: [{
      ...fixture.riskPolicyVersions[0]!,
      id: 'policy',
      liveStageId: null,
      sourceWeekStart: currentTradingDayKey,
      effectiveTradingDay: currentTradingDayKey,
      confirmedAt: currentInstant,
    }],
    monthlyRiskLimits: [{
      ...fixture.monthlyRiskLimits[0]!,
      id: `monthly-risk-limit:null:${currentMonthKey}`,
      liveStageId: null,
      monthKey: currentMonthKey,
      sourcePolicyVersionId: 'policy',
      lockedAt: currentInstant,
    }],
    riskOverrideEvents: [{
      ...fixture.riskOverrideEvents[0]!,
      id: 'override',
      liveStageId: null,
      tradeId: source.id,
      policyVersionId: 'policy',
      tradingDayKeyAtDecision: currentTradingDayKey,
    }],
    display: { ...fixture.display, tradingDayStartHour: 0 },
  })
}

function Harness({ pageKey }: { pageKey?: string }) {
  return (
    <MemoryRouter initialEntries={['/settings/data/stage-ownership-repair']}>
      <aside data-health-fixture><StageOwnershipHealthEntry /></aside>
      <Routes>
        <Route path="/settings/data/stage-ownership-repair" element={<StageOwnershipRepairView key={pageKey} />} />
      </Routes>
    </MemoryRouter>
  )
}

function row(entityId: string): HTMLElement {
  const target = document.querySelector<HTMLElement>(`[data-stage-ownership-id="${entityId}"]`)
  assert(target, `找不到待整理项：${entityId}`)
  return target
}

async function expandRecord(entityId: string): Promise<void> {
  const disclosure = row(entityId).querySelector<HTMLButtonElement>('[data-stage-ownership-toggle]')
  if (disclosure?.getAttribute('aria-expanded') === 'false') disclosure.click()
  await waitFor(() => Boolean(row(entityId).querySelector('[role="combobox"]')), '展开记录后应可选择阶段')
}

async function selectStage(entityId: string, liveStageId: string): Promise<void> {
  await expandRecord(entityId)
  const trigger = row(entityId).querySelector<HTMLButtonElement>('.stage-ownership-target [role="combobox"]')
  assert(trigger, `${entityId} 缺少共享目标阶段选择器`)
  trigger.click()
  await waitFor(() => document.querySelector('[role="listbox"]') !== null, `${entityId} 目标阶段菜单没有打开`)
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] button[data-value]')]
    .find((candidate) => candidate.dataset.value === liveStageId)
  assert(option, `${entityId} 缺少目标阶段选项：${liveStageId}`)
  option.click()
  await waitFor(() => trigger.dataset.value === liveStageId, `${entityId} 没有保存目标阶段选择`)
}

function saveButton(entityId: string): HTMLButtonElement {
  const button = row(entityId).querySelector<HTMLButtonElement>('button[data-stage-ownership-save]')
  assert(button, `${entityId} 缺少保存按钮`)
  return button
}

async function setDate(entityId: string, field: 'weekStart' | 'weekEnd', value: string): Promise<void> {
  await waitFor(() => Boolean(row(entityId).querySelector(`.stage-ownership-${field === 'weekStart' ? 'week-start' : 'week-end'} .ui-date-trigger`)), `${entityId} ${field} 日期选择器未完成加载`)
  const trigger = row(entityId).querySelector<HTMLButtonElement>(`.stage-ownership-${field === 'weekStart' ? 'week-start' : 'week-end'} .ui-date-trigger`)
  assert(trigger, `${entityId} 缺少 ${field} 共享日期选择器`)
  trigger.click()
  await waitFor(() => document.querySelector('[role="dialog"] .ui-date-grid') !== null, `${entityId} ${field} 日历没有打开`)
  const targetMonth = value.slice(0, 7)
  for (let attempt = 0; attempt < 36; attempt += 1) {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    assert(dialog, `${entityId} ${field} 日历意外关闭`)
    const target = dialog.querySelector<HTMLButtonElement>(`[data-day-key="${value}"]`)
    if (target) {
      target.click()
      await waitFor(() => trigger.textContent?.includes(value) === true, `${entityId} ${field} 日期没有更新`)
      return
    }
    const heading = dialog.querySelector('.ui-date-heading')?.textContent ?? ''
    const match = /^(\d{4})年(\d{1,2})月$/.exec(heading)
    assert(match, `${entityId} ${field} 日历月份标题无效`)
    const currentMonth = `${match[1]}-${String(Number(match[2])).padStart(2, '0')}`
    const direction = currentMonth > targetMonth ? '上个月' : '下个月'
    const button = dialog.querySelector<HTMLButtonElement>(`button[aria-label="${direction}"]`)
    assert(button, `${entityId} ${field} 缺少${direction}按钮`)
    button.click()
    await waitFor(
      () => document.querySelector<HTMLElement>('[role="dialog"]')?.querySelector('.ui-date-heading')?.textContent !== heading,
      `${entityId} ${field} 日历月份没有切换`,
    )
  }
  throw new Error(`${entityId} ${field} 无法定位日期：${value}`)
}

async function run(): Promise<void> {
  const rootElement = document.getElementById('root')
  assert(rootElement, '缺少测试挂载节点')
  const previous = useStore.getState()
  const root = createRoot(rootElement)
  const storage = getStorage()
  const originalSaveSnapshot = storage.saveSnapshot.bind(storage)
  const saved: PersistedSnapshot[] = []
  const currentTradingDayKey = getTradingDayKey(new Date(), 0)
  const repairedLimitId = `monthly-risk-limit:null:${currentTradingDayKey.slice(0, 7)}`
  window.localStorage.removeItem('trader-atlas:stage-ownership-drafts:v1')
  let saveSnapshot: (snapshot: PersistedSnapshot) => Promise<void> = async (snapshot) => {
    saved.push(structuredClone(snapshot))
  }
  try {
    storage.saveSnapshot = async (snapshot) => saveSnapshot(snapshot)
    setPreFlushCallback(async () => {
      if (!await flushNoteDraftsToStore()) throw new Error('测试草稿尚未完成')
    })
    seed()
    enablePersistWrites(captureStoreForPersistence)
    root.render(<Harness />)
    await waitFor(() => document.querySelector('[data-stage-ownership-repair-view]') !== null, '阶段待整理页面没有渲染')

    let view = document.querySelector<HTMLElement>('[data-stage-ownership-repair-view]')!
    assert(view.textContent?.includes('待归属记录'), '页面缺少明确标题')
    assert(!view.innerText.includes('选择会自动记住') && !view.innerText.includes('旧版迁移'), '默认界面不重复解释记忆或迁移机制')
    assert(!view.textContent?.includes('推荐阶段'), '页面不得根据日期推荐阶段')
    const healthLink = document.querySelector<HTMLAnchorElement>('[data-stage-ownership-health-entry]')
    assert(healthLink?.getAttribute('href') === '/settings/data/stage-ownership-repair', '数据健康入口链接错误')
    assert(healthLink.textContent?.includes('记录需要整理') && healthLink.textContent.includes('9'), '数据健康入口必须显示精确待整理数量')

    const labels = ['实盘交易', '错过机会', '案例', '周复盘', '周风险准备', '风险政策版本', '月度风险限额', '风险覆盖记录']
    for (const label of labels) assert(view.textContent?.includes(label), `页面缺少实体类型：${label}`)
    await expandRecord('case')
    assert(row('case').textContent?.includes('来源交易') && row('case').textContent?.includes('TRD-source'), '案例没有显示原始来源关系')
    assert(row('review').textContent?.includes('6月8日') && row(repairedLimitId).textContent?.includes(currentTradingDayKey.slice(0, 7)), '页面缺少原始周/月上下文')
    await expandRecord('override')
    assert(row('override').textContent?.includes(currentTradingDayKey), '风险覆盖缺少原始决策日期')

    await expandRecord('live')
    const stageTriggers = [...view.querySelectorAll<HTMLButtonElement>('.stage-ownership-target [role="combobox"]')]
    assert(stageTriggers.length === 1, '多条记录一次只展开一个归属表单')
    for (const trigger of stageTriggers) {
      assert(trigger.dataset.value === '', '目标阶段不得有默认或预选值')
      assert(trigger.getAttribute('aria-label')?.includes('选择目标阶段'), '目标阶段选择器缺少可访问标签')
    }
    assert(view.querySelector('select') === null, '阶段归属页面不得继续使用原生 select 拼装平行样式')
    assert(view.querySelector('input[type="date"]') === null, '阶段归属页面不得继续使用原生日期输入拼装平行样式')
    stageTriggers[0]!.click()
    await waitFor(() => document.querySelector('[role="listbox"]') !== null, '共享阶段选择器没有打开')
    const optionLabels = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].map((option) => option.textContent ?? '')
    assert(optionLabels.some((option) => option.includes('当前执行期') && option.includes('当前')), '选择器缺少当前阶段名称与状态')
    assert(optionLabels.some((option) => option.includes('历史训练期')), '选择器缺少历史阶段名称')
    stageTriggers[0]!.click()
    assert(row('review').querySelector('.ui-chip.ui-chip-soft.ui-chip-sm')?.textContent === '周复盘', '实体类型必须使用中性共享 Chip')
    assert(saveButton('live').disabled, '未显式选择阶段时不得保存')

    await expandRecord('invalid-review')
    const invalidReviewRow = row('invalid-review')
    assert(invalidReviewRow.textContent?.includes('修正周区间'), '非法周复盘没有可发现的日期修复入口')
    await selectStage('invalid-review', 'stage-old')
    assert(
      window.localStorage.getItem('trader-atlas:stage-ownership-drafts:v1')?.includes('stage-old'),
      '阶段选择必须立即写入重启可恢复的草稿',
    )
    assert(saveButton('invalid-review').disabled, '隔离周复盘未显式修正日期时不得保存')
    await setDate('invalid-review', 'weekStart', '2026-06-22')
    await setDate('invalid-review', 'weekEnd', '2026-06-28')
    assert(!saveButton('invalid-review').disabled, '填写有效周区间并选择阶段后应允许保存')
    root.render(<Harness pageKey="restored-draft" />)
    await waitFor(() => !invalidReviewRow.isConnected, '页面没有重新挂载')
    view = document.querySelector<HTMLElement>('[data-stage-ownership-repair-view]')!
    await expandRecord('invalid-review')
    assert(!saveButton('invalid-review').disabled, '重新打开页面后应能直接提交已记忆的阶段和修正日期')

    let invalidRepairAttempts = 0
    saveSnapshot = async (snapshot) => {
      invalidRepairAttempts += 1
      saved.push(structuredClone(snapshot))
      if (invalidRepairAttempts === 2) throw new Error('repair persistence failure')
    }
    saveButton('invalid-review').click()
    await waitFor(() => invalidRepairAttempts === 3, '非法周区间修复失败后没有持久化精确回滚')
    await waitFor(() => row('invalid-review').textContent?.includes('保存失败'), '非法周区间修复失败没有显示可重试反馈')
    const restoredInvalidReview = useStore.getState().weeklyReviews.find((item) => item.id === 'invalid-review')
    assert(
      restoredInvalidReview?.liveStageId === null &&
        restoredInvalidReview.weekStart === '2026-02-30' &&
        restoredInvalidReview.weekEnd === '2026-03-08' &&
        restoredInvalidReview.legacyPeriodQuarantine === true,
      '非法周区间保存失败后 Store 没有恢复原始日期与隔离标记',
    )
    saveSnapshot = async (snapshot) => { saved.push(structuredClone(snapshot)) }
    saveButton('invalid-review').click()
    await waitFor(() => document.querySelector('[data-stage-ownership-id="invalid-review"]') === null, '非法周区间修复重试没有成功')
    assert(
      !window.localStorage.getItem('trader-atlas:stage-ownership-drafts:v1')?.includes('invalid-review'),
      '归属保存成功后必须清理对应草稿',
    )
    const durableInvalidReview = saved.at(-1)?.weeklyReviews?.find((item) => item.id === 'invalid-review')
    assert(
      durableInvalidReview?.liveStageId === 'stage-old' &&
        durableInvalidReview.weekStart === '2026-06-22' &&
        durableInvalidReview.weekEnd === '2026-06-28' &&
        !Object.prototype.hasOwnProperty.call(durableInvalidReview, 'legacyPeriodQuarantine'),
      '耐久快照没有写入显式修正后的规范周区间',
    )

    const gate: { release: (() => void) | null } = { release: null }
    let successAttempts = 0
    saveSnapshot = async (snapshot) => {
      successAttempts += 1
      saved.push(structuredClone(snapshot))
      if (successAttempts === 1) return
      await new Promise<void>((resolve) => { gate.release = resolve })
    }
    await selectStage('live', 'stage-old')
    saveButton('live').click()
    await waitFor(() => successAttempts === 2 && saveButton('live').getAttribute('aria-busy') === 'true', '耐久保存期间必须显示 busy')
    assert(saveButton('live').disabled, '耐久保存期间必须禁用重复提交')
    gate.release?.()
    await waitFor(() => document.querySelector('[data-stage-ownership-id="live"]') === null, '成功保存后项目没有立即离开队列')
    assert(document.querySelector('[data-stage-ownership-page-status].is-success')?.textContent?.includes('已归入'), '成功保存后缺少正向状态反馈')
    const savedLive = saved.at(-1)?.trades.find((item) => item.id === 'live')
    assert(savedLive?.tradeKind === 'live' && savedLive.liveStageId === 'stage-old', '正常持久化快照没有写入显式选择的阶段')
    assert(healthLink.textContent?.includes('7'), '成功修复后数据健康计数没有立即更新')

    const failureGate: { release: (() => void) | null } = { release: null }
    let failureAttempts = 0
    saveSnapshot = async (snapshot) => {
      failureAttempts += 1
      saved.push(structuredClone(snapshot))
      if (failureAttempts === 2) {
        await new Promise<void>((resolve) => { failureGate.release = resolve })
        throw new Error('repair persistence failure')
      }
    }
    await selectStage('missed', 'stage-current')
    saveButton('missed').click()
    await waitFor(() => failureAttempts === 2 && failureGate.release !== null, '没有进入第二次归属耐久保存')
    setNoteDraft(noteDraftKey('trade', 'source'), '<p>第二次保存期间并发交易草稿</p>')
    setNoteDraft(noteDraftKey('weeklyReview', 'review'), '<p>第二次保存期间并发周复盘草稿</p>')
    assert(await flushNoteDraftToStore(noteDraftKey('trade', 'source')), '并发交易草稿没有写入 Store')
    assert(await flushNoteDraftToStore(noteDraftKey('weeklyReview', 'review')), '并发周复盘草稿没有写入 Store')
    useStore.setState((state) => ({
      trades: state.trades.map((item) => item.id === 'missed' ? { ...item, note: '<p>并发更新目标实体正文</p>' } : item),
    }))
    failureGate.release?.()
    await waitFor(() => failureAttempts === 3, '保存失败前没有先冲洗草稿，或失败后没有耐久写入回滚快照')
    await waitFor(() => row('missed').textContent?.includes('保存失败'), '保存失败没有显示可重试反馈')
    const rolledBackMissed = useStore.getState().trades.find((item) => item.id === 'missed')
    const draftCarrier = useStore.getState().trades.find((item) => item.id === 'source')
    const savedRollback = saved.at(-1)?.trades.find((item) => item.id === 'missed')
    const savedDraftCarrier = saved.at(-1)?.trades.find((item) => item.id === 'source')
    assert(rolledBackMissed?.tradeKind === 'live' && rolledBackMissed.liveStageId === null, '保存失败后 Store 没有恢复待整理状态')
    assert(savedRollback?.tradeKind === 'live' && savedRollback.liveStageId === null, '保存失败后的耐久回滚快照不正确')
    const concurrentReview = useStore.getState().weeklyReviews.find((item) => item.id === 'review')
    const savedConcurrentReview = saved.at(-1)?.weeklyReviews?.find((item) => item.id === 'review')
    assert(rolledBackMissed?.note.includes('目标实体正文'), '失败回滚覆盖了目标实体在第二次保存期间发生的其他字段更新')
    assert(draftCarrier?.note.includes('第二次保存期间并发交易草稿'), `失败回滚丢失了第二次保存期间写入 Store 的交易草稿：${JSON.stringify(draftCarrier?.note)}`)
    assert(savedDraftCarrier?.note.includes('第二次保存期间并发交易草稿'), '耐久回滚快照丢失了并发交易草稿')
    assert(concurrentReview?.contentHtml.includes('并发周复盘草稿'), '失败回滚丢失了并发周复盘草稿')
    assert(savedConcurrentReview?.contentHtml.includes('并发周复盘草稿'), '耐久回滚快照丢失了并发周复盘草稿')
    assert(!hasNoteDraft(noteDraftKey('trade', 'source')), '成功 pre-flush 后草稿应由 Store 接管')
    assert(!hasPendingChanges() && useSaveStatus.getState().status === 'saved', '耐久回滚完成后必须是磁盘与 Store 对齐的 saved/clean 状态')
    saveSnapshot = async (snapshot) => { saved.push(structuredClone(snapshot)) }
    saveButton('missed').click()
    await waitFor(() => document.querySelector('[data-stage-ownership-id="missed"]') === null, '保存失败后的重试没有成功')

    let conflictAttempts = 0
    saveSnapshot = async (snapshot) => {
      conflictAttempts += 1
      if (conflictAttempts === 2) throw new StorageRevisionConflictError(7, 8)
      saved.push(structuredClone(snapshot))
    }
    await selectStage('case', 'stage-current')
    saveButton('case').click()
    await waitFor(() => conflictAttempts === 3, 'typed conflict 后没有持久化回滚')
    await waitFor(() => row('case').textContent?.includes('保存冲突'), 'typed conflict 没有显示冲突反馈')
    const rolledBackCase = useStore.getState().trades.find((item) => item.id === 'case')
    const durableRolledBackCase = saved.at(-1)?.trades.find((item) => item.id === 'case')
    assert(rolledBackCase?.tradeKind === 'case' && rolledBackCase.liveStageId === null, '冲突后 Store 不得声称修复成功')
    assert(durableRolledBackCase?.tradeKind === 'case' && durableRolledBackCase.liveStageId === null, '冲突后的磁盘快照必须恢复待整理归属')
    assert(useSaveStatus.getState().status === 'saved' && !hasPendingChanges(), '冲突耐久回滚完成后必须是 saved/clean')
    saveSnapshot = async (snapshot) => { saved.push(structuredClone(snapshot)) }
    saveButton('case').click()
    await waitFor(() => document.querySelector('[data-stage-ownership-id="case"]') === null, '冲突后的显式重试没有成功')

    await selectStage('review', 'stage-old')
    useStore.setState((state) => ({
      weeklyReviews: state.weeklyReviews.map((item) => item.id === 'review' ? { ...item, contentHtml: '<p>并发更新</p>' } : item),
    }))
    saveButton('review').click()
    await waitFor(() => row('review').textContent?.includes('发生变化'), 'stale item 没有要求刷新上下文')
    assert(useStore.getState().weeklyReviews.find((item) => item.id === 'review')?.liveStageId === null, 'stale item 不得部分写入归属')

    let rollbackFailureAttempts = 0
    saveSnapshot = async (snapshot) => {
      rollbackFailureAttempts += 1
      if (rollbackFailureAttempts === 2 || rollbackFailureAttempts === 3) {
        throw new Error('rollback persistence failure')
      }
      saved.push(structuredClone(snapshot))
    }
    saveButton('review').click()
    await waitFor(() => rollbackFailureAttempts === 3, '没有覆盖归属保存失败后的回滚保存失败')
    await waitFor(() => row('review').textContent?.includes('回滚均失败'), '回滚保存失败没有显示资料库恢复指引')
    assert(useStore.getState().weeklyReviews.find((item) => item.id === 'review')?.liveStageId === null, '回滚保存失败后 Store 必须保持待整理归属')
    assert(useSaveStatus.getState().status === 'error' && hasPendingChanges(), '回滚保存失败后必须保持 error/dirty 供重试')
    const durableBeforeRollbackRetry = saved.at(-1)?.weeklyReviews?.find((item) => item.id === 'review')
    assert(durableBeforeRollbackRetry?.liveStageId === null, '回滚保存失败时最后成功磁盘快照不得声称已完成归属')
    saveSnapshot = async (snapshot) => { saved.push(structuredClone(snapshot)) }
    saveButton('review').click()
    await waitFor(() => document.querySelector('[data-stage-ownership-id="review"]') === null, '回滚保存失败后的显式重试没有成功')
    assert(!hasPendingChanges() && useSaveStatus.getState().status === 'saved', '重试完成后必须恢复 saved/clean')

    await selectStage(PREPARATION_ID, 'stage-old')
    useStore.setState((state) => ({ liveStages: state.liveStages.filter((stage) => stage.id !== 'stage-old') }))
    saveButton(PREPARATION_ID).click()
    await waitFor(() => row(PREPARATION_ID).textContent?.includes('目标阶段已不存在'), 'stale target 没有明确拒绝')
    assert(useStore.getState().weeklyRiskPreparations[0]?.liveStageId === null, 'stale target 不得部分写入归属')
    useStore.setState({ liveStages: [{
      id: 'stage-old', sequence: 1, name: '历史训练期', status: 'archived', startsOn: '2026-06-01', endsOn: '2026-06-30',
      createdAt: '2026-06-01T00:00:00.000Z', archivedAt: '2026-07-01T00:00:00.000Z',
    }, ...useStore.getState().liveStages.filter((stage) => stage.id !== 'stage-old')] })

    const rollbackConflictGate: { release: (() => void) | null } = { release: null }
    let rollbackConflictAttempts = 0
    saveSnapshot = async (snapshot) => {
      rollbackConflictAttempts += 1
      if (rollbackConflictAttempts === 2) {
        await new Promise<void>((resolve) => { rollbackConflictGate.release = resolve })
        throw new Error('repair persistence failure')
      }
      saved.push(structuredClone(snapshot))
    }
    await selectStage('policy', 'stage-current')
    saveButton('policy').click()
    await waitFor(() => rollbackConflictAttempts === 2 && rollbackConflictGate.release !== null, '没有进入用于 CAS 冲突的第二次保存')
    useStore.setState((state) => ({
      riskPolicyVersions: state.riskPolicyVersions.map((item) => item.id === 'policy'
        ? { ...item, liveStageId: 'stage-old', disciplineText: '第二次保存期间并发修改政策' }
        : item),
    }))
    rollbackConflictGate.release?.()
    await waitFor(() => Boolean(document.querySelector('[data-stage-ownership-page-status].is-error')?.textContent?.includes('未覆盖最新资料')), 'CAS 回滚冲突没有使用错误语义显示恢复指引')
    const concurrentPolicy = useStore.getState().riskPolicyVersions.find((item) => item.id === 'policy')
    assert(Boolean(concurrentPolicy?.liveStageId === 'stage-old' && concurrentPolicy.disciplineText.includes('并发修改')), 'CAS 回滚不得覆盖并发归属或目标其他字段')
    assert(useSaveStatus.getState().status === 'error' && hasPendingChanges(), 'CAS 回滚冲突必须保持 error/dirty 供用户恢复')
    useStore.setState((state) => ({
      riskPolicyVersions: state.riskPolicyVersions.map((item) => item.id === 'policy' ? { ...item, liveStageId: null } : item),
    }))
    await waitFor(() => document.querySelector('[data-stage-ownership-id="policy"]') !== null, '恢复待整理归属后政策没有回到队列')
    saveSnapshot = async (snapshot) => { saved.push(structuredClone(snapshot)) }

    async function repairThroughUi(entityId: string, snapshotOwnsEntity: (snapshot: PersistedSnapshot) => boolean): Promise<void> {
      await selectStage(entityId, 'stage-current')
      saveButton(entityId).click()
      await waitFor(() => document.querySelector(`[data-stage-ownership-id="${entityId}"]`) === null, `${entityId} 没有通过真实 UI 完成归属`)
      const durable = saved.at(-1)
      assert(durable, `${entityId} 没有生成耐久快照`)
      assertValidPersistedSnapshot(durable, `${entityId} 阶段归属耐久快照`)
      assert(snapshotOwnsEntity(durable), `${entityId} 的耐久快照没有写入显式目标阶段`)
    }

    await repairThroughUi('policy', (snapshot) => snapshot.riskPolicyVersions.some((item) => item.id === 'policy' && item.liveStageId === 'stage-current'))
    await repairThroughUi(PREPARATION_ID, (snapshot) => snapshot.weeklyRiskPreparations.some((item) => item.id === PREPARATION_ID && item.liveStageId === 'stage-current'))
    await repairThroughUi(repairedLimitId, (snapshot) => snapshot.monthlyRiskLimits.some((item) => item.id === repairedLimitId && item.liveStageId === 'stage-current'))
    await repairThroughUi('override', (snapshot) => snapshot.riskOverrideEvents.some((item) => item.id === 'override' && item.liveStageId === 'stage-current'))

    const durable = saved.at(-1)
    assert(durable, '完整修复没有最终耐久快照')
    assertValidPersistedSnapshot(durable, '完整阶段归属修复快照')
    disablePersistWrites()
    applySnapshotToStore(structuredClone(durable))
    const reloaded = useStore.getState()
    assert(reloaded.weeklyReviews.some((item) => item.id === 'review' && matchesStageScope(item, { kind: 'stage', stageId: 'stage-old' })), '重载后周复盘归档消费者没有读到修复归属')
    assert(forLiveStage(reloaded.weeklyRiskPreparations, 'stage-current').some((item) => item.id === PREPARATION_ID), '重载后周风险准备消费者没有读到修复归属')
    assert(activeRiskPolicy(reloaded.riskPolicyVersions, currentTradingDayKey, 'stage-current')?.id === 'policy', '重载后活动风险政策消费者没有读到修复版本')
    assert(forLiveStage(reloaded.monthlyRiskLimits, 'stage-current').some((item) => item.id === repairedLimitId), '重载后月度风险限额消费者没有读到修复归属')
    assert(forLiveStage(reloaded.riskOverrideEvents, 'stage-current').some((item) => item.id === 'override'), '重载后风险覆盖消费者没有读到修复归属')
    assert(riskSetupStateForStage(reloaded, 'stage-current', currentTradingDayKey) === 'configured', 'null 前缀月限额修复并重载后必须完成风险建档')
    const openResult = useStore.getState().requestTradeOpen('risk-gate-target')
    assert(openResult === 'opened' || openResult === 'pending-confirmation', '修复并重载后的风险建档必须允许开仓或进入正常风险确认')

    await waitFor(() => document.querySelector('[data-stage-ownership-empty]') !== null, '全部完成后没有显示空状态')
    assert(view.textContent?.includes('所有记录已归属'), '空状态没有解释所有迁移数据已分配')
    assert(document.documentElement.scrollWidth <= document.documentElement.clientWidth, '桌面宽度产生横向溢出')

    const boundaryFixture = createFullPersistedSnapshotFixture()
    enablePersistWrites(captureStoreForPersistence)
    const historicalSource = trade('boundary-source', {
      liveStageId: 'stage-old',
      openedAt: '2026-06-10',
      closedAt: '2026-06-10',
      closedTradingDayKey: '2026-06-10',
    })
    useStore.setState({
      liveStages: [{
        id: 'stage-old', sequence: 1, name: '历史训练期', status: 'archived', startsOn: '2026-06-01', endsOn: '2026-06-30',
        createdAt: '2026-06-01T00:00:00.000Z', archivedAt: '2026-07-01T00:00:00.000Z',
      }, {
        id: 'stage-current', sequence: 2, name: '当前执行期', status: 'current', startsOn: '2026-07-01', endsOn: null,
        createdAt: '2026-07-01T00:00:00.000Z', archivedAt: null,
      }],
      currentLiveStageId: 'stage-current',
      trades: [
        historicalSource,
        trade('boundary-recent', {
          tradeKind: 'case', liveStageId: 'stage-old', openedAt: '2026-06-29', recordedAt: '2026-06-29T08:00:00.000Z',
        }),
        trade('boundary-linked', {
          tradeKind: 'case', liveStageId: 'stage-old', sourceTradeId: historicalSource.id,
          openedAt: '2026-06-10', recordedAt: '2026-06-30T08:00:00.000Z',
        }),
      ],
      weeklyReviews: [{
        ...boundaryFixture.weeklyReviews![0]!,
        id: 'boundary-review',
        liveStageId: null,
        weekStart: '2026-06-29',
        weekEnd: '2026-07-05',
        highlightTradeIds: [],
        mistakeTradeIds: [],
        followUpTradeIds: [],
        riskSnapshot: undefined,
      }],
      weeklyRiskPreparations: [],
      riskPolicyVersions: [],
      monthlyRiskLimits: [],
      riskOverrideEvents: [],
    })
    await flushPersistNow()
    await waitFor(() => document.querySelector('[data-stage-ownership-id="boundary-review"] [data-stage-ownership-recommendation]') !== null, '跨阶段完整周没有显示推荐设置')
    const impact = row('boundary-review').querySelector<HTMLDetailsElement>('[data-stage-ownership-recommendation]')!
    assert(!impact.open, '阶段调整应先查看影响再确认')
    impact.querySelector('summary')!.click()
    const recommendationCopy = impact.innerText
    assert(
      recommendationCopy.includes('2026-06-29') && recommendationCopy.includes('2026-06-28') && recommendationCopy.includes('1 条'),
      '推荐设置没有清楚预览边界与受影响记录数量',
    )
    const recommendedButton = row('boundary-review').querySelector<HTMLButtonElement>('[data-stage-ownership-apply-recommended]')
    assert(recommendedButton && !recommendedButton.disabled, '推荐修复按钮不可用')
    const draft = '<p>推荐修复前尚未提交的草稿</p>'
    setNoteDraft(noteDraftKey('trade', historicalSource.id), draft)
    let refused = false
    saveSnapshot = async snapshot => {
      if (snapshot.liveStages[1]?.startsOn === '2026-06-29') {
        refused = true
        throw new Error('repair persistence failure')
      }
      saved.push(structuredClone(snapshot))
    }
    recommendedButton.click()
    await waitFor(() => refused && Boolean(row('boundary-review').querySelector('[role="alert"]') ??
      row('boundary-review').textContent?.includes('失败')), '推荐候选写入失败后应保留待归属行并显示错误')
    assert(useStore.getState().trades.find(t => t.id === historicalSource.id)?.note === draft &&
      saved.at(-1)?.trades.find(t => t.id === historicalSource.id)?.note === draft,
      '推荐修复失败时内存和磁盘都必须保留预冲洗成功的草稿')
    assert(saved.at(-1)?.liveStages[1]?.startsOn === '2026-07-01', '失败候选不得提交新的边界')

    let movedDuringCommit = false
    saveSnapshot = async snapshot => {
      saved.push(structuredClone(snapshot))
      if (movedDuringCommit || snapshot.liveStages[1]?.startsOn !== '2026-06-29') return
      movedDuringCommit = true
      assert(useStore.getState().liveStages[1]?.startsOn === '2026-07-01', '候选落盘前不能发布推荐边界')
      useStore.setState(state => ({ trades: state.trades.map(t => t.id === 'boundary-recent'
        ? { ...t, recordedAt: '2026-06-10T08:00:00.000Z' } : t) }))
    }
    recommendedButton.click()
    await waitFor(() => movedDuringCommit && Boolean(row('boundary-review').textContent?.includes('重新核对')),
      '写入途中日期改变必须撤回旧预览并提示重新核对')
    const compensated = saved.at(-1)!
    assert(compensated.liveStages[1]?.startsOn === '2026-07-01' && compensated.weeklyReviews?.[0]?.liveStageId === null &&
      compensated.trades.find(t => t.id === 'boundary-recent')?.recordedAt === '2026-06-10T08:00:00.000Z',
      '撤回候选须把并发编辑与原边界一同写回')
    useStore.setState(state => ({ trades: state.trades.map(t => t.id === 'boundary-recent'
      ? { ...t, recordedAt: '2026-06-29T08:00:00.000Z' } : t) }))
    await waitFor(() => Boolean(row('boundary-review').textContent?.includes('另有 1 条记录随之调整')), '没有刷新恢复日期后的预览')
    let rebased = false
    saveSnapshot = async snapshot => {
      saved.push(structuredClone(snapshot))
      if (rebased || snapshot.liveStages[1]?.startsOn !== '2026-06-29') return
      rebased = true
      useStore.setState(state => ({ trades: state.trades.map(t => t.id === historicalSource.id
        ? { ...t, note: '<p>写入期间的独立编辑</p>' } : t) }))
    }
    recommendedButton.click()
    await waitFor(() => document.querySelector('[data-stage-ownership-id="boundary-review"]') === null, '推荐修复没有完成周复盘归属')
    const recommendedDurable = saved.at(-1)
    assert(recommendedDurable, '推荐修复没有生成耐久快照')
    assert(rebased && recommendedDurable.trades.find(t => t.id === historicalSource.id)?.note === '<p>写入期间的独立编辑</p>',
      '在途修改不影响推荐成员时，重算后才可提交并显示成功')
    assertValidPersistedSnapshot(recommendedDurable, '推荐阶段边界修复快照')
    assert(
      recommendedDurable.liveStages.find((stage) => stage.id === 'stage-old')?.endsOn === '2026-06-28' &&
        recommendedDurable.liveStages.find((stage) => stage.id === 'stage-current')?.startsOn === '2026-06-29',
      `推荐修复没有耐久写入闭合后的阶段边界：${JSON.stringify(recommendedDurable.liveStages)}`,
    )
    const moved = recommendedDurable.trades.find((item) => item.id === 'boundary-recent')
    const constrained = recommendedDurable.trades.find((item) => item.id === 'boundary-linked')
    assert(moved?.tradeKind === 'case' && moved.liveStageId === 'stage-current', '日期明确的记录没有随推荐边界移动')
    assert(constrained?.tradeKind === 'case' && constrained.liveStageId === 'stage-old', '带历史来源的案例不应被推荐修复误移')

    const singleStage = { ...recommendedDurable.liveStages[1]!, sequence: 1, startsOn: '2026-11-12' }
    const originalWeek = {
      ...boundaryFixture.weeklyReviews![0]!,
      id: 'weekly-review:isolated-stage:2026-11-09',
      liveStageId: null,
      weekStart: '2026-11-09',
      weekEnd: '2026-11-15',
      highlightTradeIds: [], mistakeTradeIds: [], followUpTradeIds: [],
      updatedAt: '2026-11-15T05:38:47.237Z',
    }
    useStore.setState({ liveStages: [singleStage], trades: [], weeklyReviews: [originalWeek] })
    await flushPersistNow()
    const weekId = originalWeek.id
    await waitFor(() => Boolean(document.querySelector('[data-stage-ownership-id="' + weekId + '"]')), '缺少单阶段跨界周复盘')
    const weekRow = row(weekId)
    assert(weekRow.innerText.includes('已完成') && !weekRow.innerText.includes(weekId) &&
      !weekRow.innerText.includes('T05:38'), '摘要须使用中文状态并折叠技术字段')
    assert(saveButton(weekId).disabled, '归档原日期必须先由用户选择阶段')
    await selectStage(weekId, singleStage.id)
    assert(saveButton(weekId).textContent === '按原日期归档' && !saveButton(weekId).disabled, '单阶段不能覆盖整周时必须提供可用的手动归档')
    let rejectedArchive = false
    saveSnapshot = async snapshot => {
      if (!rejectedArchive && snapshot.weeklyReviews?.[0]?.liveStageId === singleStage.id) {
        rejectedArchive = true
        throw new Error('repair persistence failure')
      }
      saved.push(structuredClone(snapshot))
    }
    saveButton(weekId).click()
    await waitFor(() => rejectedArchive && Boolean(row(weekId).querySelector('[role="alert"]')), '归档落盘失败必须提供重试')
    const restored = saved.at(-1)?.weeklyReviews?.[0]
    assert(restored?.liveStageId === null && !Object.prototype.hasOwnProperty.call(restored, 'legacyStageBoundaryOverlap') &&
      restored.contentHtml === originalWeek.contentHtml, '失败回滚必须恢复原始待归属复盘和标记')
    saveButton(weekId).click()
    await waitFor(() => Boolean(document.querySelector('[data-stage-ownership-empty]')), '重试原日期归档后应完成')
    const archived = saved.at(-1)!
    assertValidPersistedSnapshot(archived, '单阶段跨界周归档快照')
    disablePersistWrites()
    applySnapshotToStore(structuredClone(archived))
    const reopened = useStore.getState().weeklyReviews[0]!
    assert(reopened.liveStageId === singleStage.id && reopened.legacyStageBoundaryOverlap === true &&
      reopened.weekStart === originalWeek.weekStart && reopened.weekEnd === originalWeek.weekEnd &&
      reopened.contentHtml === originalWeek.contentHtml && reopened.status === originalWeek.status &&
      reopened.completedAt === originalWeek.completedAt, '重载后须保留用户归属、原始日期和已完成的复盘内容')
    assert(useStore.getState().liveStages[0]?.startsOn === singleStage.startsOn, '单条归档不能移动实盘阶段的开始日')
  } finally {
    root.unmount()
    setPreFlushCallback(null)
    resetNoteDraftsForTests()
    storage.saveSnapshot = originalSaveSnapshot
    disablePersistWrites()
    useSaveStatus.getState().reset()
    useStore.setState(previous, true)
  }
}

window.__stageOwnershipRepairViewBrowserTest = run()
