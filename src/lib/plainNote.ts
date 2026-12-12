export function textToNoteHtml(value: string): string {
  const escaped = value.trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
  return escaped ? `<p>${escaped.replace(/\n/g, '<br>')}</p>` : ''
}
