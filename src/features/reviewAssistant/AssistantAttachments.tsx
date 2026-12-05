import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, Paperclip } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { PopoverSurface } from '@/components/ui/PopoverSurface'
import { ICON_SM } from '@/icons/iconSize'
import { isComposingKey } from '@/lib/keyboardComposition'
import { DIAGNOSIS_EXCERPT_LIMIT } from './contracts'

export function AssistantAttachments({
  includeExcerpt, includeImages, imageCount, canAttachImages, busy, excerpt,
  onToggleExcerpt, onToggleImages, onChangeExcerpt, onOpenSettings,
}: {
  includeExcerpt: boolean
  includeImages: boolean
  imageCount: number
  canAttachImages: boolean
  busy: boolean
  excerpt: string
  onToggleExcerpt(include: boolean): void
  onToggleImages(include: boolean): void
  onChangeExcerpt(value: string): void
  onOpenSettings(): void
}) {
  const panelId = useId()
  const titleId = useId()
  const excerptId = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const firstOption = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [open, setOpen] = useState(false)
  const [editingExcerpt, setEditingExcerpt] = useState(false)
  const attachedCount = Number(includeExcerpt) + Number(includeImages)

  const close = () => {
    setOpen(false)
    setEditingExcerpt(false)
  }

  useLayoutEffect(() => {
    if (open) (firstOption.current?.disabled ? panel.current : firstOption.current)?.focus({ preventScroll: true })
  }, [open])

  useLayoutEffect(() => {
    if (editingExcerpt) editor.current?.focus()
  }, [editingExcerpt])

  useEffect(() => {
    if (!open) return
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close()
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [open])

  return <div ref={root} className="assistant-attachments"
    onBlur={event => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close()
    }}
    onKeyDown={event => {
      if (!open || event.key !== 'Escape' || isComposingKey(event.nativeEvent)) return
      event.preventDefault()
      event.stopPropagation()
      close()
      trigger.current?.focus()
    }}>
    <Button ref={trigger} size="sm" className="assistant-attachments-trigger"
      aria-label={attachedCount ? `附件，已启用 ${attachedCount} 项` : '附件'}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined}
      data-has-attachments={attachedCount > 0} onClick={() => open ? close() : setOpen(true)}>
      <Paperclip size={ICON_SM} aria-hidden /> <span>附件</span>
    </Button>
    {open && <PopoverSurface ref={panel} kind="menu" className="assistant-attachments-popover"
      id={panelId} role="dialog" labelledBy={titleId} tabIndex={-1}>
      <h3 id={titleId}>提问附件</h3>
      <div className="assistant-attachment-row">
        <Button ref={firstOption} size="sm" className="assistant-attachment-option" role="checkbox"
          aria-checked={includeExcerpt} aria-label="附带复盘正文" disabled={busy}
          onClick={() => {
            if (includeExcerpt) setEditingExcerpt(false)
            onToggleExcerpt(!includeExcerpt)
          }}>
          <span className="assistant-attachment-check" aria-hidden>{includeExcerpt && <Check size={ICON_SM} />}</span>
          <span>复盘正文</span>
        </Button>
        {includeExcerpt && <Button size="sm" className="assistant-attachment-detail" aria-expanded={editingExcerpt}
          aria-controls={editingExcerpt ? excerptId : undefined} onClick={() => setEditingExcerpt(editing => !editing)}>
          {editingExcerpt ? '收起摘录' : '查看摘录'}
        </Button>}
      </div>
      {imageCount > 0 && <div className="assistant-attachment-row">
        <Button size="sm" className="assistant-attachment-option" role="checkbox"
          aria-checked={includeImages} aria-label={`附带截图 ${imageCount} 张`}
          disabled={busy || !canAttachImages} onClick={() => onToggleImages(!includeImages)}>
          <span className="assistant-attachment-check" aria-hidden>{includeImages && <Check size={ICON_SM} />}</span>
          <span>截图 <span className="assistant-attachment-count">{imageCount} 张</span></span>
        </Button>
        {!canAttachImages && <Button size="sm" className="assistant-attachment-detail" onClick={onOpenSettings}>
          配置看图模型
        </Button>}
      </div>}
      {includeExcerpt && editingExcerpt && <div id={excerptId} className="assistant-attachment-excerpt">
        <textarea ref={editor} aria-label="正文摘录" value={excerpt} rows={3}
          maxLength={DIAGNOSIS_EXCERPT_LIMIT} readOnly={busy} placeholder="填写要附带的复盘摘录"
          onChange={event => onChangeExcerpt(event.target.value)} />
        <p>{excerpt.length} / {DIAGNOSIS_EXCERPT_LIMIT} 字</p>
      </div>}
    </PopoverSurface>}
  </div>
}
