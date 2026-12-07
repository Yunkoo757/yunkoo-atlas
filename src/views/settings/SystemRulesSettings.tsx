import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/Button'
import { InlineStatus } from '@/components/ui/InlineStatus'
import { getJournalBridge } from '@/storage/runtime'
import { SYSTEM_RULE_LIMIT, type SystemRuleVersion } from '@/features/reviewAssistant/systemRules'

export function SystemRulesSettings() {
  const api = getJournalBridge()?.reviewAssistant
  const [stored, setStored] = useState<SystemRuleVersion | null>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const chooser = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLElement>(null)
  const { search } = useLocation()

  useEffect(() => {
    if (new URLSearchParams(search).get('section') === 'system-rules') card.current?.scrollIntoView({ block: 'start' })
  }, [search])
  useEffect(() => {
    if (!api?.readSystemRules) return
    let active = true
    void api.readSystemRules().then(result => {
      if (!active) return
      if (result.ok) setStored(result.value)
      else setError(result.error)
    }).catch(() => { if (active) setError('无法读取已导入的交易系统。') })
    return () => { active = false }
  }, [api])

  async function importRules(file: File) {
    if (!api?.saveSystemRules || saving) return
    setSaving(true)
    setError('')
    try {
      if (!/\.md$/i.test(file.name) || file.size > SYSTEM_RULE_LIMIT * 4) throw new Error('请选择不超过 18,000 字的 UTF-8 Markdown 手册。')
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      const result = await api.saveSystemRules({ fileName: file.name, markdown })
      if (!result.ok) throw new Error(result.error)
      setStored(result.value)
    } catch (cause) {
      setError(cause instanceof TypeError ? '文件不是有效的 UTF-8 文本。' : cause instanceof Error ? cause.message : '无法导入手册。')
    } finally {
      setSaving(false)
    }
  }

  return <section className="settings-card assistant-settings" ref={card} aria-labelledby="system-rules-title">
    <h2 id="system-rules-title">交易系统原文</h2>
    <p className="assistant-settings-description">
      {stored ? `${stored.fileName} · ${stored.label} · 导航 1～5` : '导入包含五个导航的 Markdown，供「按我的交易系统核对这笔」引用。'}
    </p>
    <p className="assistant-settings-description">历史复盘按入场日期（UTC）选版。请在手册开头注明生效日期，例如「生效日期：2026-10-01」。</p>
    <input type="file" accept=".md,text/markdown" hidden ref={chooser} aria-label="选择交易系统 Markdown"
      onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void importRules(file)
      }} />
    {error && <InlineStatus compact tone="error" title={error} />}
    <div className="assistant-settings-actions">
      <Button size="sm" variant="bordered" busy={saving} disabled={saving || !api?.saveSystemRules}
        onClick={() => chooser.current?.click()}>{stored ? '导入新版本' : '导入 Markdown'}</Button>
    </div>
  </section>
}
