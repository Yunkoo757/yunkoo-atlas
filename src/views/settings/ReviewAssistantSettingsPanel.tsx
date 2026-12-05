import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { Select } from '@/components/ui/Select'
import { REVIEW_ASSISTANT_SETTINGS_PATH, DEFAULT_DEEPSEEK_MODEL, type ReviewAssistantSettings } from '@/features/reviewAssistant/contracts'
import {
  DEFAULT_DIAGNOSIS_PROMPTS,
  DIAGNOSIS_PROMPT_IDS, DIAGNOSIS_PROMPT_LABELS, DIAGNOSIS_PROMPT_LIMIT,
  type DiagnosisPromptId, type ReviewAssistantPrompts,
} from '@/features/reviewAssistant/diagnosisPrompts'
import { getJournalBridge } from '@/storage/runtime'
import './ReviewAssistantSettingsPanel.css'

export function ReviewAssistantSettingsPanel() {
  const api = getJournalBridge()?.reviewAssistant
  const [loaded, setLoaded] = useState(false)
  const [settings, setSettings] = useState<ReviewAssistantSettings | null>(null)
  const [model, setModel] = useState(DEFAULT_DEEPSEEK_MODEL)
  const [key, setKey] = useState('')
  const [remove, setRemove] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | null>(null)
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null)
  const pending = useRef(false)

  const accept = (value: ReviewAssistantSettings) => {
    setSettings(value)
    setModel(value.model)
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
    }).finally(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true }
  }, [api])

  const changed = Boolean(settings && (settings.model !== model.trim() || key.trim() || remove))
  const apply = async (mode: 'save' | 'test') => {
    if (!api || pending.current) return
    pending.current = true
    setBusy(mode)
    setFeedback(null)
    try {
      if (mode === 'save') {
        const result = await api.configure({
          model: model.trim(),
          credential: remove ? { kind: 'remove' } : key.trim() ? { kind: 'replace', apiKey: key.trim() } : { kind: 'keep' },
        })
        if (!result.ok) throw new Error(result.error)
        accept(result.value)
        setFeedback({ text: '设置已保存。', error: false })
      } else {
        const result = await api.test()
        if (!result.ok) throw new Error(result.error)
        setFeedback({ text: `连接成功，${result.value.model} 可用。`, error: false })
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
      {!api ? <InlineStatus tone="warning" title="DeepSeek 配置在 Atlas 桌面客户端可用。" /> : (
        <form className="settings-card assistant-settings" onSubmit={event => { event.preventDefault(); if (changed) void apply('save') }}>
          <h2>DeepSeek API</h2>
          <label>
            模型名称
            <input value={model} maxLength={80} spellCheck={false} disabled={!settings || Boolean(busy)}
              onChange={event => setModel(event.target.value)} placeholder={DEFAULT_DEEPSEEK_MODEL} />
          </label>
          <label>
            API 密钥
            <input type="password" autoComplete="new-password" spellCheck={false} maxLength={256} value={key}
              placeholder={settings?.configured ? '已保存 · 输入新密钥可替换' : '输入 DeepSeek API 密钥'}
              disabled={!settings?.encryptionAvailable || Boolean(busy) || remove}
              onChange={event => setKey(event.target.value)} />
          </label>
          {settings?.configured && (
            <label className="assistant-settings-remove">
              <input type="checkbox" checked={remove} disabled={Boolean(busy)}
                onChange={event => { setRemove(event.target.checked); if (event.target.checked) setKey('') }} />
              移除已保存的密钥
            </label>
          )}
          <p className="assistant-settings-description">
            {loaded && settings && !settings.encryptionAvailable ? '当前系统安全存储不可用。' :
              '密钥由系统加密保存在当前设备。只有主动使用 DeepSeek 时才发送当前诊断的摘要。'}
          </p>
          {feedback && <InlineStatus tone={feedback.error ? 'error' : 'success'} title={feedback.text} compact />}
          <div className="assistant-settings-actions">
            <Button variant="bordered" disabled={Boolean(busy) || !settings?.configured || changed} onClick={() => void apply('test')}>
              {busy === 'test' ? '正在测试…' : '测试连接'}
            </Button>
            <Button type="submit" variant="primary" disabled={!changed || !model.trim() || Boolean(busy)}>
              {busy === 'save' ? '正在保存…' : '保存'}
            </Button>
          </div>
        </form>
      )}
      {api && settings && <DiagnosisPrompts initial={settings.prompts} save={api.savePrompts} />}
    </div>
  )
}

function DiagnosisPrompts({ initial, save }: {
  initial: ReviewAssistantPrompts
  save: NonNullable<NonNullable<ReturnType<typeof getJournalBridge>>['reviewAssistant']>['savePrompts']
}) {
  const [base, setBase] = useState(initial)
  const [prompts, setPrompts] = useState(initial)
  const [selected, setSelected] = useState<DiagnosisPromptId>('weekly-trades')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>()
  const changed = DIAGNOSIS_PROMPT_IDS.some(id => prompts[id] !== base[id])
  const invalid = DIAGNOSIS_PROMPT_IDS.find(id => !prompts[id].trim())
  const update = (value: string) => {
    setFeedback(undefined)
    setPrompts(previous => ({ ...previous, [selected]: value }))
  }
  const apply = async () => {
    if (busy || invalid || !changed) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const result = await save(prompts)
      if (!result.ok) { setFeedback({ text: result.error, error: true }); return }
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
        onValueChange={value => setSelected(value as DiagnosisPromptId)} />
    </div>
    <label>前置提示词
      <textarea rows={6} value={prompts[selected]} maxLength={DIAGNOSIS_PROMPT_LIMIT} disabled={busy}
        onChange={event => update(event.target.value)} />
    </label>
    <p className="assistant-settings-description">可指定复盘重点、段落、条目和措辞。界面分别显示模型解读、行动与验收标准。</p>
    {invalid ? <InlineStatus tone="error" title={`请填写「${DIAGNOSIS_PROMPT_LABELS[invalid]}」的提示词。`} compact /> :
      feedback && <InlineStatus tone={feedback.error ? 'error' : 'success'} compact title={feedback.text} />}
    <div className="assistant-settings-actions">
      <Button variant="bordered" disabled={busy || prompts[selected] === DEFAULT_DIAGNOSIS_PROMPTS[selected]}
        onClick={() => update(DEFAULT_DIAGNOSIS_PROMPTS[selected])}>恢复此项默认</Button>
      <Button variant="primary" type="submit" disabled={busy || !changed || Boolean(invalid)}>
        {busy ? '正在保存…' : '保存提示词'}
      </Button>
    </div>
  </form>
}
