import { textFromQuickNoteHtml, type QuickNote } from '@/data/quickNotes'

export function quickNoteMatches(note: QuickNote, keyword: string): boolean {
  return (note.title + ' ' + textFromQuickNoteHtml(note.contentHtml))
    .toLocaleLowerCase('zh-CN').includes(keyword.trim().toLocaleLowerCase('zh-CN'))
}
