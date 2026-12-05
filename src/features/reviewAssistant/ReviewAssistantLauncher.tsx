import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { registerShortcutHandlers } from '@/shortcuts/engine'
import { useShortcutHint } from '@/shortcuts/useShortcutHint'
import { useStore } from '@/store/useStore'
import { AssistantMark, type AssistantPhase } from './AssistantMark'
import './ReviewAssistant.css'

const Workspace = lazy(() => import('./AssistantWorkspace').then(m => ({ default: m.AssistantWorkspace })))

export function ReviewAssistantLauncher() {
  return <Launcher key={useStore(s => s.librarySession)} />
}

function Launcher() {
  const [st, setSt] = useState<{ m: boolean; v: boolean; p: string | null }>({ m: false, v: false, p: null })
  const [phase, setPhase] = useState<AssistantPhase>('idle')
  const trigger = useRef<HTMLButtonElement>(null)
  const hint = useShortcutHint('global.toggleReviewAssistant')

  const toggle = () => setSt(s => {
    if (s.v) requestAnimationFrame(() => trigger.current?.focus())
    return { m: true, v: !s.v, p: s.p }
  })

  useEffect(() => {
    const off = registerShortcutHandlers({ 'global.toggleReviewAssistant': toggle })
    const onOpen = (e: Event) => {
      const p = (e as CustomEvent<{ prompt?: string }>).detail?.prompt
      if (!p) toggle()
      else setSt({ m: true, v: true, p })
    }
    window.addEventListener('atlas:ai-open', onOpen)
    return () => { off(); window.removeEventListener('atlas:ai-open', onOpen) }
  }, [])

  return <>
    <div className="review-assistant-launcher">
      <IconButton ref={trigger} label="复盘助手" tooltip={hint ? `复盘助手 (${hint})` : '复盘助手'} size="lg"
        className="review-assistant-trigger" aria-expanded={st.v}
        aria-controls={st.v ? 'atlas-review-assistant-workspace' : undefined} onClick={toggle}>
        <AssistantMark phase={phase} />
      </IconButton>
    </div>
    {st.m && (
      <Suspense fallback={null}>
        <Workspace visible={st.v} onClose={() => { setSt(s => ({ ...s, v: false })); trigger.current?.focus() }}
          onPhase={setPhase} pendingPrompt={st.p} onConsumePendingPrompt={() => setSt(s => ({ ...s, p: null }))} />
      </Suspense>
    )}
  </>
}
