import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { DialogSaveButton } from '@/components/ui/DialogSaveButton'
import { DisclosureSummary } from '@/components/ui/DisclosureSummary'
import { ModalShell } from '@/components/ui/ModalShell'
import { SelectionBox } from '@/components/ui/SelectionBox'
import { commitTagLibraryChange, TagLibraryPreviewChangedError } from '@/lib/commitTagLibraryChange'
import { isComposingKey } from '@/lib/keyboardComposition'
import { listHistoricalTags, previewTagRename, rememberedTagFilterLabel, type TagRenamePreview } from '@/lib/tagLibrary'
import { tagFields, type TagKind } from '@/lib/tags'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { useStore } from '@/store/useStore'

const recordLocations = { live: '交易日志 · 实盘', paper: '交易日志 · 模拟', case: '案例库', backtest: '回测' }

interface DialogActions {
  onClose: () => void
  onSaved: (message: string) => void
}

function useTagCommit(onSaved: DialogActions['onSaved']) {
  const [librarySession] = useState(() => useStore.getState().librarySession)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const save = async (change: Parameters<typeof commitTagLibraryChange>[0], message: string, onStale: () => void) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await commitTagLibraryChange(change, librarySession)
      onSaved(message)
    } catch (error) {
      if (error instanceof TagLibraryPreviewChangedError) onStale()
      setError(userFacingErrorMessage(error, '保存失败，请重试。'))
    } finally {
      setBusy(false)
      pending.current = false
    }
  }
  return { busy, error, setError, save }
}

export function TagRenameDialog({ kind, name, onClose, onSaved }: DialogActions & { kind: TagKind; name: string }) {
  const [value, setValue] = useState(name)
  const [preview, setPreview] = useState<TagRenamePreview | null>(null)
  const { busy, error, setError, save } = useTagCommit(onSaved)
  const errorId = useId()
  const input = useRef<HTMLInputElement>(null)
  const summary = useRef<HTMLParagraphElement>(null)
  const wasPreview = useRef(false)
  useLayoutEffect(() => {
    if (preview) summary.current?.focus()
    else if (wasPreview.current) input.current?.focus()
    wasPreview.current = Boolean(preview)
  }, [preview])

  const showPreview = () => {
    try {
      setPreview(previewTagRename(useStore.getState(), kind, name, value))
      setError('')
    } catch (error) {
      setError(userFacingErrorMessage(error, '无法生成改名预览。'))
      input.current?.focus()
    }
  }
  const confirm = () => {
    if (!preview) return
    void save({ type: 'rename', preview }, preview.merge ? `已合并到「${preview.to}」` : `已改名为「${preview.to}」`, () => setPreview(null))
  }

  return (
    <ModalShell
      title="重命名标签"
      description={tagFields[kind].label}
      onClose={onClose}
      busy={busy}
      initialFocusSelector="#tag-rename-input"
      bodyClassName="tag-library-dialog"
      footer={<>
        <Button variant="bordered" size="lg" disabled={busy} onClick={preview ? () => { setError(''); setPreview(null) } : onClose}>
          {preview ? '返回编辑' : '取消'}
        </Button>
        {preview ? (
          <DialogSaveButton onClick={confirm} busy={busy}>
            {busy ? '保存中…' : preview.merge ? '确认合并' : '确认改名'}
          </DialogSaveButton>
        ) : (
          <Button variant="primary" size="lg" onClick={showPreview}>查看影响</Button>
        )}
      </>}
    >
      {preview ? (
        <>
          <p className="tag-library-rename" ref={summary} tabIndex={-1}>
            <span>{preview.from}</span>
            <span className="tag-library-meta" aria-hidden="true">→</span>
            <strong>{preview.to}</strong>
          </p>
          {preview.merge && <p className="tag-library-meta">目标标签已存在。合并后，同一条记录或规则里只保留一个该标签。</p>}
          <RenameImpact preview={preview} />
        </>
      ) : (
        <label className="tag-library-field">
          <span>新标签名</span>
          <input
            id="tag-rename-input"
            ref={input}
            value={value}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            onChange={event => { setValue(event.target.value); setError('') }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || isComposingKey(event.nativeEvent)) return
              event.preventDefault()
              showPreview()
            }}
          />
        </label>
      )}
      {error && <p className="tag-library-error" id={errorId} role="alert">{error}</p>}
    </ModalShell>
  )
}

function RenameImpact({ preview }: { preview: TagRenamePreview }) {
  const { records, filters, pools, remembered } = preview
  const filterCount = filters.length + pools.length + remembered.length
  if (!records.length && !filterCount) return <p className="tag-library-meta">此标签尚未绑定记录或筛选。</p>
  return (
    <div className="tag-library-impact">
      {records.length > 0 && (
        <details name="tag-rename-impact">
          <DisclosureSummary>查看 {records.length} 条关联记录</DisclosureSummary>
          <ul className="tag-library-rows">
            {records.map(record => <li key={record.id}>
              <span>{record.ref} · {record.symbol}</span>
              <small>{record.trashed ? `回收站 · ${recordLocations[record.tradeKind]}` : recordLocations[record.tradeKind]}</small>
            </li>)}
          </ul>
        </details>
      )}
      {filterCount > 0 && (
        <details name="tag-rename-impact">
          <DisclosureSummary>查看 {filterCount} 项关联筛选</DisclosureSummary>
          <ul className="tag-library-rows">
            {filters.map(filter => <li key={`view-${filter.id}`}><span>{filter.name}</span><small>保存的视图</small></li>)}
            {pools.map(pool => <li key={`pool-${pool.id}`}><span>{pool.name}</span><small>随机复盘规则</small></li>)}
            {remembered.map(key => <li key={key}><span>{rememberedTagFilterLabel(key)}</span><small>工作区记忆</small></li>)}
          </ul>
        </details>
      )}
    </div>
  )
}

export function HistoricalTagsDialog({ kind, onClose, onSaved }: DialogActions & { kind: TagKind }) {
  const [candidates, setCandidates] = useState(() => listHistoricalTags(useStore.getState(), kind))
  const [selected, setSelected] = useState(() => new Set(candidates.map(tag => tag.name)))
  const [stale, setStale] = useState(false)
  const { busy, error, setError, save } = useTagCommit(onSaved)
  const selectedTags = candidates.filter(tag => selected.has(tag.name))
  const allSelected = selectedTags.length === candidates.length
  const refresh = () => {
    const next = listHistoricalTags(useStore.getState(), kind)
    setCandidates(next)
    setSelected(new Set(next.filter(tag => selected.has(tag.name)).map(tag => tag.name)))
    setError('')
    setStale(false)
  }
  return (
    <ModalShell
      title="纳入历史标签"
      description={tagFields[kind].label}
      onClose={onClose}
      busy={busy}
      bodyClassName="tag-library-dialog"
      initialFocusSelector="#tag-history-cancel"
      footer={<>
        <Button variant="bordered" size="lg" id="tag-history-cancel" disabled={busy} onClick={onClose}>取消</Button>
        {stale ? (
          <Button variant="primary" size="lg" onClick={refresh}>刷新预览</Button>
        ) : (
          <DialogSaveButton
            busy={busy}
            disabled={!selectedTags.length}
            onClick={() => void save(
              { type: 'adopt', kind, selected: selectedTags },
              `已纳入 ${selectedTags.length} 个历史标签`,
              () => setStale(true),
            )}
          >
            {busy ? '保存中…' : `纳入 ${selectedTags.length} 个标签`}
          </DialogSaveButton>
        )}
      </>}
    >
      {candidates.length > 0 ? (
        <>
          <div className="tag-library-list-head">
            <p className="tag-library-meta">这些标签已被使用，可加入新记录的候选列表。</p>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() =>
              setSelected(new Set(allSelected ? [] : candidates.map(tag => tag.name)))
            }>{allSelected ? '取消全选' : '全选'}</Button>
          </div>
          <ul className="tag-library-rows tag-library-history">
            {candidates.map(({ name, recordCount }) => (
              <li key={name}>
                <SelectionBox alwaysVisible label={`选中「${name}」`} checked={selected.has(name)} onToggle={() => {
                  setSelected(previous => {
                    const next = new Set(previous)
                    if (next.has(name)) next.delete(name)
                    else next.add(name)
                    return next
                  })
                }} />
                <span>{name}</span>
                <small>{recordCount} 条记录</small>
              </li>
            ))}
          </ul>
        </>
      ) : <p className="tag-library-meta">该分类的历史标签均已入库。</p>}
      {error && <p className="tag-library-error" role="alert">{error}</p>}
    </ModalShell>
  )
}
