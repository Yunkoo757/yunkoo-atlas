import { ICON_SM } from '@/icons/iconSize'
import { useMemo, useState, useEffect, useCallback } from 'react'
import { Ban, LockKeyhole, RotateCcw } from '@/icons/appIcons'
import { Tooltip } from '@/components/ui/Tooltip'
import { IconButton } from '@/components/ui/IconButton'
import { Button } from '@/components/ui/Button'
import { SearchField } from '@/components/ui/SearchField'
import type { WindowHotkeyState } from '@/lib/windowHotkeyBinding'
import { SHORTCUT_ACTIONS } from '@/shortcuts/actions'
import { formatBinding } from '@/shortcuts/format'
import { chordFromEvent, chordKey, chordsEqual, isSequence, parseChordKey } from '@/shortcuts/chords'
import type { KeyChord } from '@/shortcuts/types'
import { resolveBinding } from '@/shortcuts/bindingRules'
import { useShortcutStore } from '@/store/shortcutStore'
import { toast } from '@/lib/toast'
import { ShortcutKeycaps } from '@/views/settings/ShortcutKeycaps'
import { WindowHotkeySetting } from '@/views/settings/WindowHotkeySetting'
import { useStore } from '@/store/useStore'
import '@/views/ShortcutsView.css'

const WINDOW_HOTKEY_LOADING_COPY = '正在读取系统快捷键，请稍候'

export function ShortcutsPanel() {
  const strategies = useStore((s) => s.strategies)
  const sidebarWorkspaceItems = useStore((s) => s.display.sidebarWorkspaceItems)
  const bindings = useShortcutStore((s) => s.bindings)
  const assignBinding = useShortcutStore((s) => s.assignBinding)
  const setBinding = useShortcutStore((s) => s.setBinding)
  const resetBinding = useShortcutStore((s) => s.resetBinding)
  const resetAllBindings = useShortcutStore((s) => s.resetAllBindings)
  const resetAllBindingsForWindowHotkey = useShortcutStore(
    (s) => s.resetAllBindingsForWindowHotkey,
  )
  const [recordingId, setRecordingId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [windowHotkeyState, setWindowHotkeyState] = useState<WindowHotkeyState | null>(null)
  const isElectron = window.journalBridge?.isElectron === true
  const windowHotkeyLoading = isElectron && windowHotkeyState === null

  const categories = useMemo(() => {
    const map = new Map<string, typeof SHORTCUT_ACTIONS>()
    const strategyNames = new Map(strategies.map((strategy) => [strategy.id, strategy.name]))
    const visibleStrategyNames = sidebarWorkspaceItems.flatMap((item) => {
      if (item.target.kind !== 'strategy') return []
      const name = strategyNames.get(item.target.strategyId)
      return name ? [name] : []
    })
    for (const action of SHORTCUT_ACTIONS) {
      const strategySlotMatch = /^nav\.strategySlot(\d+)$/.exec(action.id)
      const strategySlot = strategySlotMatch ? Number(strategySlotMatch[1]) : null
      if (strategySlot && !visibleStrategyNames[strategySlot - 1]) continue
      const presentedAction = strategySlot
        ? { ...action, label: visibleStrategyNames[strategySlot - 1]! }
        : action
      const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
      const searchable = `${presentedAction.label} ${action.category} ${formatBinding(resolveBinding(action.id, bindings))}`.toLocaleLowerCase()
      if (!words.every(word => searchable.includes(word))) continue
      if (!map.has(action.category)) map.set(action.category, [])
      map.get(action.category)!.push(presentedAction)
    }
    return [...map.entries()]
  }, [sidebarWorkspaceItems, strategies, query, bindings])

  const onRecordKey = useCallback(
    (e: KeyboardEvent) => {
      if (!recordingId) return
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()

      if (e.key === 'Escape') {
        setRecordingId(null)
        return
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        setBinding(recordingId, null)
        setRecordingId(null)
        toast('快捷键已禁用', { tone: 'success' })
        return
      }

      if (e.repeat) return

      const rawChord = chordFromEvent(e)
      if (!rawChord.key) return
      const chord: KeyChord = rawChord.key === '`' && !rawChord.mod && !rawChord.alt
        ? { key: '`' }
        : rawChord

      if (windowHotkeyState?.registered && chordsEqual(chord, windowHotkeyState.binding)) {
        toast('该按键已用于显示/隐藏 Trader Atlas，请先修改系统快捷键', { tone: 'warning' })
        return
      }

      const result = assignBinding(recordingId, chord)
      if (!result.ok) {
        toast(result.error, { tone: 'warning' })
        return
      }

      setRecordingId(null)
      if (result.clearedLabels.length > 0) {
        toast(`已更新，并覆盖「${result.clearedLabels.join('、')}」`, { tone: 'success' })
      } else {
        toast('快捷键已更新', { tone: 'success' })
      }
    },
    [recordingId, assignBinding, setBinding, windowHotkeyState],
  )

  useEffect(() => {
    if (!recordingId) return
    window.addEventListener('keydown', onRecordKey, true)
    return () => window.removeEventListener('keydown', onRecordKey, true)
  }, [recordingId, onRecordKey])

  return (
    <div className="settings-page settings-page--form shortcuts-panel">
      <div className="settings-page-head shortcuts-panel-head">
        <h1 className="settings-page-title">键盘快捷键</h1>
        {Object.keys(bindings).length > 0 ? <Button
          variant="ghost"
          size="sm"
          className="shortcuts-reset-all"
          aria-label={windowHotkeyLoading
            ? `恢复全部默认，${WINDOW_HOTKEY_LOADING_COPY}`
            : undefined}
          disabled={windowHotkeyLoading}
          onClick={() => {
            if (!windowHotkeyState?.registered) {
              resetAllBindings()
              toast('已恢复全部默认快捷键', { tone: 'success' })
              return
            }
            const labels = resetAllBindingsForWindowHotkey(windowHotkeyState.binding)
            if (labels.length > 0) {
              toast(`已恢复全部默认；因系统快捷键占用，保留禁用「${labels.join('、')}」`, { tone: 'warning' })
            } else {
              toast('已恢复全部默认快捷键', { tone: 'success' })
            }
          }}
        >
          <RotateCcw size={ICON_SM} />
          恢复全部默认
        </Button> : null}
      </div>
      <SearchField
        className="shortcuts-search"
        label="查找快捷键"
        placeholder="查找动作或按键…"
        value={query}
        onChange={(value) => {
          setQuery(value)
          setRecordingId(null)
        }}
      />
      <div hidden={!!query}>{isElectron ? <WindowHotkeySetting onStateChange={setWindowHotkeyState} /> : null}</div>
      {!categories.length && <p role="status">没有匹配的快捷键</p>}
      {categories.map(([category, actions]) => (
        <section key={category} className="shortcuts-section">
          <h2 className="shortcuts-group-label">{category}</h2>
          <div className="shortcuts-table">
            {actions.map((action) => {
              const binding = resolveBinding(action.id, bindings)
              const isRecording = recordingId === action.id
              const isDefault = !action.sequenceFixed && !(action.id in bindings)
              const bindingLabel = formatBinding(binding)
              return (
                <div
                  key={action.id}
                  className={`shortcuts-row${isRecording ? ' is-recording' : ''}`}
                >
                  <span className="shortcuts-label">{action.label}</span>
                  <div className="shortcuts-row-controls">
                    {action.sequenceFixed ? (
                      <Tooltip
                        label={`${action.label}为固定序列快捷键`}
                        content="固定序列快捷键"
                      >
                        <span
                          className="shortcuts-capture is-fixed"
                          aria-label={`${bindingLabel}，固定快捷键`}
                        >
                          <ShortcutKeycaps binding={binding} />
                          <LockKeyhole size={ICON_SM} />
                        </span>
                      </Tooltip>
                    ) : (
                      <Tooltip asChild showOnFocus disabled={Boolean(binding) || isRecording || windowHotkeyLoading}
                        label={action.label} content="按 Enter 开始录制快捷键">
                        <button
                          type="button"
                          className="shortcuts-capture"
                          aria-label={
                            windowHotkeyLoading
                              ? `${action.label}，${WINDOW_HOTKEY_LOADING_COPY}`
                              : isRecording
                              ? `${action.label}，等待输入新快捷键`
                              : `${action.label}，当前快捷键 ${bindingLabel}，按 Enter 或点击修改`
                          }
                          aria-pressed={isRecording}
                          disabled={windowHotkeyLoading}
                          onClick={() => setRecordingId(isRecording ? null : action.id)}
                          onBlur={() => {
                            if (isRecording) setRecordingId(null)
                          }}
                        >
                          {isRecording ? (
                            <span className="shortcuts-recording">
                              <span className="shortcuts-recording-dot" />
                              按下新快捷键 · Esc 取消
                            </span>
                          ) : (
                            <ShortcutKeycaps binding={binding} />
                          )}
                        </button>
                      </Tooltip>
                    )}

                    <span className="shortcuts-actions">
                      {!isDefault && !action.sequenceFixed && (
                        <IconButton
                          className="shortcuts-action"
                          tooltip="恢复默认"
                          label={windowHotkeyLoading
                            ? `恢复${action.label}的默认快捷键，${WINDOW_HOTKEY_LOADING_COPY}`
                            : `恢复${action.label}的默认快捷键`}
                          disabled={windowHotkeyLoading}
                          onClick={() => {
                            setRecordingId(null)
                            if (
                              windowHotkeyState?.registered &&
                              action.defaultBinding &&
                              !isSequence(action.defaultBinding) &&
                              chordsEqual(action.defaultBinding, windowHotkeyState.binding)
                            ) {
                              setBinding(action.id, null)
                              toast('该按键已用于显示/隐藏 Trader Atlas，请先修改系统快捷键', { tone: 'warning' })
                              return
                            }
                            resetBinding(action.id)
                            toast('已恢复默认', { tone: 'success' })
                          }}
                        >
                          <RotateCcw size={ICON_SM} />
                        </IconButton>
                      )}
                      {binding && !isSequence(binding) && !action.sequenceFixed && (
                        <IconButton
                          className="shortcuts-action"
                          tooltip="禁用快捷键"
                          label={`禁用${action.label}快捷键`}
                          onClick={() => {
                            setRecordingId(null)
                            setBinding(action.id, null)
                            toast('已禁用', { tone: 'success' })
                          }}
                        >
                          <Ban size={ICON_SM} />
                        </IconButton>
                      )}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

export function bindingFromChordKey(raw: string): KeyChord | null {
  return parseChordKey(raw)
}

export function exportChordKey(c: KeyChord): string {
  return chordKey(c)
}
