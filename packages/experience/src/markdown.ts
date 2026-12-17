/**
 * Tiny, streaming-tolerant markdown → AST parser.
 *
 * Renderers map the AST to their own element factories, so text formatting
 * is identical across React / Vue / Web Components and no `innerHTML` is
 * ever needed (XSS-safe by construction). Supports the subset LLMs actually
 * use: headings, paragraphs, fenced code (unclosed fences while streaming),
 * lists, blockquotes, hr, inline code, bold, italic, strike, links, autolinks.
 */

export type MdInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: MdInline[] }
  | { type: 'em'; children: MdInline[] }
  | { type: 'del'; children: MdInline[] }
  | { type: 'link'; href: string; children: MdInline[] }
  | { type: 'br' }

export type MdBlock =
  | { type: 'paragraph'; children: MdInline[] }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: MdInline[] }
  | { type: 'code'; lang?: string; text: string; open: boolean }
  | { type: 'list'; ordered: boolean; start?: number; items: MdBlock[][] }
  | { type: 'blockquote'; children: MdBlock[] }
  | { type: 'hr' }

const SAFE_URL = /^(https?:|mailto:|tel:|#|\/)/i

export function isSafeUrl(url: string): boolean {
  return SAFE_URL.test(url.trim())
}

export function parseInline(src: string): MdInline[] {
  const out: MdInline[] = []
  let buf = ''
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf })
    buf = ''
  }
  let i = 0
  while (i < src.length) {
    const rest = src.slice(i)
    const c = src[i]!
    if (c === '\\' && i + 1 < src.length && /[\\`*_[\]()~#>!-]/.test(src[i + 1]!)) {
      buf += src[i + 1]
      i += 2
      continue
    }
    if (c === '`') {
      const end = src.indexOf('`', i + 1)
      if (end !== -1) {
        flush()
        out.push({ type: 'code', text: src.slice(i + 1, end) })
        i = end + 1
        continue
      }
    }
    let m: RegExpExecArray | null
    if ((m = /^\*\*([^*]+?)\*\*/.exec(rest)) || (m = /^__([^_]+?)__/.exec(rest))) {
      flush()
      out.push({ type: 'strong', children: parseInline(m[1]!) })
      i += m[0].length
      continue
    }
    if ((m = /^~~([^~]+?)~~/.exec(rest))) {
      flush()
      out.push({ type: 'del', children: parseInline(m[1]!) })
      i += m[0].length
      continue
    }
    if ((m = /^\*([^*\s][^*]*?)\*/.exec(rest)) || ((m = /^_([^_\s][^_]*?)_(?![A-Za-z0-9])/.exec(rest)) && !/[A-Za-z0-9]$/.test(buf))) {
      flush()
      out.push({ type: 'em', children: parseInline(m[1]!) })
      i += m[0].length
      continue
    }
    if ((m = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest))) {
      flush()
      const href = m[2]!
      if (isSafeUrl(href)) out.push({ type: 'link', href, children: parseInline(m[1]!) })
      else out.push({ type: 'text', text: m[1]! })
      i += m[0].length
      continue
    }
    if ((m = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/.exec(rest)) && !/[A-Za-z0-9]$/.test(buf)) {
      flush()
      out.push({ type: 'link', href: m[0], children: [{ type: 'text', text: m[0] }] })
      i += m[0].length
      continue
    }
    if (c === '\n') {
      if (buf.endsWith('  ')) {
        buf = buf.slice(0, -2)
        flush()
        out.push({ type: 'br' })
      } else buf += ' '
      i++
      continue
    }
    buf += c
    i++
  }
  flush()
  return out
}

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/

export function parseMarkdown(src: string): MdBlock[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  return parseBlocks(lines)
}

function parseBlocks(lines: string[]): MdBlock[] {
  const blocks: MdBlock[] = []
  let i = 0
  let para: string[] = []
  const flushPara = () => {
    if (para.length) blocks.push({ type: 'paragraph', children: parseInline(para.join('\n').trim()) })
    para = []
  }
  while (i < lines.length) {
    const line = lines[i]!
    const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/.exec(line)
    if (fence) {
      flushPara()
      const marker = fence[1]!
      const body: string[] = []
      i++
      let open = true
      while (i < lines.length) {
        if (lines[i]!.trim().startsWith(marker[0]!.repeat(marker.length)) && lines[i]!.trim().replace(/[`~]/g, '') === '') {
          open = false
          i++
          break
        }
        body.push(lines[i]!)
        i++
      }
      blocks.push({ type: 'code', lang: fence[2] || undefined, text: body.join('\n'), open })
      continue
    }
    if (/^\s*$/.test(line)) {
      flushPara()
      i++
      continue
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) {
      flushPara()
      blocks.push({ type: 'heading', level: h[1]!.length as 1, children: parseInline(h[2]!) })
      i++
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara()
      blocks.push({ type: 'hr' })
      i++
      continue
    }
    if (/^\s*>/.test(line)) {
      flushPara()
      const inner: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i]!)) {
        inner.push(lines[i]!.replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push({ type: 'blockquote', children: parseBlocks(inner) })
      continue
    }
    const li = LIST_ITEM.exec(line)
    if (li && (para.length === 0 || /^\d/.test(li[2]!) === false)) {
      flushPara()
      const ordered = /^\d/.test(li[2]!)
      const baseIndent = li[1]!.length
      const items: string[][] = []
      while (i < lines.length) {
        const l = lines[i]!
        const m = LIST_ITEM.exec(l)
        if (m && m[1]!.length <= baseIndent + 1 && /^\d/.test(m[2]!) === ordered) {
          items.push([m[3]!])
          i++
          continue
        }
        if (items.length && (/^\s{2,}\S/.test(l) || (l.trim() !== '' && !LIST_ITEM.exec(l) && !/^\s*(#|>|```)/.test(l) && items[items.length - 1]!.length > 0 && lines[i - 1]!.trim() !== ''))) {
          items[items.length - 1]!.push(l.replace(/^\s{2,4}/, ''))
          i++
          continue
        }
        if (l.trim() === '' && i + 1 < lines.length && (LIST_ITEM.exec(lines[i + 1]!) || /^\s{2,}\S/.test(lines[i + 1]!))) {
          i++
          continue
        }
        break
      }
      blocks.push({
        type: 'list',
        ordered,
        start: ordered ? parseInt(li[2]!, 10) : undefined,
        items: items.map((it) => parseBlocks(it)),
      })
      continue
    }
    para.push(line)
    i++
  }
  flushPara()
  return blocks
}

/** Plain-text rendering of inline nodes (for titles, aria labels...). */
export function inlineToText(nodes: MdInline[]): string {
  return nodes
    .map((n) => (n.type === 'text' || n.type === 'code' ? n.text : n.type === 'br' ? '\n' : inlineToText(n.children)))
    .join('')
}
