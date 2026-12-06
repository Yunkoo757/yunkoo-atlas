import { create } from 'zustand'

export type AssistantLauncherPosition = 'bottom-right' | 'titlebar'

const STORAGE_KEY = 'atlas.reviewAssistant.launcherPosition.v1'

function readPosition(): AssistantLauncherPosition {
  try {
    if (window.localStorage.getItem(STORAGE_KEY) === 'titlebar') return 'titlebar'
  } catch {
    // 使用默认入口位置。
  }
  return 'bottom-right'
}

export const useAssistantLauncherPosition = create<{
  position: AssistantLauncherPosition
  setPosition: (position: AssistantLauncherPosition) => void
}>((set) => ({
  position: readPosition(),
  setPosition(position) {
    try {
      window.localStorage.setItem(STORAGE_KEY, position)
    } catch {
      // 本地存储不可用时，位置在当前窗口仍然生效。
    }
    set({ position })
  },
}))
