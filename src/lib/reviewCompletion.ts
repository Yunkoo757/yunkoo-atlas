import { stripNoteToPlainText } from './tradeDuplicates'

export type ReviewCompletionReason = 'empty'

export type ReviewCompletionResult =
  | { ready: true; reason: null }
  | { ready: false; reason: ReviewCompletionReason }

function countImages(html: string): number {
  return html.match(/<img\b/gi)?.length ?? 0
}

function stripReviewStarterLabels(text: string): string {
  return text
    .replace(/(?:HTF 背景|MTF 触发|LTF 执行|复盘结论)\s*[：:]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function reviewNoteContent(noteHtml: string) {
  const html = noteHtml.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  const text = stripReviewStarterLabels(stripNoteToPlainText(html)
    .replace(/(?:&#0*160;|&#x0*a0;|&(?:ZeroWidthSpace|zwnj|zwj);|[\u200b-\u200d\ufeff])/gi, ' '))
  return { hasText: Boolean(text), imageCount: countImages(html) }
}

export function evaluateReviewCompletion(noteHtml: string): ReviewCompletionResult {
  const { hasText, imageCount } = reviewNoteContent(noteHtml)
  if (!hasText && imageCount === 0) {
    return { ready: false, reason: 'empty' }
  }

  return { ready: true, reason: null }
}
