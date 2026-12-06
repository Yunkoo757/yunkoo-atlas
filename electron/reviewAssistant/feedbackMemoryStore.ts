import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { writeFileAtomicallySync } from '../library/atomicFile'
import type { LibraryTarget } from '../library/libraryIdentity'
import { FEEDBACK_MEMORY_LIMIT, normalizeFeedbackSymbol, type FeedbackDraft, type FeedbackMemory,
  type FeedbackMemoryList, type FeedbackScope } from '../../src/features/reviewAssistant/feedbackMemory'
import { record } from './questionWire'

const MEMORY_COUNT_LIMIT = 200

function readText(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > FEEDBACK_MEMORY_LIMIT || text.includes('\0')) throw new Error(`请输入不超过 ${FEEDBACK_MEMORY_LIMIT} 字的复盘偏好。`)
  return text
}

function readScope(value: unknown): FeedbackScope {
  const { kind, symbol } = record(value)
  if (kind === 'library') return { kind }
  if (kind === 'symbol' && typeof symbol === 'string' && symbol.trim().length <= 60 && !/[\r\n\0]/.test(symbol) && symbol.trim()) {
    return { kind, symbol: normalizeFeedbackSymbol(symbol) }
  }
  throw new Error('无法确认反馈记忆的适用范围。')
}

function readDraft(value: unknown): FeedbackDraft {
  const { text, scope, sourceRef, example } = record(value)
  let anchor: FeedbackDraft['example']
  if (example !== undefined) {
    const { recordId, assetIds, versionId, ruleId, note } = record(example)
    if (typeof sourceRef !== 'string' || !/^[A-Z0-9-]{1,60}$/i.test(sourceRef) ||
      typeof recordId !== 'string' || !recordId || recordId.length > 160 ||
      !Array.isArray(assetIds) || !assetIds.length || assetIds.length > 4 || !assetIds.every(id => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,200}$/.test(id)) ||
      typeof versionId !== 'string' || !/^[0-9a-f]{64}$/.test(versionId) || typeof ruleId !== 'string' || !/^R\d+$/.test(ruleId) ||
      typeof note !== 'string' || note.length > 1200) throw new Error('案例的来源或规则引用无效。')
    anchor = { recordId, assetIds, versionId, ruleId, note }
  }
  return { ...(anchor ? { example: anchor } : {}), text: readText(text), scope: readScope(scope),
    ...(typeof sourceRef === 'string' && /^[A-Z0-9][A-Z0-9-]{0,59}$/i.test(sourceRef) ? { sourceRef } : {}) }
}

export function createFeedbackMemoryStore(directory: string) {
  const fileFor = (target: LibraryTarget) => path.join(directory,
    createHash('sha256').update(JSON.stringify([target.libraryId, target.libraryPath])).digest('hex') + '.json')

  function list(target: LibraryTarget, libraryToken: string): FeedbackMemoryList {
    try {
      const values = JSON.parse(readFileSync(fileFor(target), 'utf8'))
      if (!Array.isArray(values) || values.length > MEMORY_COUNT_LIMIT) throw new Error()
      const items = values.map(raw => {
        const { id, revision, active } = record(raw)
        if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id) || typeof revision !== 'number' ||
          !Number.isSafeInteger(revision) || revision < 1 || typeof active !== 'boolean') throw new Error()
        return { ...readDraft(raw), id, revision, active }
      })
      if (new Set(items.map(item => item.id)).size !== items.length) throw new Error()
      return { libraryToken, items }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { libraryToken, items: [] }
      throw new Error('无法读取当前资料库的反馈记忆。')
    }
  }

  function change(target: LibraryTarget, libraryToken: string, suppliedToken: unknown, input: unknown) {
    if (suppliedToken !== libraryToken) throw new Error('资料库已切换，请重新打开反馈记忆。')
    const current = list(target, libraryToken)
    const change = record(input)
    let item: FeedbackMemory
    if (change.kind === 'create') {
      const draft = readDraft(change.draft)
      const matching = current.items.find(row => row.active && row.example?.recordId === draft.example?.recordId && row.example?.versionId === draft.example?.versionId && row.example?.ruleId === draft.example?.ruleId && row.text === draft.text && JSON.stringify(row.scope) === JSON.stringify(draft.scope))
      if (matching) return { ...current, item: matching }
      if (current.items.length === MEMORY_COUNT_LIMIT) throw new Error('当前资料库的反馈记忆已达到保存上限。')
      item = { ...draft, id: randomUUID(), revision: 1, active: true }
    } else {
      const previous = current.items.find(row => row.id === change.id)
      if (!previous || previous.revision !== change.revision) throw new Error('这条记忆已变化，请刷新后再操作。')
      if (change.kind === 'edit') item = { ...previous, text: readText(change.text), revision: previous.revision + 1 }
      else if (change.kind === 'status' && typeof change.active === 'boolean') item = { ...previous, active: change.active, revision: previous.revision + 1 }
      else throw new Error('无效的反馈记忆操作。')
    }
    const items = [item, ...current.items.filter(row => row.id !== item.id)]
    writeFileAtomicallySync(fileFor(target), JSON.stringify(items), { encoding: 'utf8', mode: 0o600 })
    return { libraryToken, items, item }
  }

  return { list, change }
}
