import { isComposingKey } from '@/lib/keyboardComposition'
import { ICON_SM } from '@/icons/iconSize'
import { useMemo, useState } from 'react'
import { useStore } from '@/store/useStore'
import { Pencil, X, Plus } from '@/icons/appIcons'
import { listHistoricalTags } from '@/lib/tagLibrary'
import type { TagKind } from '@/lib/tags'
import { toast } from '@/lib/toast'
import { Tooltip } from '@/components/ui/Tooltip'
import { SearchField } from '@/components/ui/SearchField'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { HistoricalTagsDialog, TagRenameDialog } from './TagLibraryDialogs'
import './TagPresetsPanel.css'

export function TagPresetsPanel() {
  const tagPresets = useStore((s) => s.tagPresets)
  const mistakeTagPresets = useStore((s) => s.mistakeTagPresets)
  const addTagPreset = useStore((s) => s.addTagPreset)
  const removeTagPreset = useStore((s) => s.removeTagPreset)
  const addMistakeTagPreset = useStore((s) => s.addMistakeTagPreset)
  const removeMistakeTagPreset = useStore((s) => s.removeMistakeTagPreset)
  const trades = useStore(s => s.trades)
  const librarySession = useStore(s => s.librarySession)
  const historyCounts = useMemo(() => {
    const state = { trades, tagPresets, mistakeTagPresets }
    return { normal: listHistoricalTags(state, 'normal').length, mistake: listHistoricalTags(state, 'mistake').length }
  }, [trades, tagPresets, mistakeTagPresets])
  const [dialog, setDialog] = useState<{
    kind: TagKind; session: number
  } & ({ type: 'rename'; name: string } | { type: 'history' }) | null>(null)
  const [receipt, setReceipt] = useState('')
  const openDialog = (next: NonNullable<typeof dialog>) => {
    setReceipt('')
    setDialog(next)
  }
  const dialogActions = {
    onClose: () => setDialog(null),
    onSaved: (message: string) => {
      setReceipt(message)
      setDialog(null)
    },
  }

  const removePreset = (tag: string, mistake: boolean) => {
    const remove = mistake ? removeMistakeTagPreset : removeTagPreset
    const add = mistake ? addMistakeTagPreset : addTagPreset
    remove(tag)
    toast(`已从候选移除「${tag}」`, {
      tone: 'success', actionLabel: '撤销',
      onAction: () => { if (useStore.getState().librarySession === librarySession) add(tag) },
    })
  }
  const [category, setCategory] = useState<TagKind>('normal')
  return (
    <div className="settings-page settings-page--form tag-presets-panel">
      <div className="settings-page-head tag-presets-head">
        <h1 className="settings-page-title">标签</h1>
        <SegmentedControl
          label="标签分类"
          value={category}
          onChange={setCategory}
          options={[
            { value: 'normal', label: `普通标签 ${tagPresets.length}` },
            { value: 'mistake', label: `错误 / 违规 ${mistakeTagPresets.length}` },
          ]}
        />
      </div>
      {receipt && <p className="tag-library-receipt" role="status">{receipt}</p>}
      <div hidden={category !== 'normal'}>
        <TagSection
          title="普通标签"
          presets={tagPresets}
          onAdd={addTagPreset}
          onRemove={tag => removePreset(tag, false)}
          onRename={name => openDialog({ type: 'rename', kind: 'normal', name, session: librarySession })}
          historyCount={historyCounts.normal}
          onHistory={() => openDialog({ type: 'history', kind: 'normal', session: librarySession })}
        />
      </div>
      <div hidden={category !== 'mistake'}>
        <TagSection
          title="错误 / 违规标签"
          presets={mistakeTagPresets}
          onAdd={addMistakeTagPreset}
          onRemove={tag => removePreset(tag, true)}
          onRename={name => openDialog({ type: 'rename', kind: 'mistake', name, session: librarySession })}
          historyCount={historyCounts.mistake}
          onHistory={() => openDialog({ type: 'history', kind: 'mistake', session: librarySession })}
        />
      </div>
      {dialog?.session === librarySession && (dialog.type === 'rename' ? (
        <TagRenameDialog kind={dialog.kind} name={dialog.name} {...dialogActions} />
      ) : (
        <HistoricalTagsDialog kind={dialog.kind} {...dialogActions} />
      ))}
    </div>
  )
}

function TagSection({
  title,
  presets,
  onAdd,
  onRemove,
  onRename,
  historyCount,
  onHistory,
}: {
  title: string
  presets: string[]
  onAdd: (tag: string) => void
  onRemove: (tag: string) => void
  onRename: (tag: string) => void
  historyCount: number
  onHistory: () => void
}) {
  const [input, setInput] = useState('')
  const [batch, setBatch] = useState('')
  const [query, setQuery] = useState('')
  const matches = presets.filter((tag) => tag.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))

  const handleAdd = () => {
    const trimmed = input.trim()
    if (!trimmed) return
    if (presets.includes(trimmed)) {
      toast('标签已存在')
      return
    }
    onAdd(trimmed)
    setInput('')
    toast(`已添加「${trimmed}」`, { tone: 'success' })
  }

  const handleBatchAdd = () => {
    const lines = batch
      .split(/[\n,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (lines.length === 0) return
    let added = 0
    for (const tag of new Set(lines)) {
      if (!presets.includes(tag)) {
        onAdd(tag)
        added++
      }
    }
    setBatch('')
    if (added > 0) toast(`已批量添加 ${added} 个标签`, { tone: 'success' })
    else toast('所有标签已存在')
  }

  return (
    <section className="settings-card tag-section" aria-label={title}>
      <div className="tag-section-toolbar">
        <div className="tag-add-row">
          <input
            type="text"
            className="tag-preset-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingKey(e.nativeEvent)) handleAdd() }}
            aria-label={`新增${title}`}
            placeholder="输入标签名…"
            maxLength={24}
          />
          <Button
            variant="bordered"
            size="sm"
            onClick={handleAdd}
            disabled={!input.trim()}
            aria-label={`添加${title}`}
          >
            <Plus size={ICON_SM} />
            <span>添加</span>
          </Button>
        </div>

        {presets.length >= 12 || query ? (
          <SearchField
            label={`搜索${title}`}
            placeholder="搜索标签…"
            value={query}
            onChange={setQuery}
            size="sm"
            className="tag-search"
          />
        ) : null}
      </div>

      <div className="tag-list-wrap">
        {presets.length === 0 ? (
          <p className="tag-section-empty">暂无预置标签</p>
        ) : (
          <div className="tag-list">
            {matches.map((t) => (
              <span className="settings-tag-chip" key={t}>
                <span className="settings-tag-chip-label">{t}</span>
                <Tooltip content="重命名" label={`重命名「${t}」`}>
                  <button
                    type="button"
                    className="settings-tag-chip-action"
                    aria-label={`重命名「${t}」`}
                    onClick={() => onRename(t)}
                  >
                    <Pencil size={ICON_SM} />
                  </button>
                </Tooltip>
                <Tooltip content="从候选移除" label={`从候选移除「${t}」`}>
                  <button
                    type="button"
                    className="settings-tag-chip-remove"
                    aria-label={`从候选移除「${t}」`}
                    onClick={() => onRemove(t)}
                  >
                    <X size={ICON_SM} />
                  </button>
                </Tooltip>
              </span>
            ))}
          </div>
        )}
        {presets.length > 0 && matches.length === 0 ? (
          <p className="tag-section-empty">没有匹配的标签</p>
        ) : null}
      </div>

      {historyCount > 0 && (
        <div className="tag-history-action">
          <Button variant="bordered" size="sm" onClick={onHistory}>预览 {historyCount} 个历史标签</Button>
        </div>
      )}
      <details className="settings-card-disclosure tag-batch">
        <DisclosureSummary>批量导入</DisclosureSummary>
        <div className="tag-batch-body">
          <textarea
            className="tag-batch-input"
            value={batch}
            onChange={(e) => setBatch(e.target.value)}
            aria-label={`批量导入${title}`}
            placeholder="每行一个标签，或用逗号分隔"
            rows={4}
          />
          <div className="tag-batch-actions">
            <Button
              variant="bordered"
              size="sm"
              onClick={handleBatchAdd}
              disabled={!batch.trim()}
              aria-label={`导入${title}`}
            >
              导入
            </Button>
          </div>
        </div>
      </details>
    </section>
  )
}
