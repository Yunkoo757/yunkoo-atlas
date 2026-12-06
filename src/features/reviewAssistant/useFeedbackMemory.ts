import { useCallback, useEffect, useRef, useState } from 'react'
import { getJournalBridge } from '@/storage/runtime'
import { useStore } from '@/store/useStore'
import type { FeedbackMemoryChange, FeedbackMemoryList } from './feedbackMemory'

const FEEDBACK_CHANGED = 'atlas:feedback-memory-changed'

export function useFeedbackMemory(enabled = true) {
  const session = useStore(state => state.librarySession)
  const api = getJournalBridge()?.reviewAssistant
  const [loaded, setLoaded] = useState<{ session: number; list: FeedbackMemoryList }>()
  const [error, setError] = useState('')
  const generation = useRef(0)
  const list = loaded?.session === session ? loaded.list : undefined

  const refresh = useCallback(async () => {
    if (!enabled || !api?.listFeedbackMemories) return
    const started = ++generation.current
    const isCurrent = () => started === generation.current && useStore.getState().librarySession === session
    try {
      const reply = await api.listFeedbackMemories()
      if (!reply.ok) throw new Error(reply.error)
      if (isCurrent()) { setLoaded({ session, list: reply.value }); setError('') }
    } catch (cause) {
      if (isCurrent()) {
        setLoaded(undefined)
        setError(cause instanceof Error ? cause.message : '无法读取反馈记忆。')
      }
    }
  }, [api, enabled, session])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    const onChange = () => void refresh()
    window.addEventListener(FEEDBACK_CHANGED, onChange)
    return () => {
      generation.current++
      window.removeEventListener(FEEDBACK_CHANGED, onChange)
    }
  }, [enabled, refresh])

  const change = useCallback(async (operation: FeedbackMemoryChange) => {
    if (!api?.changeFeedbackMemory || !list || useStore.getState().librarySession !== session) {
      throw new Error('反馈记忆尚未就绪，请重新打开复盘助手。')
    }
    const reply = await api.changeFeedbackMemory(list.libraryToken, operation)
    if (!reply.ok) { void refresh(); throw new Error(reply.error) }
    if (useStore.getState().librarySession !== session) throw new Error('资料库已切换。')
    generation.current++
    setLoaded({ session, list: reply.value })
    window.dispatchEvent(new Event(FEEDBACK_CHANGED))
    return reply.value.item
  }, [api, list, refresh, session])

  return { list, error, change }
}
