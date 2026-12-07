import type { CohortSelection } from './cohortReview'
import type { TimingReading } from './entryTiming'

interface TimingCheckpoint {
  investigation: string
  completed: string[]
  images: Record<string, { digest: string; reading: TimingReading }>
}

const keyFor = (library: string, scope: string) => 'atlas.reviewAssistant.timing.v1.' + JSON.stringify([library,scope])

export function timingCheckpoint(library: string, scope: string, selection: CohortSelection) {
  const key = keyFor(library, scope)
  const id = selection.investigationId
  let state: TimingCheckpoint = {investigation:id ?? '',completed:[],images:{}}
  if (id && library) {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (stored?.investigation === id && Array.isArray(stored.completed) && stored.images && typeof stored.images === 'object') state = stored
    } catch { /* Reading charts remains available when storage is unavailable. */ }
  }
  function save() {
    if (!id || !library) return
    try { localStorage.setItem(key, JSON.stringify(state)) } catch { /* Quota may limit resumption. */ }
  }
  return {
    count: state.completed.length,
    async read(imageKey: string, input: string | Blob, transcribe: () => Promise<TimingReading>, isCurrent: () => boolean) {
      const bytes = await crypto.subtle.digest('SHA-256', typeof input==='string' ? new TextEncoder().encode(input) : await input.arrayBuffer())
      const digest = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('')
      const cached = state.images[imageKey]
      if (cached?.digest === digest && !cached.reading.transcriptionFailed) return cached.reading
      const reading = await transcribe()
      if (isCurrent()) {
        state.images[imageKey] = {digest,reading}
        save()
      }
      return reading
    },
    complete(row: string) {
      if (!state.completed.includes(row)) { state.completed.push(row); save() }
    },
  }
}

export function clearTimingCheckpoint(library: string, scope: string) {
  try { localStorage.removeItem(keyFor(library,scope)) } catch { /* Storage may be unavailable. */ }
}

export const resumeTimingLabel = (count: number, total: number) => '继续上次调查（已核对 '+count+'/'+total+' 笔）'
