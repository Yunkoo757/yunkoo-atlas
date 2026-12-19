import { Fragment, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, FileSpreadsheet, FolderOpen } from 'lucide-react'
import { SymbolIcon } from '@/components/SymbolIcon'
import { Button } from '@/components/ui/Button'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { ModalShell } from '@/components/ui/ModalShell'
import { Select } from '@/components/ui/Select'
import { STATUS_META, type Trade, type TradeSettlement } from '@/data/trades'
import { DisclosureIcon } from '@/icons/StateIcons'
import { ICON_2XL, ICON_SM } from '@/icons/iconSize'
import {
  hasCompleteBrokerOpening, previewBrokerCorrection, readBrokerReport, reconcileBrokerWeek, unverifiedLocalBrokerTrades,
  type BrokerCorrectionField, type BrokerExecutionField, type BrokerReport, type BrokerWeekScope,
} from '@/lib/brokerReconciliation'
import { formatTradeCashPnl } from '@/lib/cashCurrency'
import { commitBrokerReconciliation } from '@/lib/commitBrokerReconciliation'
import {
  brokerRiskAmount, prepareBrokerReconciliationPlan, type BrokerReconciliationSelection, type PlannedBrokerTrade,
} from '@/lib/brokerReconciliationPlan'
import { fmtDateTime, fmtFullDateTime, fmtMoney, fmtPrice, fmtR } from '@/lib/format'
import { useBusinessDateAnchor } from '@/hooks/useLocalDateKey'
import { getTradeSessionMeta } from '@/lib/tradeView'
import { formatRegisteredStopDistance, initialStopDistance } from '@/lib/initialStopDistance'
import { toMoneyCents } from '@/lib/money'
import { useStore } from '@/store/useStore'
import './WeeklyReconciliationDialog.css'
import { buildWeeklyReviewTradeSelection, type WeeklyReconciliationSummary, type WeeklyReview } from '@/data/weeklyReviews'
import { auditWeeklyReadiness } from '@/features/weeklyReview/weeklyReadiness'
import { weekendReviewAction } from '@/features/weeklyReview/weekendReview'
import { REVIEW_GAP_KEYS, REVIEW_GAP_LABELS } from '@/features/weeklyReview/contracts'

interface WeeklyReconciliationProps {
  scope: BrokerWeekScope
  librarySession: number
  readOnly: boolean
  opener: HTMLElement | null
  onClose: () => void
  closeout?: { review?: WeeklyReview; currentTradingDayKey: string; onSaved: () => void }
  onPrepareSummary?: (report: WeeklyReconciliationSummary) => Promise<void>
}

const sourceLabel: Record<TradeSettlement['source'], string> = { oanda: 'OANDA', ctrader: 'cTrader' }
const empty = '—'
const fieldLabel: Record<Exclude<BrokerCorrectionField, 'executions'>, string> = {
  session: '交易时段', stopLoss: '止损价', initialStopLoss: '初始止损价',
  stopLossPips: '初始止损距离', stopLossPoints: '初始止损距离',
  pnl: '净盈亏', commission: '开平仓佣金', openedAt: '开仓时间', closedAt: '平仓时间', rMultiple: 'R 倍数',
  status: '交易状态', closedTradingDayKey: '平仓归属日', reviewStatus: '复盘状态', gross: '扣费前盈亏',
  financing: '融资／隔夜利息', settlement: '券商结算', cashCurrency: '盈亏币种',
}
const executionFieldLabel: Record<BrokerExecutionField, string> = {
  at: '成交时间', quantity: '成交数量', price: '成交价', commission: '佣金',
  attachedStopPrice: '开仓附带止损价', reason: '平仓原因',
}
const executionActionLabel = { added: '新增', updated: '', removed: '移除' }

function settlementMoney(amount: number | null | undefined, masked: boolean, commission = false) {
  if (amount == null) return '未提供'
  const value = fmtMoney(amount, 'USD', masked)
  return commission ? value.replace(/^\+/, '') : value
}

function correctionValue(field: Exclude<BrokerCorrectionField, 'executions'>, trade: Trade, masked: boolean): string {
  switch (field) {
    case 'session': return getTradeSessionMeta(trade)?.label ?? empty
    case 'stopLoss':
    case 'initialStopLoss': return trade[field] == null ? empty : fmtPrice(trade[field])
    case 'stopLossPips':
    case 'stopLossPoints': return trade[field] == null ? empty : formatRegisteredStopDistance(trade.symbol, trade[field])
    case 'pnl': return formatTradeCashPnl(trade, null, masked)
    case 'cashCurrency': return trade.cashCurrency ?? (trade.cashCurrency === null ? '未确认' : 'USD（默认）')
    case 'commission': return settlementMoney(trade.settlement?.commission, masked, true)
    case 'gross': return settlementMoney(trade.settlement?.gross, masked)
    case 'financing': return settlementMoney(trade.settlement?.financing, masked)
    case 'openedAt': return fmtFullDateTime(trade.openedAt, 'second')
    case 'closedAt': return trade.closedAt ? fmtFullDateTime(trade.closedAt, 'second') : empty
    case 'rMultiple': return fmtR(trade.rMultiple, 4)
    case 'status': return STATUS_META[trade.status].label
    case 'closedTradingDayKey': return trade.closedTradingDayKey ?? empty
    case 'reviewStatus': return trade.reviewStatus === 'unreviewed' ? '待复盘' : '已复盘'
    case 'settlement': {
      const settlement = trade.settlement
      return settlement
        ? sourceLabel[settlement.source] + ' ' + settlement.symbol + ' · ' + fmtMoney(settlement.net, settlement.currency, masked)
        : '未关联'
    }
  }
}

function executionCorrectionValue(field: BrokerExecutionField, value: string | number | null, masked: boolean): string {
  if (value === null) return empty
  if (typeof value === 'string') return field === 'at' ? fmtFullDateTime(value, 'second') : value
  if (field === 'commission') return settlementMoney(value, masked, true)
  if (field === 'quantity' && masked) return '****'
  const formatted = fmtPrice(value)
  return Number(formatted.replace(/,/g, '')) === value ? formatted : String(value)
}

function CorrectionPreview({ trade, preview, masked }: {
  trade: Trade
  preview: ReturnType<typeof previewBrokerCorrection>
  masked: boolean
}) {
  const { after, fields, executionChanges } = preview
  if (!fields.length) return <p className="weekly-reconcile-meta">当前记录已与本行账单一致。</p>
  const tradeFields = fields.filter(field => field !== 'executions')
    .filter(field => field !== 'initialStopLoss' || after.stopLoss !== after.initialStopLoss || !fields.includes('stopLoss'))
  return (
    <>
      <table className="weekly-reconcile-comparison" aria-label={trade.ref + ' 保存变更'}>
        <thead><tr><th scope="col">变更项</th><th scope="col">Atlas 当前</th><th scope="col">保存后</th></tr></thead>
        {tradeFields.length > 0 && (
          <tbody>{tradeFields.map(field => (
            <tr key={field}>
              <th scope="row">{fieldLabel[field]}</th>
              <td>{correctionValue(field, trade, masked)}</td>
              <td><strong>{correctionValue(field, after, masked)}</strong></td>
            </tr>
          ))}</tbody>
        )}
        {executionChanges.map(({ action, execution, fields: changes }) => (
          <tbody key={execution.kind + ':' + execution.id}>
            <tr className="weekly-reconcile-execution">
              <th scope="rowgroup" colSpan={3}>
                {executionActionLabel[action]}{execution.kind === 'open' ? '开仓成交' : '平仓成交'}
                <span>{execution.kind === 'open' ? '订单' : '成交编号'} {execution.id}</span>
              </th>
            </tr>
            {changes.map(({ field, before, after }) => (
              <tr key={field}>
                <th scope="row">{executionFieldLabel[field]}</th>
                <td>{executionCorrectionValue(field, before, masked)}</td>
                <td><strong>{executionCorrectionValue(field, after, masked)}</strong></td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      {fields.includes('rMultiple') && after.rMultiple === null && (
        <p className="weekly-reconcile-meta">缺少开仓风险和阶段基准，保存后 R 留空。</p>
      )}
    </>
  )
}

function ReportDisclosure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="weekly-reconcile-disclosure">
      <summary><DisclosureIcon kind="menu" size={ICON_SM} />{label}</summary>
      {children}
    </details>
  )
}

function stopDistanceLabel(trade: Trade) {
  const ticks = initialStopDistance(trade).value
  return ticks === null ? empty : ticks + ' ticks'
}

function OpeningPreview({ records, showNewRefs, masked, label }: {
  records: readonly PlannedBrokerTrade[]
  showNewRefs: boolean
  masked: boolean
  label: string
}) {
  return (
    <table className="weekly-reconcile-comparison weekly-reconcile-openings" aria-label={label}>
      <thead><tr><th scope="col">保存操作</th><th scope="col">开仓／平仓</th><th scope="col">净盈亏／佣金</th><th scope="col">R 倍数</th></tr></thead>
      <tbody>{records.map(({ before, after, evidence }) => (
        <Fragment key={evidence.id}>
          <tr>
            <th scope="row"><strong>{before ? before.ref : showNewRefs ? after.ref : '新记录'}</strong>
              <small>{before ? '更新原记录' : '新增已平仓记录'}</small></th>
            <td><strong>{fmtFullDateTime(after.openedAt, 'second')}</strong>
              <small>{fmtFullDateTime(evidence.closedAt, 'second')}</small></td>
            <td><strong>{formatTradeCashPnl(after, null, masked)}</strong>
              <small>{settlementMoney(after.settlement?.commission, masked, true)}</small></td>
            <td>{fmtR(after.rMultiple, 4)}</td>
          </tr>
          <tr>
            <th scope="row">{getTradeSessionMeta(after)?.label ?? '时段未设置'}</th>
            <td colSpan={3}>初始止损价 {correctionValue('initialStopLoss', after, masked)} · 距离 {stopDistanceLabel(after)}</td>
          </tr>
        </Fragment>
      ))}</tbody>
    </table>
  )
}

export function WeeklyReconciliationDialog({ scope, librarySession, readOnly, opener, onClose, onPrepareSummary, closeout }: WeeklyReconciliationProps) {
  const trades = useStore(state => state.trades)
  const strategies = useStore(state => state.strategies)
  const currentStage = useStore(state => state.currentLiveStageId)
  const riskPolicies = useStore(state => state.riskPolicyVersions)
  const masked = useStore(state => state.display.privacyMode)
  const symbolIcons = useStore(state => state.symbolIcons)
  const [loadedReport, setLoadedReport] = useState<{ content: BrokerReport; fileName: string } | null>(null)
  const report = loadedReport?.content ?? null
  const [selection, setSelection] = useState<Record<string, string>>({})
  const [newStrategies, setNewStrategies] = useState<Record<string, string>>({})
  const [issue, setIssue] = useState('')
  const [receipt, setReceipt] = useState(0)
  const [adoptAction, setAdoptAction] = useState(false)
  const action = closeout && weekendReviewAction(closeout.review)
  const readiness = useMemo(() => {
    if (!closeout || !report) return undefined
    const scoped = trades.filter(trade => trade.tradeKind === 'live' && trade.liveStageId === scope.stageId)
    const currentTradingDayKey = closeout.currentTradingDayKey
    const { trades: closed } = buildWeeklyReviewTradeSelection(scoped, scope.weekStart, scope.startHour, currentTradingDayKey)
    return auditWeeklyReadiness(scoped, closed, [], { ...scope, currentTradingDayKey }, new Set())
  }, [closeout, report, scope, trades])
  const [activity, setActivity] = useState<'reading' | 'saving' | 'summarizing' | null>(null)
  const working = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const busy = activity !== null

  const { currentTradingDayKey } = useBusinessDateAnchor()
  const context = { trades, riskPolicies, stageId: scope.stageId, startHour: scope.startHour, currentTradingDayKey }
  const riskAmount = brokerRiskAmount(context)
  const rows = useMemo(() => report ? reconcileBrokerWeek(report.results, trades, scope, riskAmount) : [],
    [report, trades, scope, riskAmount])
  const matched = rows.filter(row => row.state === 'same')
  const differences = rows.filter(row => row.state === 'changed')
  const splits = rows.filter(row => row.state === 'split')
  const missing = rows.filter(row => row.state === 'missing')
  const unlinked = rows.filter(row => row.state === 'unmatched')
  const pending = [...differences, ...missing, ...unlinked].map(row => {
    const { evidence, trade, candidates, state } = row
    const blocked = 'blocked' in row && row.blocked
    const id = evidence.id
    const chosen = selection[id] ?? trade?.id ?? ''
    const targets = [trade, ...candidates].filter((item): item is Trade => item !== null)
    const current = targets.find(item => item.id === chosen)
    const preview = current ? previewBrokerCorrection(current, evidence, scope.startHour, riskAmount) : null
    const strategy = chosen === 'new' ? strategies.find(item => item.id === newStrategies[id]) : undefined
    const canAdd = !trade && !blocked && scope.stageId === currentStage && hasCompleteBrokerOpening(evidence)
    const options = [
      { value: '', label: '暂不处理' },
      ...targets.map(item => {
        const date = item.closedAt ?? item.openedAt
        return { value: item.id, label: trade?.id === item.id ? '更新此笔' : item.ref + ' · ' + (date.includes('T') ? fmtDateTime(date) : date) }
      }),
      ...(canAdd ? [{ value: 'new', label: '补录新交易' }] : []),
    ]
    return { evidence, trade, state, chosen, current, preview, strategy, options, blocked }
  }).sort((a, b) => b.evidence.closedAt.localeCompare(a.evidence.closedAt))
  const splitOptions = splits.map(row => ({
    ...row, action: { kind: 'split', trade: row.trade, parts: row.parts } as const,
    key: 'split:' + row.trade.id,
  }))
  const selected: BrokerReconciliationSelection[] = [
    ...splitOptions.filter(row => selection[row.key] === 'split').map(row => row.action),
    ...pending.flatMap(({ evidence, current, preview, strategy }): BrokerReconciliationSelection[] => {
      if (current && preview?.fields.length) return [{ kind: 'update', trade: current, evidence }]
      return strategy ? [{ kind: 'create', strategyId: strategy.id, evidence }] : []
    }),
  ]
  const plan = prepareBrokerReconciliationPlan(selected, context)
  const pendingCount = pending.length + splits.length
  const selectedCount = plan.updateCount + plan.createCount
  const localOnly = report ? unverifiedLocalBrokerTrades(trades, rows, scope) : []
  const reportNet = rows.flatMap(row => row.state === 'split' ? row.parts : [row.evidence])
    .reduce((total, item) => total + toMoneyCents(item.settlement.net), 0) / 100

  const load = async (files: File[]) => {
    if (!files.length || working.current) return
    if (files.length !== 1) {
      setIssue('每次请选择一份 OANDA 合并 CSV。')
      return
    }
    working.current = true
    setActivity('reading')
    setIssue('')
    try {
      const [file] = files
      setLoadedReport({ content: readBrokerReport(await file.text()), fileName: file.name })
      setSelection({})
      setNewStrategies({})
      setReceipt(0)
      setAdoptAction(false)
    } catch (error) {
      setIssue(error instanceof Error ? error.message : '无法读取报表。')
    } finally { working.current = false; setActivity(null) }
  }

  const clearReports = () => {
    if (working.current) return
    setLoadedReport(null)
    setSelection({})
    setNewStrategies({})
    setIssue('')
    setReceipt(0)
    setAdoptAction(false)
  }

  const canSave = Boolean(report && !plan.issue && !busy && !readOnly && (closeout ? rows.length : selectedCount))
  const save = async () => {
    if (!canSave || !report || working.current) return
    working.current = true
    setActivity('saving')
    setIssue('')
    try {
      const result = await commitBrokerReconciliation(plan, report.results, scope, librarySession, closeout && {
        review: closeout.review, unmatchedSourceRows: report.unmatched.length, ...(adoptAction && action ? { action } : {}),
      })
      if (closeout) closeout.onSaved()
      setReceipt(count => count + result.count)
      if (result.trailingSaveFailed) setIssue('核对结果已保存，但仍有其他编辑待保存。')
    } catch (error) {
      setIssue(error instanceof Error ? error.message : '保存失败，请重试。')
    } finally { working.current = false; setActivity(null) }
  }

  const chooseFiles = () => fileInput.current?.click()
  const canSummarize = !readOnly && Boolean(onPrepareSummary && report && rows.length && !selectedCount)
  const prepareSummary = async () => {
    if (!canSummarize || !onPrepareSummary || !report || working.current) return
    working.current = true
    setActivity('summarizing')
    setIssue('')
    try {
      await onPrepareSummary({ matched: matched.length, pending: pendingCount + localOnly.length + report.unmatched.length, saved: receipt })
    } catch (error) {
      setIssue(error instanceof Error ? error.message : '无法预览对账摘要，请重试。')
    } finally { working.current = false; setActivity(null) }
  }
  return (
    <ModalShell title={closeout ? "本周收尾" : "核对券商账单"} description={scope.weekStart + ' 至 ' + scope.weekEnd} size="wide"
      busy={busy} dismissible={!busy} returnFocusTo={opener} onClose={onClose} onDropFiles={files => void load(files)} footer={(
        <>
          {canSave && <div className="weekly-reconcile-footer-info">
            {[
              plan.updateCount ? '更新 ' + plan.updateCount + ' 笔' : null,
              plan.createCount ? '新增 ' + plan.createCount + ' 笔' : null,
            ].filter(Boolean).join(' · ')}
          </div>}
          <Button variant="bordered" size="lg" disabled={busy} onClick={onClose}>关闭</Button>
          {closeout && report && !readOnly ? <Button variant="primary" size="lg" disabled={!canSave} busy={activity === 'saving'} onClick={() => void save()}>
            保存本周收尾
          </Button> : canSummarize ? <Button variant="primary" size="lg" disabled={busy} busy={activity === 'summarizing'} onClick={() => void prepareSummary()}>
            预览对账摘要
          </Button> : pendingCount > 0 && !readOnly
            ? <Button variant="primary" size="lg" disabled={!canSave} busy={activity === 'saving'} onClick={() => void save()}>
                {selectedCount ? '保存 ' + selectedCount + ' 笔核对结果' : '保存核对结果'}
              </Button>
            : !report && <Button variant="primary" size="lg" disabled={busy} onClick={chooseFiles}>
                选择 CSV
              </Button>}
        </>
      )}>
      <input ref={fileInput} type="file" accept=".csv,text/csv" hidden onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        void load(files)
      }} />
      <div className="weekly-reconcile">
        {activity === 'reading' && <InlineStatus tone="progress" title="正在读取账单" />}
        {issue && <InlineStatus tone="error" title={issue} />}
        {closeout && readOnly && <InlineStatus tone="info" title="本周复盘已完成。重新打开该周后可以保存收尾结果。" />}
        {closeout && report && !rows.length && <InlineStatus tone="info" title="账单没有本周可核对的成交。请核对周次或更换报表。" />}
        {!report && !busy && <section className="weekly-reconcile-drop-guide" aria-labelledby="weekly-reconcile-upload-heading">
          <span className="weekly-reconcile-file-icon"><FileSpreadsheet size={ICON_2XL} aria-hidden /></span>
          <div>
            <h3 id="weekly-reconcile-upload-heading">拖入 OANDA 合并 CSV</h3>
            <p className="weekly-reconcile-meta">请选择同时包含订单历史和仓位历史的报表。</p>
          </div>
        </section>}
        {report && loadedReport && (
          <>
            <div className="weekly-reconcile-report">
              <div className="weekly-reconcile-file">
                <span className="weekly-reconcile-file-icon"><FileSpreadsheet size={ICON_SM} aria-hidden /></span>
                <div><p className="weekly-reconcile-file-name">{loadedReport.fileName}</p>
                  <p className="weekly-reconcile-meta">OANDA 合并 CSV</p></div>
              </div>
              <div className="weekly-reconcile-report-actions">
                <Button size="sm" variant="ghost" disabled={busy} onClick={clearReports}>清空报表</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={chooseFiles}><FolderOpen size={ICON_SM} aria-hidden />更换报表</Button>
              </div>
            </div>
            {readiness && <ReportDisclosure label={`复盘资料已检查 ${readiness.checked} 笔，${readiness.affected} 笔有缺项`}>
              {REVIEW_GAP_KEYS.some(key => readiness.counts[key] > 0) && (
                <dl className="weekly-reconcile-totals">
                  {REVIEW_GAP_KEYS.filter(key => readiness.counts[key] > 0).map(key => <div key={key}>
                    <dt>{REVIEW_GAP_LABELS[key]}</dt><dd>{readiness.counts[key]} <small>笔</small></dd>
                  </div>)}
                </dl>
              )}
              <p className="weekly-reconcile-meta">待补复盘正文 · {readiness.rows.filter(row => row.gaps.includes('emptyNote') || row.gaps.includes('screenshotOnly'))
                .map(row => row.trade.ref).join('、') || '无'}</p>
            </ReportDisclosure>}
            {closeout && rows.length > 0 && action && !readOnly && (
              <div className="weekly-reconcile-summary">
                <p className="weekly-reconcile-meta">{action.action}。验收标准为{action.criteria}。</p>
                <Button size="sm" variant="bordered" aria-pressed={adoptAction} disabled={busy}
                  onClick={() => setAdoptAction(value => !value)}>
                  {adoptAction && <Check size={ICON_SM} aria-hidden />}
                  {adoptAction ? '已选择采用下周行动建议' : '同时采用下周行动建议'}
                </Button>
              </div>
            )}
            {report.assumedUsd && <InlineStatus compact tone="info" title="报表未填写币种，金额按 USD 预览。保存前请核对账户结算币种。" />}
            {!!rows.length && (
              <div className="weekly-reconcile-summary" aria-label="本周核对摘要">
                <dl className="weekly-reconcile-totals">
                  {!!differences.length && <div className="is-difference"><dt>有差异</dt><dd>{differences.length} <small>笔</small></dd></div>}
                  {!!splits.length && <div className="is-difference"><dt>待拆分</dt><dd>{splits.length} <small>条</small></dd></div>}
                  {!!missing.length && <div className="is-difference"><dt>待补录</dt><dd>{missing.length} <small>笔</small></dd></div>}
                  {!!unlinked.length && <div className="is-difference"><dt>待核实</dt><dd>{unlinked.length} <small>笔</small></dd></div>}
                  <div><dt>已对上</dt><dd>{matched.length} <small>笔</small></dd></div>
                  <div><dt>可核对净盈亏</dt><dd className={!masked && reportNet !== 0 ? reportNet > 0 ? 'is-profit' : 'is-loss' : ''}>
                    {fmtMoney(reportNet, 'USD', masked)}
                  </dd></div>
                </dl>
              </div>
            )}
            {rows.length === 0
              ? <InlineStatus title="报表在本周没有可核对的平仓记录" />
              : pendingCount === 0 && (
                <InlineStatus compact tone={report.unmatched.length || localOnly.length ? 'info' : 'success'}
                  title={receipt ? '已保存 ' + receipt + ' 笔核对结果' : '所选账单中的可核对记录已对上'} />
              )}
            {pendingCount > 0 && (
              <section className="weekly-reconcile-preview" aria-labelledby="weekly-reconcile-preview-heading">
                <h3 id="weekly-reconcile-preview-heading">{readOnly ? '账单差异' : '保存前预览'}</h3>
                {riskAmount !== null && !masked && <p className="weekly-reconcile-meta">
                  未确认单笔开仓风险时，按阶段基准 1R = {fmtMoney(riskAmount, 'USD').replace(/^\+/, '')} 计算。
                </p>}
                {readOnly && <InlineStatus compact tone="info" title="本周复盘已完成。重新打开周复盘后可保存修正。" />}
                {receipt > 0 && <InlineStatus compact tone="success" title={'已保存 ' + receipt + ' 笔核对结果'} />}
                {plan.issue && <InlineStatus compact tone="error" title={plan.issue} />}
                <ul className="weekly-reconcile-rows">
                  {splitOptions.map(({ action, trade, parts, key }) => {
                    const selectedSplit = plan.batches.find(batch => batch.selection === action)
                    const provisional = selectedSplit ? null : prepareBrokerReconciliationPlan([action], context)
                    const records = selectedSplit?.records ?? provisional?.batches[0]?.records ?? []
                    return (
                      <li className="weekly-reconcile-row" key={key}>
                        <header className="weekly-reconcile-row-header">
                          <SymbolIcon symbol={trade.symbol} overrides={symbolIcons} size={ICON_2XL} />
                          <div className="weekly-reconcile-identity">
                            <div><strong>{trade.ref}</strong><span>{trade.symbol}</span><span className="weekly-reconcile-pending">待拆分</span></div>
                            <p className="weekly-reconcile-meta">{parts.length} 次独立开仓 · 原净盈亏 {formatTradeCashPnl(trade, null, masked)}</p>
                          </div>
                          {!readOnly && <Select value={selection[key] ?? ''} options={[
                            { value: '', label: '暂不处理' }, { value: 'split', label: '拆分为 ' + parts.length + ' 笔' },
                          ]} ariaLabel={'核对操作 ' + trade.ref} disabled={busy}
                            onValueChange={value => setSelection(previous => ({ ...previous, [key]: value }))} />}
                        </header>
                        <OpeningPreview records={records} showNewRefs={Boolean(selectedSplit)} masked={masked} label={trade.ref + ' 拆分预览'} />
                        <p className="weekly-reconcile-meta">
                          原正文和截图随记录保留，每笔成交各自计算净盈亏。
                          {records.some(record => record.after.rMultiple === null) && ' 缺少可核实的风险依据时，R 留空。'}
                        </p>
                      </li>
                    )
                  })}
                  {pending.map(({ evidence, trade, state, chosen, current, preview, strategy, options, blocked }) => {
                    const { settlement, id } = evidence
                    const symbol = current?.symbol ?? trade?.symbol ?? settlement.symbol
                    const ref = current?.ref ?? trade?.ref
                    const closed = fmtFullDateTime(evidence.closedAt, 'second')
                    return (
                      <li className="weekly-reconcile-row" key={id}>
                        <header className="weekly-reconcile-row-header">
                          <SymbolIcon symbol={symbol} overrides={symbolIcons} size={ICON_2XL} />
                          <div className="weekly-reconcile-identity">
                            <div><strong>{ref ?? symbol}</strong>{ref && <span>{symbol}</span>}
                              <span>{evidence.side === 'long' ? '做多' : '做空'}</span>
                              {state === 'missing' && <span className="weekly-reconcile-pending">待补录</span>}
                              {state === 'unmatched' && !current && !strategy &&
                                <span className="weekly-reconcile-pending">{blocked ? '待核实' : '待关联'}</span>}
                            </div>
                            <p className="weekly-reconcile-meta">{sourceLabel[settlement.source]} · 平仓 {closed}</p>
                            {state === 'unmatched' && !blocked && (
                              <p className="weekly-reconcile-meta">
                                数量 {evidence.quantity}{evidence.entry !== null && ' · 开仓价 ' + fmtPrice(evidence.entry)}
                                {evidence.exit !== null && ' · 平仓均价 ' + fmtPrice(evidence.exit)}
                              </p>
                            )}
                          </div>
                          {options.length > 1 && !readOnly && (
                            <Select value={chosen} options={options} disabled={busy} ariaLabel={'核对操作 ' + (ref ?? symbol + ' ' + closed)}
                              className={!trade ? 'weekly-reconcile-link-target' : undefined}
                              onValueChange={value => setSelection(previous => ({ ...previous, [id]: value }))} />
                          )}
                        </header>
                        {current && preview ? <CorrectionPreview trade={current} preview={preview} masked={masked} />
                          : chosen === 'new' ? (
                            <>
                              <div className="weekly-reconcile-new">
                                <Select value={newStrategies[id] ?? ''} options={strategies.map(item => ({ value: item.id, label: item.name }))}
                                  ariaLabel={'新交易策略 ' + symbol} placeholder="选择交易策略" disabled={busy}
                                  onValueChange={value => setNewStrategies(previous => ({ ...previous, [id]: value }))} />
                                {!strategy && <p className="weekly-reconcile-meta">选择策略后显示新记录编号。</p>}
                              </div>
                              {strategy && <OpeningPreview records={plan.batches.find(batch =>
                                batch.selection.kind === 'create' && batch.selection.evidence === evidence)?.records ?? []}
                                showNewRefs masked={masked} label={symbol + ' 补录预览'} />}
                            </>
                          ) : (
                            <p className="weekly-reconcile-meta">
                              {blocked ? '成交归属存在冲突，请核实原记录和完整账单。'
                                : state === 'missing' && !hasCompleteBrokerOpening(evidence) ? '账单缺少开仓信息，补录前需核实开仓时间和价格。'
                                  : state === 'missing' ? scope.stageId === currentStage ? '账单中有这笔成交，可补录到交易日志。' : '历史阶段的补录请先确认交易归属。'
                                    : '本次暂不写入。'}
                              {!trade && ' 净盈亏 ' + fmtMoney(settlement.net, settlement.currency, masked)}
                            </p>
                          )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            )}
            {matched.length > 0 && (
              <ReportDisclosure label={'查看 ' + matched.length + ' 笔已对上的交易'}>
                <ul className="weekly-reconcile-evidence">{matched.map(({ trade, evidence }) => (
                  <li key={evidence.id}>
                    <span><strong>{trade?.ref}</strong> · {trade?.symbol}</span>
                    <span>{fmtMoney(evidence.settlement.net, evidence.settlement.currency, masked)}</span>
                  </li>
                ))}</ul>
              </ReportDisclosure>
            )}
            {report.unmatched.length > 0 && (
              <ReportDisclosure label={report.unmatched.length + ' 条来源记录待核实'}>
                <ul className="weekly-reconcile-evidence">{report.unmatched.map((item, index) => <li key={index}>{item}</li>)}</ul>
              </ReportDisclosure>
            )}
            {localOnly.length > 0 && (
              <ReportDisclosure label={localOnly.length + ' 笔 Atlas 交易未在所选报表中核实'}>
                <ul className="weekly-reconcile-evidence">{localOnly.map(trade => (
                  <li key={trade.id}><span>{trade.ref} · {trade.symbol}</span><span>{formatTradeCashPnl(trade, null, masked)}</span></li>
                ))}</ul>
              </ReportDisclosure>
            )}
          </>
        )}
      </div>
    </ModalShell>
  )
}
