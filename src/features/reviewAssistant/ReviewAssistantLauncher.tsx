import { lazy, Suspense, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { useStore } from '@/store/useStore'
import { AssistantMark, type AssistantPhase } from './AssistantMark'
import './ReviewAssistant.css'

const Workspace = lazy(() => import('./AssistantWorkspace').then(module => ({ default: module.AssistantWorkspace })))

export function ReviewAssistantLauncher() {
  const session = useStore(state => state.librarySession)
  return <Launcher key={session} />
}

function Launcher() {
  const [mounted, setMounted] = useState(false)
  const [visible, setVisible] = useState(false)
  const [phase, setPhase] = useState<AssistantPhase>('idle')
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => {
    setVisible(false)
    trigger.current?.focus()
  }
  return <>
    <div className="review-assistant-launcher">
      <IconButton ref={trigger} label="复盘助手" tooltip="复盘助手" size="lg" className="review-assistant-trigger"
        aria-expanded={visible} aria-controls={visible ? 'atlas-review-assistant-workspace' : undefined}
        onClick={() => {
          if (visible) { close(); return }
          setMounted(true)
          setVisible(true)
        }}>
        <AssistantMark phase={phase} />
      </IconButton>
    </div>
    {mounted && <Suspense fallback={null}><Workspace visible={visible} onClose={close} onPhase={setPhase} /></Suspense>}
  </>
}
