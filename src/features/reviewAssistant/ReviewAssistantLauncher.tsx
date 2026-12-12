import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { Tooltip } from '@/components/ui/Tooltip'
import { ShortcutTooltip } from '@/components/ShortcutTooltip'
import { restoreFocusIfUnclaimed } from '@/lib/restoreFocus'
import { registerShortcutHandlers } from '@/shortcuts/engine'
import { useShortcutHint } from '@/shortcuts/useShortcutHint'
import { useStore } from '@/store/useStore'
import { AssistantMark, type AssistantPhase } from './AssistantMark'
import { useAssistantLauncherPosition } from './launcherPosition'
import './ReviewAssistant.css'

const Workspace = lazy(() => import('./AssistantWorkspace').then(m => ({ default: m.AssistantWorkspace })))

export function ReviewAssistantLauncher({ triggerHost }: { triggerHost: HTMLElement }) {
  return <Launcher key={useStore(s => s.librarySession)} triggerHost={triggerHost} />
}

function Launcher({ triggerHost }: { triggerHost: HTMLElement }) {
  const [state, setState] = useState<{ mounted: boolean; visible: boolean; prompt: string | null; target?: import('./reviewTarget').ReviewAssistantTarget }>(
    { mounted: false, visible: false, prompt: null },
  )
  const [phase, setPhase] = useState<AssistantPhase>('idle')
  const opener = useRef<HTMLElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const position = useAssistantLauncherPosition(state => state.position)
  const { hint } = useShortcutHint('global.toggleReviewAssistant')

  useLayoutEffect(() => {
    if (state.visible) {
      const active = document.activeElement
      opener.current = active instanceof HTMLElement ? active : null
      return
    }
    const target = opener.current
    if (!target) return
    const frame = requestAnimationFrame(() => restoreFocusIfUnclaimed(target.isConnected ? target : triggerRef.current))
    return () => cancelAnimationFrame(frame)
  }, [state.visible])

  const open = useCallback((prompt: string, target?: import('./reviewTarget').ReviewAssistantTarget) => {
    setState({ mounted: true, visible: true, prompt, target })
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
      if (p) open(p, (e as CustomEvent).detail.target)
      else toggle()
    }
    window.addEventListener('atlas:ai-open', onOpen)
    return () => { off(); window.removeEventListener('atlas:ai-open', onOpen) }
  }, [open, toggle])

  const triggerProps = {
    ref: triggerRef,
    className: 'review-assistant-trigger',
    'aria-expanded': state.visible,
    'aria-controls': state.visible ? 'atlas-review-assistant-workspace' : undefined,
    onClick: toggle,
  }
  const mark = <AssistantMark phase={phase} />
  const trigger = position === 'titlebar'
    ? <Button {...triggerProps} size="sm" aria-label="复盘助手">{mark}</Button>
    : <IconButton {...triggerProps} size="lg" label="复盘助手">{mark}</IconButton>
  const control = hint
    ? <ShortcutTooltip actionId="global.toggleReviewAssistant" label="复盘助手">{trigger}</ShortcutTooltip>
    : <Tooltip asChild label="复盘助手" content="复盘助手">{trigger}</Tooltip>

  return <div className="review-assistant-layout" data-launcher-position={position}>
    {position === 'titlebar'
      ? createPortal(control, triggerHost)
      : <div className="review-assistant-launcher">{control}</div>}
    {state.mounted && (
      <Suspense fallback={null}>
        <Workspace visible={state.visible} onClose={close} onPhase={setPhase} pendingPrompt={state.prompt} pendingTarget={state.target}
          onConsumePendingPrompt={() => setState(previous => ({ ...previous, prompt: null }))} />
      </Suspense>
    )}
  </div>
}
