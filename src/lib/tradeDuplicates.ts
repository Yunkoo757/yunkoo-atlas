import { sha256Hex } from '@/lib/sha256'
import { base64ToBytes } from '@/lib/base64'
import type { Trade } from '@/data/trades'
import { parseAssetId, ASSET_URL_PREFIX } from '@/storage/assets'

export type DuplicateReason = 'note' | 'note+images'

export type ContentSignature = {
  noteFp: string
  noteLen: number
  noteText: string
  imageHashes: string[]
  imageFp: string
}

export type DuplicateMatch = {
  tradeId: string
  tradeRef: string
  reason: DuplicateReason
}

export type DuplicateGroup = {
  keepId: string
  memberIds: string[]
}

type LibraryContentEntry = {
  id: string
  ref: string
  sig: ContentSignature
}

export type BuildLibraryContentIndexOptions = {
  includeImages?: boolean
  shouldContinue?: () => boolean
}

type IndexedLibraryEntry = {
  order: number
  entry: LibraryContentEntry
}

export type DuplicateLookupIndex = {
  strongNote: ReadonlyMap<string, IndexedLibraryEntry>
  noteWithImages: ReadonlyMap<string, IndexedLibraryEntry>
}

const NOTE_STRONG_MIN = 24
const NOTE_WITH_IMAGE_MIN = 8

/** 去掉 HTML / 图片占位后的纯正文，供指纹使用 */
export function stripNoteToPlainText(html: string): string {
  if (!html) return ''
  let text = html
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(/journal-asset:\/\/[^\s"'<>)]+/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
  text = text.replace(/\s+/g, ' ').trim()
  return text
}

/** 同步字符串指纹（测试与正文比对） */
export function hashUtf8(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export function noteContentFingerprint(html: string | null | undefined): {
  fp: string
  len: number
  text: string
} {
  const text = stripNoteToPlainText(html ?? '')
  if (!text) return { fp: '', len: 0, text: '' }
  return { fp: `n:${hashUtf8(text)}`, len: text.length, text }
}

export function imageSetFingerprint(hashes: readonly string[]): string {
  const cleaned = [...hashes].filter(Boolean).sort()
  if (cleaned.length === 0) return ''
  return `i:${cleaned.join('|')}`
}

export function buildContentSignature(
  noteHtml: string | null | undefined,
  imageHashes: readonly string[] = [],
): ContentSignature {
  const note = noteContentFingerprint(noteHtml)
  const hashes = [...imageHashes].filter(Boolean)
  return {
    noteFp: note.fp,
    noteLen: note.len,
    noteText: note.text,
    imageHashes: hashes,
    imageFp: imageSetFingerprint(hashes),
  }
}

export function duplicateReason(
  a: ContentSignature,
  b: ContentSignature,
): DuplicateReason | null {
  if (!a.noteFp || a.noteFp !== b.noteFp || a.noteText !== b.noteText) return null
  if (a.noteLen >= NOTE_WITH_IMAGE_MIN && a.imageFp && a.imageFp === b.imageFp) {
    return 'note+images'
  }
  return a.noteLen >= NOTE_STRONG_MIN ? 'note' : null
}

export function findObviousDuplicate(
  candidate: ContentSignature,
  library: ReadonlyArray<LibraryContentEntry>,
): DuplicateMatch | null {
  for (const item of library) {
    const reason = duplicateReason(candidate, item.sig)
    if (reason) {
      return { tradeId: item.id, tradeRef: item.ref, reason }
    }
  }
  return null
}

function setFirstIndexedEntry(
  index: Map<string, IndexedLibraryEntry>,
  key: string,
  value: IndexedLibraryEntry,
): void {
  if (key && !index.has(key)) index.set(key, value)
}

function imageNoteKey(imageFp: string, noteFp: string): string {
  return `${imageFp}\0${noteFp}`
}

function noteLookupKey(sig: ContentSignature): string {
  return `${sig.noteFp}\0${sig.noteLen}\0${sig.noteText}`
}

/**
 * 为一批导入候选建立一次库内指纹索引，避免每笔候选都重新线性扫描整个库。
 * 每个键只保留库内最早记录，从而与旧版 findObviousDuplicate 的命中顺序一致。
 */
export function createDuplicateLookupIndex(
  library: ReadonlyArray<LibraryContentEntry>,
): DuplicateLookupIndex {
  const strongNote = new Map<string, IndexedLibraryEntry>()
  const noteWithImages = new Map<string, IndexedLibraryEntry>()

  library.forEach((entry, order) => {
    const indexed = { order, entry }
    const { sig } = entry
    if (sig.noteFp && sig.noteLen >= NOTE_STRONG_MIN) {
      setFirstIndexedEntry(strongNote, noteLookupKey(sig), indexed)
    }
    if (sig.imageFp && sig.noteFp && sig.noteLen >= NOTE_WITH_IMAGE_MIN) {
      setFirstIndexedEntry(
        noteWithImages,
        imageNoteKey(sig.imageFp, noteLookupKey(sig)),
        indexed,
      )
    }
  })

  return { strongNote, noteWithImages }
}

export function findObviousDuplicateIndexed(
  candidate: ContentSignature,
  index: DuplicateLookupIndex,
): DuplicateMatch | null {
  let earliest: IndexedLibraryEntry | undefined
  const consider = (match: IndexedLibraryEntry | undefined) => {
    if (match && (!earliest || match.order < earliest.order)) earliest = match
  }

  if (candidate.noteFp && candidate.noteLen >= NOTE_STRONG_MIN) {
    consider(index.strongNote.get(noteLookupKey(candidate)))
  }
  if (candidate.imageFp && candidate.noteFp && candidate.noteLen >= NOTE_WITH_IMAGE_MIN) {
    consider(
      index.noteWithImages.get(imageNoteKey(candidate.imageFp, noteLookupKey(candidate))),
    )
  }

  if (!earliest) return null
  const reason = duplicateReason(candidate, earliest.entry.sig)
  if (!reason) return null
  return {
    tradeId: earliest.entry.id,
    tradeRef: earliest.entry.ref,
    reason,
  }
}

export function extractAssetIdsFromNote(html: string): string[] {
  if (!html.includes(ASSET_URL_PREFIX) && !html.includes('attachment:')) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const match of html.matchAll(/(?:journal-asset:\/\/|attachment:)\/?([^\s"'<)]+)/g)) {
    const id = match[1]?.replace(/\/$/, '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  // 亦兼容 data-asset-id
  for (const match of html.matchAll(/data-asset-id=["']([^"']+)["']/g)) {
    const id = match[1]
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

export async function hashImageFiles(
  files: ReadonlyArray<{ data: ArrayBuffer | Uint8Array }>,
): Promise<string[]> {
  const hashes: string[] = []
  for (const file of files) {
    hashes.push(await sha256Hex(file.data))
  }
  return hashes
}

export async function signatureFromTradeNoteAssets(
  trade: Pick<Trade, 'note'>,
  loadAssetBase64: (assetId: string) => Promise<string | null>,
  shouldContinue?: () => boolean,
): Promise<ContentSignature> {
  const assetIds = extractAssetIdsFromNote(trade.note ?? '')
  const hashes: string[] = []
  for (const id of assetIds) {
    if (shouldContinue && !shouldContinue()) throw new Error('Duplicate scan cancelled')
    const data = await loadAssetBase64(id)
    if (shouldContinue && !shouldContinue()) throw new Error('Duplicate scan cancelled')
    if (!data) continue
    hashes.push(await sha256Hex(base64ToBytes(data)))
  }
  return buildContentSignature(trade.note, hashes)
}

function preferKeepTrade(
  a: Pick<Trade, 'id' | 'recordedAt' | 'openedAt'>,
  b: Pick<Trade, 'id' | 'recordedAt' | 'openedAt'>,
): number {
  const aTime = a.recordedAt || a.openedAt || ''
  const bTime = b.recordedAt || b.openedAt || ''
  if (aTime !== bTime) return aTime < bTime ? 1 : -1
  return a.id < b.id ? 1 : -1
}

/** 库内清理要求正文和交易事实均相同，拆单后复用正文与截图的交易仍独立。 */
export function groupObviousDuplicates(trades: readonly Trade[]): DuplicateGroup[] {
  const buckets = new Map<string, Trade[]>()
  for (const trade of trades) {
    if (trade.deletedAt) continue
    const noteText = stripNoteToPlainText(trade.note)
    if (noteText.length < NOTE_STRONG_MIN) continue
    const openingIds = trade.settlement?.executions
      .filter((fill) => fill.kind === 'open')
      .map((fill) => fill.id)
      .sort()
    const key = JSON.stringify([
      trade.tradeKind, 'liveStageId' in trade ? trade.liveStageId : null,
      trade.backtestProjectId, trade.sourceTradeId, trade.symbol, trade.side, trade.status,
      trade.openedAt, trade.entry, trade.size, trade.closedAt, trade.exit,
      trade.pnl, trade.cashCurrency, trade.rMultiple,
      trade.settlement, openingIds, noteText, trade.note, trade.comments,
      trade.strategyId, trade.tags, trade.mistakeTags, trade.timeframe, trade.session,
      trade.reviewStatus, trade.reviewCategory, trade.caseType, trade.stopLoss, trade.decisionImageId,
    ])
    const members = buckets.get(key)
    if (members) members.push(trade)
    else buckets.set(key, [trade])
  }

  const groups: DuplicateGroup[] = []
  for (const members of buckets.values()) {
    if (members.length < 2) continue
    members.sort(preferKeepTrade)
    groups.push({
      keepId: members[0]!.id,
      memberIds: members.map((trade) => trade.id),
    })
  }
  return groups
}

export function duplicateReasonLabel(reason: DuplicateReason): string {
  if (reason === 'note') return '正文相同'
  return '正文与截图相同'
}

export async function buildLibraryContentIndex(
  trades: ReadonlyArray<Pick<Trade, 'id' | 'ref' | 'note' | 'deletedAt'>>,
  loadAssetBase64: (assetId: string) => Promise<string | null>,
  options: BuildLibraryContentIndexOptions = {},
): Promise<Array<{ id: string; ref: string; sig: ContentSignature }>> {
  const active = trades.filter((trade) => !trade.deletedAt)
  const out: Array<{ id: string; ref: string; sig: ContentSignature }> = []
  for (const trade of active) {
    if (options.shouldContinue && !options.shouldContinue()) {
      throw new Error('Duplicate scan cancelled')
    }
    out.push({
      id: trade.id,
      ref: trade.ref,
      sig: options.includeImages === false
        ? buildContentSignature(trade.note, [])
        : await signatureFromTradeNoteAssets(trade, loadAssetBase64, options.shouldContinue),
    })
  }
  return out
}

/** @deprecated internal helper kept for call sites that already have parseAssetId */
export function isAssetSrc(src: string): boolean {
  return parseAssetId(src) !== null
}
