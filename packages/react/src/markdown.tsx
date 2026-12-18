import { memo, useMemo, type ReactNode } from 'react'
import { parseMarkdown, type MdBlock, type MdInline } from '@agx-js/experience'

function renderInline(nodes: MdInline[], key = ''): ReactNode[] {
  return nodes.map((n, i) => {
    const k = `${key}${i}`
    switch (n.type) {
      case 'text':
        return n.text
      case 'code':
        return <code key={k}>{n.text}</code>
      case 'strong':
        return <strong key={k}>{renderInline(n.children, k)}</strong>
      case 'em':
        return <em key={k}>{renderInline(n.children, k)}</em>
      case 'del':
        return <del key={k}>{renderInline(n.children, k)}</del>
      case 'link':
        return (
          <a key={k} href={n.href} target="_blank" rel="noopener noreferrer">
            {renderInline(n.children, k)}
          </a>
        )
      case 'br':
        return <br key={k} />
    }
  })
}

function renderBlocks(blocks: MdBlock[], key = ''): ReactNode[] {
  return blocks.map((b, i) => {
    const k = `${key}${i}`
    switch (b.type) {
      case 'paragraph':
        return <p key={k}>{renderInline(b.children, k)}</p>
      case 'heading': {
        const H = `h${b.level}` as 'h1'
        return <H key={k}>{renderInline(b.children, k)}</H>
      }
      case 'code':
        return (
          <pre key={k} data-lang={b.lang} data-open={b.open || undefined}>
            <code>{b.text}</code>
          </pre>
        )
      case 'list': {
        const items = b.items.map((it, j) => <li key={j}>{renderBlocks(it, `${k}-${j}-`)}</li>)
        return b.ordered ? (
          <ol key={k} start={b.start}>
            {items}
          </ol>
        ) : (
          <ul key={k}>{items}</ul>
        )
      }
      case 'blockquote':
        return <blockquote key={k}>{renderBlocks(b.children, k)}</blockquote>
      case 'hr':
        return <hr key={k} />
    }
  })
}

/** Safe markdown renderer (no innerHTML). */
export const Markdown = memo(function Markdown({ text }: { text: string; streaming?: boolean }) {
  const blocks = useMemo(() => parseMarkdown(text), [text])
  return <>{renderBlocks(blocks)}</>
})
