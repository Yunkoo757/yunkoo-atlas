import type { Trade } from '@/data/trades'
import { textFromQuickNoteHtml, type QuickNote } from '@/data/quickNotes'

export type CommandSearchEntry<T> = { value: T; text: string; body: string }

// Store updates replace records. Weak keys release removed records and let a single
// edited record invalidate its own text without reparsing every unchanged note.
const tradeText = new WeakMap<Trade, { strategyName: string; entry: CommandSearchEntry<Trade> }>()
const noteText = new WeakMap<QuickNote, CommandSearchEntry<QuickNote>>()

export function indexCommandTrade(trade: Trade, strategyName: string): CommandSearchEntry<Trade> {
  const cached = tradeText.get(trade)
  if (cached?.strategyName === strategyName) return cached.entry
  const body = textFromQuickNoteHtml(trade.note)
  const entry = {
    value: trade,
    body,
    text: [trade.ref, trade.symbol, strategyName, trade.tags.join(' '), body]
      .filter(Boolean).join(' ').toLowerCase(),
  }
  tradeText.set(trade, { strategyName, entry })
  return entry
}

export function indexCommandNote(note: QuickNote): CommandSearchEntry<QuickNote> {
  const cached = noteText.get(note)
  if (cached) return cached
  const body = textFromQuickNoteHtml(note.contentHtml)
  const entry = {
    value: note,
    body,
    text: [note.title, body].filter(Boolean).join(' ').toLowerCase(),
  }
  noteText.set(note, entry)
  return entry
}

export interface CommandBodyExcerpt {
  before: string
  match: string
  after: string
}

/** Prefer a complete phrase. If it spans the title and body, show the first literal hit in the body. */
export function commandBodyExcerptMatcher(query: string) {
  if (query.length > 1024) return () => undefined
  const terms = query.trim().split(/\s+/).filter(Boolean)
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const phrase = terms.length > 1 ? new RegExp(terms.join(' '), 'iu') : null
  const words = terms.length ? new RegExp(terms.join('|'), 'iu') : null
  return (body: string): CommandBodyExcerpt | undefined => {
    if (!body) return undefined
    const result = phrase?.exec(body) ?? words?.exec(body)
    if (!result) return undefined
    const [match] = result
    const prefix = body.slice(0, result.index)
    const suffix = body.slice(result.index + match.length)
    const before = Array.from(prefix.slice(-28)).slice(-14).join('')
    const after = Array.from(suffix.slice(0, 80)).slice(0, 40).join('')
    return {
      before: before.length < prefix.length ? `…${before}` : before,
      match,
      after: after.length < suffix.length ? `${after}…` : after,
    }
  }
}

/** Preserve all matches and source order; the dialog only projects its visible batch. */
export function findIndexedCommandMatches<T>(entries: readonly CommandSearchEntry<T>[], query: string): T[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return []
  return entries.filter((entry) => tokens.every((token) => entry.text.includes(token))).map((entry) => entry.value)
}
