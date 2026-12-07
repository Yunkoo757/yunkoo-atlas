import { Link, type LinkProps } from 'react-router-dom'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { AssetObjectUrlScope } from '@/storage/assetObjectUrls'
import { getStorage } from '@/storage/provider'
import { useShortcutStore } from '@/store/shortcutStore'
import { useStore } from '@/store/useStore'
import { AssistantMarkdown } from './AssistantMarkdownView'
import type { SystemReviewDetails } from './systemReview'

export function SystemReviewSources({ review, internalLink }: { review: SystemReviewDetails; internalLink: (href: string) => Pick<LinkProps, 'to' | 'onClick'> }) {
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  const comparison = review.comparison
  async function showOriginal(assetId: string, recordId = review.recordId) {
    const state = useStore.getState()
    if (!state.trades.some(trade => trade.id === recordId && !trade.deletedAt)) {
      setError('原记录已不可用。')
      return
    }
    const lease = new AssetObjectUrlScope()
    setOpening(true)
    setError('')
    try {
      const url = await lease.get(getStorage(), assetId)
      if (useStore.getState().librarySession !== state.librarySession || !root.current?.isConnected) return
      if (!url) throw new Error()
      useShortcutStore.getState().openLightbox([url], 0)
    } catch {
      setError('引用的原图已无法读取。')
    } finally {
      lease.release()
      setOpening(false)
    }
  }

  return <div ref={root} className="assistant-system-sources">
    {comparison && <section className="assistant-system-rule" aria-label="已确认案例对照">
      <h4>已确认案例对照 · 导航 4</h4>
      <Link {...internalLink('/trade/' + encodeURIComponent(comparison.ref))}>打开原案例 {comparison.ref}</Link>
      <p>当时的纠正 · {comparison.correction}</p>
      {comparison.rows.map((row, i) => <div key={i}>
        <strong>{row.kind}条件</strong><p>{row.explanation}</p>
        <details className="assistant-answer-evidence"><DisclosureSummary>{row.originalAssetId ? '查看两图依据' : '查看两笔原句'}</DisclosureSummary>
          <p>原案例 · {row.original}</p><p>本笔 · {row.current}</p>
          {row.originalAssetId && <Button size="sm" variant="ghost" disabled={opening} onClick={() => void showOriginal(row.originalAssetId!, comparison.id)}>打开案例原图</Button>}
          {row.currentAssetId && <Button size="sm" variant="ghost" disabled={opening} onClick={() => void showOriginal(row.currentAssetId!)}>打开本笔原图</Button>}
        </details>
      </div>)}
      {comparison.assetIds.map((id, i) => <Button key={id} size="sm" variant="ghost" disabled={opening}
        onClick={() => void showOriginal(id, comparison.id)}>案例原图 {i + 1}</Button>)}
      {comparison.currentAssetIds?.map((id, i) => <Button key={id} size="sm" variant="ghost" disabled={opening}
        onClick={() => void showOriginal(id)}>本笔原图 {i + 1}</Button>)}
      <details className="assistant-answer-evidence"><DisclosureSummary>案例原规则 · {comparison.versionLabel} · 第 {comparison.rule.line} 行</DisclosureSummary>
        <p>{comparison.rule.text}</p></details>
    </section>}
    {review.originalNavigation && <details className="assistant-answer-evidence">
      <DisclosureSummary>查看原规则</DisclosureSummary>
      <AssistantMarkdown text={review.originalNavigation} subsection />
    </details>}
    {review.rules?.map(rule => <details key={rule.id} data-system-rule={rule.id} className="assistant-answer-evidence assistant-system-rule">
      <DisclosureSummary>原规则 · {rule.versionLabel && rule.versionLabel + ' · '}{rule.navigation ? `导航 ${rule.navigation}` : rule.heading} <span>第 {rule.line} 行</span></DisclosureSummary>
      {rule.text.startsWith('|') ? <p>{rule.text.split('|').map(text => text.trim()).filter(Boolean).join(' · ')}</p>
        : <AssistantMarkdown text={rule.text} subsection />}
    </details>)}
    {!!review.evidence?.length && <details open={!review.needsEvidence} className="assistant-answer-evidence">
      <DisclosureSummary>当时证据 <span>{review.evidence.length} 项</span></DisclosureSummary>
      <ul className="assistant-record-list">
        {review.evidence.map(item => <li key={item.id} className="assistant-system-rule">
          {item.assetId ? <Button variant="ghost" size="sm" disabled={opening}
            onClick={() => void showOriginal(item.assetId!, item.recordId)}>打开{item.label}</Button> : <strong>{item.label}</strong>}
          {item.text && <p>{item.text}</p>}
          {item.observation && <p>模型观察 · {item.observation}</p>}
          {review.rules?.filter(rule => item.ruleIds?.includes(rule.id)).map(rule =>
            <Button key={rule.id} variant="ghost" size="sm" onClick={() => {
              const disclosure = Array.from(root.current?.querySelectorAll<HTMLDetailsElement>('details[data-system-rule]') ?? [])
                .find(element => element.dataset.systemRule === rule.id)
              if (disclosure) {
                disclosure.open = true
                disclosure.querySelector('summary')?.focus()
                disclosure.scrollIntoView({ block: 'nearest' })
              }
            }}>对应原文 · 第 {rule.line} 行</Button>)}
        </li>)}
      </ul>
    </details>}
    {error && <InlineStatus compact tone="warning" title={error} />}
  </div>
}
