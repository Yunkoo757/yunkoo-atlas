import MarkdownIt from 'markdown-it'

const markdownOptions = { html: false, linkify: false, breaks: true, maxNesting: 12 }
const markdown = new MarkdownIt(markdownOptions)

export function normalizeAssistantMarkdown(text: string): string {
  let fence: string | undefined
  const normalized = text.replace(/\r\n?/g, '\n')
  const content = /^\s*(`{3,}|~{3,})(?:markdown|md)[ \t]*\n([\s\S]*?)\n\1[ \t]*\s*$/i.exec(normalized)?.[2] ?? normalized
  return content.split('\n').map(line => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = undefined
      return line
    }
    if (marker) {
      fence = marker
      return line
    }
    return line
      .replace(/^(\s*)(?:•|▪|◦)\s*/, '$1- ')
      .replace(/^(\s*)(\d{1,3})[、．）]\s*/, '$1$2. ')
      .replace(/^( {0,3}#{1,6})(?=[\p{Script=Han}])/u, '$1 ')
      .replace(/^ {0,3}\*\*([^*。！？]{2,36})\*\*\s*$/, '### $1')
  }).join('\n')
}

export type AssistantMarkdownToken = ReturnType<MarkdownIt['parse']>[number]

export function parseAssistantMarkdown(text: string): AssistantMarkdownToken[] {
  return markdown.parse(text, {})
}

export function parseAssistantInline(text: string): AssistantMarkdownToken[] {
  return markdown.parseInline(text, {})[0]?.children ?? []
}

export function assistantMarkdownSections(text: string): string[] {
  const normalized = normalizeAssistantMarkdown(text)
  const lines = normalized.split('\n')
  const starts = [0, ...parseAssistantMarkdown(normalized).flatMap(token =>
    token.type === 'heading_open' && token.level === 0 && token.map?.[0] ? [token.map[0]] : [],
  )].slice(0, 8)
  return starts.map((start, i) => lines.slice(start, starts[i + 1]).join('\n').trim()).filter(Boolean)
}
