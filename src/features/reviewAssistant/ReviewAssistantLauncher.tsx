import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { restoreFocusIfUnclaimed } from '@/lib/restoreFocus'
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
  const [state, setState] = useState<{ mounted: boolean; visible: boolean; prompt: string | null }>(
    { mounted: false, visible: false, prompt: null },
  )
  const [phase, setPhase] = useState<AssistantPhase>('idle')
  const opener = useRef<HTMLElement | null>(null)
  const hint = useShortcutHint('global.toggleReviewAssistant')

  useLayoutEffect(() => {
    if (state.visible) {
      const active = document.activeElement
      opener.current = active instanceof HTMLElement ? active : null
      return
    }
    const target = opener.current
    if (!target) return
    const frame = requestAnimationFrame(() => restoreFocusIfUnclaimed(target))
    return () => cancelAnimationFrame(frame)
  }, [state.visible])

  const open = useCallback((prompt: string) => {
    setState({ mounted: true, visible: true, prompt })
  }, [])

  const close = useCallback(() => {
    setState(previous => ({ ...previous, visible: false, prompt: null }))
  }, [])

  const toggle = useCallback(() => {
    setState(previous => ({ mounted: true, visible: !previous.visible, prompt: null }))
  }, [])

  useEffect(() => {
    const off = registerShortcutHandlers({ 'global.toggleReviewAssistant': toggle })
    const onOpen = (e: Event) => {
      const p = (e as CustomEvent<{ prompt?: string }>).detail?.prompt
      if (p) open(p)
      else toggle()
    }
    window.addEventListener('atlas:ai-open', onOpen)
    return () => { off(); window.removeEventListener('atlas:ai-open', onOpen) }
  }, [open, toggle])

  return <>
    <div className="review-assistant-launcher">
      <IconButton label="复盘助手" tooltip={hint ? `复盘助手 (${hint})` : '复盘助手'} size="lg"
        className="review-assistant-trigger" aria-expanded={state.visible}
        aria-controls={state.visible ? 'atlas-review-assistant-workspace' : undefined} onClick={toggle}>
        <AssistantMark phase={phase} />
      </IconButton>
    </div>
    {state.mounted && (
      <Suspense fallback={null}>
        <Workspace visible={state.visible} onClose={close} onPhase={setPhase} pendingPrompt={state.prompt}
          onConsumePendingPrompt={() => setState(previous => ({ ...previous, prompt: null }))} />
      </Suspense>
    )}
  </>
}
