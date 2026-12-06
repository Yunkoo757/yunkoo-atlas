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

export function SystemReviewSources({ review }: { review: SystemReviewDetails }) {
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  async function showOriginal(assetId: string) {
    const state = useStore.getState()
    if (!state.trades.some(trade => trade.id === review.recordId && !trade.deletedAt)) {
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
    {review.originalNavigation && <details className="assistant-answer-evidence">
      <DisclosureSummary>查看原规则</DisclosureSummary>
      <AssistantMarkdown text={review.originalNavigation} subsection />
    </details>}
    {review.rules?.map(rule => <details key={rule.id} className="assistant-answer-evidence assistant-system-rule">
      <DisclosureSummary>原规则 · {rule.navigation ? `导航 ${rule.navigation}` : rule.heading} <span>第 {rule.line} 行</span></DisclosureSummary>
      {rule.text.startsWith('|') ? <p>{rule.text.split('|').map(text => text.trim()).filter(Boolean).join(' · ')}</p>
        : <AssistantMarkdown text={rule.text} subsection />}
    </details>)}
    {!!review.evidence?.length && <details className="assistant-answer-evidence">
      <DisclosureSummary>当时证据 <span>{review.evidence.length} 项</span></DisclosureSummary>
      <ul className="assistant-record-list">
        {review.evidence.map(item => <li key={item.id} className="assistant-system-rule">
          {item.assetId ? <Button variant="ghost" size="sm" disabled={opening}
            onClick={() => void showOriginal(item.assetId!)}>打开{item.label}</Button> : <strong>{item.label}</strong>}
          {item.text && <p>{item.text}</p>}
          {item.observation && <p>模型观察 · {item.observation}</p>}
        </li>)}
      </ul>
      {error && <InlineStatus compact tone="warning" title={error} />}
    </details>}
  </div>
}
