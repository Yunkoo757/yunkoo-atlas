import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/Button'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Select } from '@/components/ui/Select'
import { useAssistantLauncherPosition, type AssistantLauncherPosition } from '@/features/reviewAssistant/launcherPosition'
import { toast } from '@/lib/toast'
import type { KeyChord, ShortcutBinding } from '@/shortcuts/types'
import { useShortcutStore } from '@/store/shortcutStore'
import {
  REVIEW_ASSISTANT_SETTINGS_PATH, DEFAULT_DEEPSEEK_MODEL,
  type ReviewAssistantSettings,
} from '@/features/reviewAssistant/contracts'
import {
  AI_PROVIDER_PRESETS, DEFAULT_AI_BASE_URL, inferVisionSupport, PLAYBOOK_LIMIT,
} from '@/features/reviewAssistant/agentContracts'
import {
  DEFAULT_DIAGNOSIS_PROMPTS,
  DIAGNOSIS_PREVIEW_CASES, DIAGNOSIS_PROMPT_IDS, DIAGNOSIS_PROMPT_LABELS, DIAGNOSIS_PROMPT_LIMIT,
  type DiagnosisPromptId, type ReviewAssistantPrompts,
} from '@/features/reviewAssistant/diagnosisPrompts'
import { getJournalBridge } from '@/storage/runtime'
import { SystemRulesSettings } from './SystemRulesSettings'
import { FeedbackMemorySettings } from './FeedbackMemorySettings'
import './ReviewAssistantSettingsPanel.css'

const LAUNCHER_POSITIONS: ReadonlyArray<{ value: AssistantLauncherPosition; label: string }> = [
  { value: 'bottom-right', label: '右下角悬浮' },
  { value: 'titlebar', label: '右上角窗口栏' },
]

const settingsGroups = [
  { value: 'rules', label: '规则与记忆' },
  { value: 'preferences', label: '使用偏好' },
  { value: 'connection', label: '模型连接' },
] as const

export function ReviewAssistantSettingsPanel() {
  const { search } = useLocation()
  const navigate = useNavigate()
  const section = new URLSearchParams(search).get('section')
  const group = section === 'connection' ? 'connection'
    : section === 'preferences' || section === 'playbook' ? 'preferences' : 'rules'
  const selectGroup = (next: string) => navigate(next === 'rules' ? REVIEW_ASSISTANT_SETTINGS_PATH : REVIEW_ASSISTANT_SETTINGS_PATH + '?section=' + next)

  const api = getJournalBridge()?.reviewAssistant
  const position = useAssistantLauncherPosition(state => state.position)
  const setPosition = useAssistantLauncherPosition(state => state.setPosition)
  const [settings, setSettings] = useState<ReviewAssistantSettings | null>(null)
  const [model, setModel] = useState(DEFAULT_DEEPSEEK_MODEL)
  const [baseUrl, setBaseUrl] = useState(DEFAULT_AI_BASE_URL)
  const [visionEnabled, setVisionEnabled] = useState(false)
  const [key, setKey] = useState('')
  const [remove, setRemove] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | null>(null)
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null)
  const pending = useRef(false)

  const accept = (value: ReviewAssistantSettings) => {
    const resolvedBase = value.baseUrl ?? DEFAULT_AI_BASE_URL
    setSettings(value)
    setModel(value.model)
    setBaseUrl(resolvedBase)
    setVisionEnabled(value.visionEnabled ?? inferVisionSupport(value.model, resolvedBase))
    setKey('')
    setRemove(false)
  }

  useEffect(() => {
    if (!api) return
    let cancelled = false
    void api.getSettings().then(result => {
      if (cancelled) return
      if (result.ok) accept(result.value)
      else setFeedback({ text: result.error, error: true })
    }).catch(() => {
      if (!cancelled) setFeedback({ text: '无法读取复盘助手设置。', error: true })
    })
    return () => { cancelled = true }
  }, [api])

  const normalizedBase = baseUrl.trim().replace(/\/+$/, '') || DEFAULT_AI_BASE_URL
  const savedBase = settings?.baseUrl ?? DEFAULT_AI_BASE_URL
  const savedVision = settings ? (settings.visionEnabled ?? inferVisionSupport(settings.model, savedBase)) : false
  const changed = Boolean(settings && (
    settings.model !== model.trim() ||
    savedBase !== normalizedBase ||
    savedVision !== visionEnabled ||
    key.trim() ||
    remove
  ))
  const canTest = Boolean(settings && model.trim() && !remove && (key.trim() || settings.configured))

  const activePreset = AI_PROVIDER_PRESETS.find(p => p.baseUrl === normalizedBase) ?? AI_PROVIDER_PRESETS[0]

  const selectProviderPreset = (presetId: string) => {
    const preset = AI_PROVIDER_PRESETS.find(p => p.id === presetId)
    if (!preset) return
    setBaseUrl(preset.baseUrl)
    setModel(preset.models[0])
    setVisionEnabled(preset.visionDefault)
    setFeedback(null)
  }

  const apply = async (mode: 'save' | 'test') => {
    if (!api || pending.current) return
    pending.current = true
    setBusy(mode)
    setFeedback(null)
    try {
      if (mode === 'save') {
        const result = await api.configure({
          model: model.trim(),
          baseUrl: normalizedBase === DEFAULT_AI_BASE_URL ? '' : normalizedBase,
          visionEnabled,
          credential: remove ? { kind: 'remove' } : key.trim() ? { kind: 'replace', apiKey: key.trim() } : { kind: 'keep' },
        })
        if (!result.ok) throw new Error(result.error)
        accept(result.value)
        setFeedback({ text: '设置已保存。', error: false })
      } else {
        const draft = changed
          ? {
              model: model.trim(),
              baseUrl: normalizedBase === DEFAULT_AI_BASE_URL ? '' : normalizedBase,
              ...(key.trim() ? { apiKey: key.trim() } : {}),
            }
          : undefined
        const result = await api.test(draft)
        if (!changed) {
          const latest = await api.getSettings().catch(() => null)
          if (latest?.ok) accept(latest.value)
        }
        if (!result.ok) throw new Error(result.error)
        setFeedback({
          text: changed
            ? `连接成功，${result.value.model} 可用。确认无误后点击「保存」生效。`
            : `连接成功，${result.value.model} 可用。`,
          error: false,
        })
      }
    } catch (error) {
      const text = error instanceof Error && /[\u3400-\u9fff]/.test(error.message) ? error.message : '操作失败，请重试。'
      setFeedback({ text, error: true })
    } finally {
      pending.current = false
      setBusy(null)
    }
  }

  return (
    <div className="settings-page settings-page--form" data-settings-route={REVIEW_ASSISTANT_SETTINGS_PATH}>
      <header className="settings-page-head"><h1 className="settings-page-title">复盘助手</h1></header>
      <SegmentedControl className="assistant-settings-groups" label="复盘助手设置分类" value={group} options={settingsGroups} onChange={selectGroup} />
      <div hidden={group !== 'rules'}>
        {settings && !settings.configured && <Button variant="bordered" size="sm" onClick={() => selectGroup('connection')}>连接 AI 模型</Button>}
        {api?.readSystemRules && <SystemRulesSettings />}
        {api?.listFeedbackMemories && <FeedbackMemorySettings />}
      </div>
      <div hidden={group !== 'connection'}>
        {!api ? <InlineStatus tone="warning" title="AI 模型配置在 Atlas 桌面客户端可用。" /> : (
          <form className="settings-card assistant-settings" onSubmit={event => { event.preventDefault(); if (changed) void apply('save') }}>
            <h2>模型连接</h2>
            <div className="assistant-settings-field">
              <span>服务预设</span>
              <div className="assistant-model-presets" role="group" aria-label="模型服务预设">
                {AI_PROVIDER_PRESETS.map(preset => {
                  const selected = normalizedBase === preset.baseUrl
                  return (
                    <Button key={preset.id} size="sm" variant="bordered" aria-pressed={selected}
                      className={selected ? 'is-selected' : undefined}
                      disabled={!settings || Boolean(busy)} onClick={() => selectProviderPreset(preset.id)}>
                      {preset.label}
                    </Button>
                  )
                })}
              </div>
            </div>
            <label>
              模型名称
              <input value={model} maxLength={120} spellCheck={false} disabled={!settings || Boolean(busy)}
                onChange={event => {
                  const next = event.target.value
                  setModel(next)
                  setVisionEnabled(inferVisionSupport(next, normalizedBase))
                }} placeholder={DEFAULT_DEEPSEEK_MODEL} />
            </label>
            <div className="assistant-model-presets" role="group" aria-label="常用模型">
              {activePreset.models.map(preset => {
                const selected = model.trim() === preset
                return (
                  <Button key={preset} size="sm" variant="bordered" aria-pressed={selected}
                    className={selected ? 'is-selected' : undefined}
                    disabled={!settings || Boolean(busy)} onClick={() => {
                      setModel(preset)
                      setVisionEnabled(inferVisionSupport(preset, normalizedBase))
                      setFeedback(null)
                    }}>
                    {preset}
                  </Button>
                )
              })}
            </div>
            <label>
              API 密钥
              <input type="password" autoComplete="new-password" spellCheck={false} maxLength={256} value={key}
                placeholder={settings?.configured ? '已保存 · 输入新密钥可替换' : '输入 API 密钥'}
                disabled={!settings || Boolean(busy) || remove}
                onChange={event => setKey(event.target.value)} />
            </label>
            {settings?.configured && (
              <label className="assistant-settings-remove">
                <input type="checkbox" checked={remove} disabled={Boolean(busy)}
                  onChange={event => { setRemove(event.target.checked); if (event.target.checked) setKey('') }} />
                移除已保存的密钥
              </label>
            )}
            <details className="assistant-advanced-details">
              <DisclosureSummary>高级连接与看图选项</DisclosureSummary>
              <div className="assistant-advanced-body">
                <label>
                  API 地址（Base URL）
                  <input value={baseUrl} maxLength={240} spellCheck={false} disabled={!settings || Boolean(busy)}
                    onChange={event => setBaseUrl(event.target.value)} placeholder={DEFAULT_AI_BASE_URL} />
                </label>
                <label className="assistant-settings-remove">
                  <input type="checkbox" checked={visionEnabled} disabled={!settings || Boolean(busy)}
                    onChange={event => setVisionEnabled(event.target.checked)} />
                  当前模型支持多模态看图（允许单笔复盘勾选发送盘面截图）
                </label>
              </div>
            </details>
            <p className="assistant-settings-description">
              {settings?.needsMigration ? '旧密钥会在下次调用时迁移。也可以输入密钥并直接保存到本机。' :
                '密钥以明文保存在当前用户的 Atlas 本机配置中。支持自定义 HTTPS 兼容端点或本机模型。'}
            </p>
            {feedback && <InlineStatus tone={feedback.error ? 'error' : 'success'} title={feedback.text} compact />}
            <div className="assistant-settings-actions">
              <Button variant="bordered" disabled={Boolean(busy) || !canTest} onClick={() => void apply('test')}>
                {busy === 'test' ? '正在测试…' : '测试连接'}
              </Button>
              <Button type="submit" variant="primary" disabled={!changed || !model.trim() || Boolean(busy)}>
                {busy === 'save' ? '正在保存…' : '保存'}
              </Button>
            </div>
          </form>
        )}
      </div>
      <div hidden={group !== 'preferences'}>
        {api && (
          <section className="settings-card assistant-settings assistant-launcher-setting">
            <div>
              <h2>入口位置</h2>
              <p className="settings-section-desc">窄窗口或悬浮按钮会遮挡操作时，入口自动移至窗口栏。</p>
            </div>
            <SegmentedControl label="复盘助手入口位置" value={position} options={LAUNCHER_POSITIONS} onChange={setPosition} />
          </section>
        )}
        {group === 'preferences' && <AssistantShortcutCard />}
        {api && settings && api.savePlaybook && (
          <TraderPlaybookCard initial={settings.playbook ?? ''} save={api.savePlaybook} />
        )}
        {api && settings && <DiagnosisPrompts initial={settings.prompts} previous={settings.previousPrompts} preview={settings.configured ? api.agentStep : undefined} save={api.savePrompts} />}
      </div>
    </div>
  )
}

function AssistantShortcutCard() {
  const navigate = useNavigate()
  const bindings = useShortcutStore(s => s.bindings)
  const assignBinding = useShortcutStore(s => s.assignBinding)
  const setBinding = useShortcutStore(s => s.setBinding)
  const resetBinding = useShortcutStore(s => s.resetBinding)
  const [recording, setRecording] = useState(false)

  const actionId = 'global.toggleReviewAssistant'
  const isDefault = !(actionId in bindings)
  const binding: ShortcutBinding | null = isDefault ? { key: '`' } : (bindings[actionId] ?? null)

  const onRecordKey = useCallback((e: KeyboardEvent) => {
    if (!recording) return
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()
    if (e.key === 'Escape') {
      setRecording(false)
      return
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      setBinding(actionId, null)
      setRecording(false)
      toast('复盘助手快捷键已禁用', { tone: 'success' })
      return
    }
    if (e.repeat) return
    const keyRaw = e.code === 'Backquote' ? '`' : e.key.toLowerCase()
    const key = keyRaw === ' ' ? 'space' : keyRaw === 'esc' ? 'escape' : ('~～·'.includes(keyRaw) && keyRaw ? '`' : keyRaw)
    if (!key || ['control', 'meta', 'os', 'shift', 'alt', 'altgraph'].includes(key)) return
    const mod = e.metaKey || e.ctrlKey
    const alt = e.altKey
    const chord: KeyChord = key === '`' && !mod && !alt
      ? { key: '`' }
      : { mod: mod || undefined, shift: e.shiftKey || undefined, alt: alt || undefined, key }
    const result = assignBinding(actionId, chord)
    if (!result.ok) {
      toast(result.error, { tone: 'warning' })
      return
    }
    setRecording(false)
    if (result.clearedLabels.length > 0) {
      toast(`已更新，并覆盖「${result.clearedLabels.join('、')}」`, { tone: 'success' })
    } else {
      toast('复盘助手快捷键已更新', { tone: 'success' })
    }
  }, [recording, assignBinding, setBinding])

  useEffect(() => {
    if (!recording) return
    window.addEventListener('keydown', onRecordKey, true)
    return () => window.removeEventListener('keydown', onRecordKey, true)
  }, [recording, onRecordKey])

  return (
    <section className="settings-card assistant-settings" aria-label="唤起快捷键">
      <div className="assistant-shortcut-head">
        <h2>唤起快捷键</h2>
        <Button size="sm" variant="ghost" onClick={() => navigate('/settings/shortcuts')}>
          全部快捷键
        </Button>
      </div>
      <div className={`assistant-shortcut-row${recording ? ' is-recording' : ''}`}>
        <span className="assistant-shortcut-label">打开 / 关闭复盘助手</span>
        <div className="assistant-shortcut-controls">
          <button
            type="button"
            className={`assistant-shortcut-capture${recording ? ' is-recording' : ''}`}
            aria-label={recording ? '正在录制复盘助手快捷键，请按下新按键' : '修改复盘助手快捷键'}
            onClick={() => setRecording(prev => !prev)}
          >
            {recording ? <span className="assistant-shortcut-prompt">按下快捷键…</span> : renderShortcutCaps(binding)}
          </button>
          {binding && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setRecording(false)
                setBinding(actionId, null)
                toast('复盘助手快捷键已禁用', { tone: 'success' })
              }}
            >
              禁用
            </Button>
          )}
          {!isDefault && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setRecording(false)
                resetBinding(actionId)
                toast('已恢复默认快捷键（` / ~）', { tone: 'success' })
              }}
            >
              恢复默认
            </Button>
          )}
        </div>
      </div>
      <p className="assistant-settings-description">
        默认按 ` / ~ 展开或收起复盘助手。输入问题时可按 Esc 收起。
      </p>
    </section>
  )
}

function TraderPlaybookCard({ initial, save }: {
  initial: string
  save: NonNullable<NonNullable<NonNullable<ReturnType<typeof getJournalBridge>>['reviewAssistant']>['savePlaybook']>
}) {
  const [base, setBase] = useState(initial)
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>()
  const changed = text.trim() !== base.trim()
  const { search } = useLocation()
  const form = useRef<HTMLFormElement>(null)
  const openPlaybook = new URLSearchParams(search).get('section') === 'playbook'
  useEffect(() => {
    if (openPlaybook) form.current?.scrollIntoView({ block: 'start' })
  }, [openPlaybook])

  const apply = async () => {
    if (busy || !changed) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const result = await save(text)
      if (!result.ok) { setFeedback({ text: result.error, error: true }); return }
      const saved = result.value.playbook ?? ''
      setBase(saved)
      setText(saved)
      setFeedback({ text: '交易系统手册已保存，助手在后续复盘中将自动以此为依据。', error: false })
    } catch {
      setFeedback({ text: '无法保存手册，请重试。', error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form ref={form} className="settings-card assistant-settings" onSubmit={event => { event.preventDefault(); void apply() }}>
      <h2>长期复盘偏好</h2>
      <label>
        核心规则、入场条件与纪律禁区
        <textarea rows={6} value={text} maxLength={PLAYBOOK_LIMIT} disabled={busy}
          placeholder="例如：&#10;1. 主做欧美与黄金，只做伦敦/纽约开盘 2 小时；&#10;2. 必须等 HTF 结构确认 + MTF POI + LTF CHOCH 才入场，无 IDM 不追单；&#10;3. 同品种当日连亏 2 笔立即停做，单笔风控上限 0.5R。"
          onChange={event => { setText(event.target.value); setFeedback(undefined) }} />
      </label>
      <p className="assistant-settings-description">
        助手核对复盘证据和周复盘承诺时，都会结合这份手册与近期错因进行针对性诊断（最多 {PLAYBOOK_LIMIT} 字）。
      </p>
      {feedback && <InlineStatus tone={feedback.error ? 'error' : 'success'} compact title={feedback.text} />}
      <div className="assistant-settings-actions">
        <Button variant="primary" type="submit" disabled={busy || !changed}>
          {busy ? '正在保存…' : '保存手册'}
        </Button>
      </div>
    </form>
  )
}

function renderShortcutCaps(binding: ShortcutBinding | null) {
  if (!binding) return <span className="shortcuts-unassigned">未设置</span>
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
  const chord = Array.isArray(binding) ? binding[0] : binding
  if (!chord) return <span className="shortcuts-unassigned">未设置</span>
  const labels: string[] = []
  if (chord.mod) labels.push(isMac ? '⌘' : 'Ctrl')
  if (chord.alt) labels.push(isMac ? '⌥' : 'Alt')
  if (chord.shift) labels.push(isMac ? '⇧' : 'Shift')
  const keyText = chord.key === '`' ? '` / ~'
    : chord.key === 'escape' ? 'Esc'
    : chord.key === 'space' ? 'Space'
    : chord.key.length === 1 ? chord.key.toUpperCase() : chord.key
  labels.push(keyText)
  return <span className="assistant-shortcut-caps">{labels.map(t => <kbd key={t} className="ui-kbd">{t}</kbd>)}</span>
}

function DiagnosisPrompts({ initial, previous, preview, save }: {
  preview?: NonNullable<NonNullable<ReturnType<typeof getJournalBridge>>['reviewAssistant']>['agentStep']
  previous?: ReviewAssistantPrompts
  initial: ReviewAssistantPrompts
  save: NonNullable<NonNullable<ReturnType<typeof getJournalBridge>>['reviewAssistant']>['savePrompts']
}) {
  const normalizedInitial: ReviewAssistantPrompts = { ...DEFAULT_DIAGNOSIS_PROMPTS, ...(initial ?? {}) }
  const [sampleAnswer, setSampleAnswer] = useState('')
  const runPreview = async () => {
    if (!preview || busy) return
    setBusy(true)
    setSampleAnswer('')
    setFeedback(undefined)
    try {
      const response = await preview({ id: crypto.randomUUID(), thinkingMode: 'fast', maxTokens: 500, messages: [
        { role: 'system', content: '仅基于虚构样例做历史复盘，用三句话回答。用户的复盘表达偏好如下。\n' + prompts[selected] },
        { role: 'user', content: DIAGNOSIS_PREVIEW_CASES[selected] },
      ] })
      if (!response.ok) throw new Error(response.error)
      setSampleAnswer(response.value.content || '本次模型没有返回正文。')
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : '样例预演失败。', error: true })
    } finally { setBusy(false) }
  }
  const [previousVersion, setPreviousVersion] = useState(previous)
  const [base, setBase] = useState(normalizedInitial)
  const [prompts, setPrompts] = useState(normalizedInitial)
  const [selected, setSelected] = useState<DiagnosisPromptId>('weekly-trades')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>()
  const changed = DIAGNOSIS_PROMPT_IDS.some(id => (prompts[id] ?? '') !== (base[id] ?? ''))
  const invalid = DIAGNOSIS_PROMPT_IDS.find(id => !(prompts[id] ?? '').trim())
  const update = (value: string) => {
    setFeedback(undefined)
    setSampleAnswer('')
    setPrompts(previous => ({ ...previous, [selected]: value }))
  }
  const apply = async () => {
    if (busy || invalid || !changed) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const result = await save(prompts)
      if (!result.ok) { setFeedback({ text: result.error, error: true }); return }
      setPreviousVersion(result.value.previousPrompts)
      setBase(result.value.prompts)
      setPrompts(result.value.prompts)
      setFeedback({ text: '提示词已保存，下次生成时生效。', error: false })
    } catch {
      setFeedback({ text: '无法保存提示词，请重试。', error: true })
    } finally { setBusy(false) }
  }
  return <form className="settings-card assistant-settings" onSubmit={event => { event.preventDefault(); void apply() }}>
    <h2>诊断提示词</h2>
    <div className="assistant-settings-field">
      <span>诊断功能</span>
      <Select ariaLabel="诊断功能" value={selected} disabled={busy}
        options={DIAGNOSIS_PROMPT_IDS.map(id => ({
          value: id, label: DIAGNOSIS_PROMPT_LABELS[id] + (prompts[id] !== base[id] ? ' · 未保存' : ''),
        }))}
        onValueChange={value => { setSampleAnswer(''); setSelected(value as DiagnosisPromptId) }} />
    </div>
    <label>前置提示词
      <textarea rows={6} value={prompts[selected]} maxLength={DIAGNOSIS_PROMPT_LIMIT} disabled={busy}
        onChange={event => update(event.target.value)} />
    </label>
    <p className="assistant-settings-description">可指定复盘重点、段落、条目和措辞。界面分别显示模型解读、行动与验收标准。</p>
    {sampleAnswer && <p className="assistant-settings-description" aria-live="polite">{sampleAnswer}</p>}
    {previousVersion && <details className="assistant-answer-evidence">
      <DisclosureSummary>上次保存前的提示词</DisclosureSummary>
      <p>{previousVersion[selected]}</p>
      <Button variant="bordered" disabled={busy || prompts[selected] === previousVersion[selected]}
        onClick={() => update(previousVersion[selected])}>采用上一版</Button>
    </details>}
    {invalid ? <InlineStatus tone="error" title={`请填写「${DIAGNOSIS_PROMPT_LABELS[invalid]}」的提示词。`} compact /> :
      feedback && <InlineStatus tone={feedback.error ? 'error' : 'success'} compact title={feedback.text} />}
    <div className="assistant-settings-actions">
      {preview && <Button variant="bordered" disabled={busy || !prompts[selected].trim()} onClick={() => void runPreview()}>用样例预演</Button>}
      <Button variant="bordered" disabled={busy || prompts[selected] === DEFAULT_DIAGNOSIS_PROMPTS[selected]}
        onClick={() => update(DEFAULT_DIAGNOSIS_PROMPTS[selected])}>恢复此项默认</Button>
      <Button variant="primary" type="submit" disabled={busy || !changed || Boolean(invalid)}>
        {busy ? '正在保存…' : '保存提示词'}
      </Button>
    </div>
  </form>
}
