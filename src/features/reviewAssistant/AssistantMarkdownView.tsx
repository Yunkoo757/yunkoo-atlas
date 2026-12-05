import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { ICON_SM } from '@/icons/iconSize'
import { normalizeAssistantMarkdown, parseAssistantInline, parseAssistantMarkdown, type AssistantMarkdownToken } from './assistantMarkdown'

export type AssistantInlineText = (text: string, code?: boolean) => ReactNode

interface MarkdownNode {
  token: AssistantMarkdownToken
  children: MarkdownNode[]
}

function nestTokens(tokens: AssistantMarkdownToken[]): MarkdownNode[] {
  const root: MarkdownNode[] = []
  const stack = [root]
  for (const token of tokens) {
    if (token.nesting === -1) {
      stack.pop()
      continue
    }
    const children = token.children ? nestTokens(token.children) : []
    stack.at(-1)!.push({ token, children })
    if (token.nesting === 1) stack.push(children)
  }
  return root
}

const readPlain: AssistantInlineText = (text, code) => code
  ? <code className="assistant-inline-code">{text}</code>
  : text.replace(/\[\[REF\d+\]\]/gi, '引用待核对')

export function AssistantMarkdown({ text, readText = readPlain, streaming = false, subsection = false }: {
  text: string
  readText?: AssistantInlineText
  streaming?: boolean
  subsection?: boolean
}) {
  const nodes = useMemo(() => nestTokens(parseAssistantMarkdown(normalizeAssistantMarkdown(text))), [text])
  return <div className="assistant-markdown">{renderNodes(nodes, readText, streaming, subsection)}</div>
}

export function renderAssistantInline(text: string, readText: AssistantInlineText): ReactNode {
  return renderNodes(nestTokens(parseAssistantInline(text)), readText)
}

function renderNodes(nodes: MarkdownNode[], readText: AssistantInlineText, streaming = false, subsection = false): ReactNode {
  return nodes.map(({ token, children }, index) => {
    const content = () => renderNodes(children, readText, streaming, subsection)
    let result: ReactNode
    switch (token.type) {
      case 'heading_open': {
        const Heading = subsection || Number(token.tag.slice(1)) > 2 ? 'h5' : 'h4'
        result = <Heading>{content()}</Heading>
        break
      }
      case 'paragraph_open':
        if (streaming && children[0]?.token.content.trimStart().startsWith('|')) return null
        result = token.hidden ? content() : <p>{content()}</p>
        break
      case 'bullet_list_open': result = <ul className="assistant-answer-list">{content()}</ul>; break
      case 'ordered_list_open': result = <ol className="assistant-answer-list" start={Number(token.attrGet('start') || 1)}>{content()}</ol>; break
      case 'list_item_open': result = <li>{content()}</li>; break
      case 'blockquote_open': result = <blockquote>{content()}</blockquote>; break
      case 'inline':
      case 'link_open': result = content(); break
      case 'strong_open': result = <strong>{content()}</strong>; break
      case 'em_open': result = <em>{content()}</em>; break
      case 's_open': result = <s>{content()}</s>; break
      case 'hardbreak':
      case 'softbreak': result = <br />; break
      case 'hr': result = <hr />; break
      case 'text': result = readText(token.content); break
      case 'image': result = content(); break
      case 'code_inline': result = readText(token.content, true); break
      case 'fence':
      case 'code_block': result = <pre tabIndex={0}><code>{token.content.trimEnd()}</code></pre>; break
      case 'table_open': {
        const head = children.find(child => child.token.type === 'thead_open')?.children[0]?.children ?? []
        const body = children.find(child => child.token.type === 'tbody_open')?.children ?? []
        const alignments = head.map(cell => cell.token.attrGet('style')?.split(':').at(-1))
        const row = (cells: MarkdownNode[]) => head.map((_, column) => renderNodes(cells[column]?.children ?? [], readText))
        const compactCells = body.map(entry => head.map((_, column) =>
          compactTableCell.test(entry.children[column]?.children[0]?.token.content.trim() ?? '')))
        result = body.length
          ? <AssistantTable headers={row(head)} rows={body.map(entry => row(entry.children))} alignments={alignments}
              compactCells={compactCells} label="逐条明细" streaming={streaming} />
          : !streaming && <p className="assistant-table-empty">表格明细未完整返回。</p>
        break
      }
      default: return null
    }
    return <Fragment key={index}>{result}</Fragment>
  })
}

const visibleTableRows = 6
const compactTableCell = /^(?:[A-Z\d]{2,}(?:[./:_-][A-Z\d]+)*|[+\-−]?[¥$€£]?\d[\d,.]*(?:\s*(?:%|点|pips?|R))?(?:\s*[❌✓⚠️])?)$/

export function AssistantTable({ headers, rows, alignments, compactCells, label, streaming = false }: {
  headers: ReactNode[]
  rows: ReactNode[][]
  alignments?: (string | undefined)[]
  compactCells?: boolean[][]
  label: string
  streaming?: boolean
}) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const tableScroll = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const long = rows.length > visibleTableRows

  useLayoutEffect(() => {
    const area = tableScroll.current
    if (!area) return
    const measure = () => setOverflow(area.scrollWidth > area.clientWidth + 1)
    const resize = new ResizeObserver(measure)
    resize.observe(area)
    if (area.firstElementChild) resize.observe(area.firstElementChild)
    measure()
    return () => resize.disconnect()
  }, [])

  return <div className="assistant-table">
    <div ref={tableScroll} className="assistant-table-scroll"
      role={overflow ? 'region' : undefined} aria-label={overflow ? label : undefined} tabIndex={overflow ? 0 : undefined}>
      <table aria-label={label}>
        <thead><tr>{headers.map((heading, index) => <th key={index} scope="col"
          data-align={alignments?.[index]}>{heading}</th>)}</tr></thead>
        <tbody id={id}>{(expanded || streaming ? rows : rows.slice(0, visibleTableRows)).map((row, index) =>
          <tr key={index}>{row.map((cell, column) => <td key={column} data-align={alignments?.[column]}
            data-compact={compactCells?.[index]?.[column] || undefined}>{cell}</td>)}</tr>,
        )}</tbody>
      </table>
    </div>
    {long && !streaming && <Button variant="ghost" size="sm" className="assistant-table-toggle" aria-expanded={expanded}
      aria-controls={id} onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起明细' : `查看全部 ${rows.length} 条`}<ChevronDown size={ICON_SM} aria-hidden />
    </Button>}
  </div>
}
