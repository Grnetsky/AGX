/**
 * Spec-compliant Server-Sent Events parser over a byte stream
 * (https://html.spec.whatwg.org/multipage/server-sent-events.html).
 * Works anywhere `ReadableStream` + `TextDecoder` exist (browsers, Node 18+,
 * Deno, Bun, edge runtimes, React Native with polyfills).
 */

export interface SSEMessage {
  event: string
  data: string
  id?: string
  retry?: number
}

export class SSEParser {
  private buffer = ''
  private data: string[] = []
  private event = ''
  private id?: string
  private retry?: number
  private sawCR = false

  /** Feed decoded text; returns complete messages. */
  push(chunk: string): SSEMessage[] {
    const out: SSEMessage[] = []
    let text = chunk
    // handle CRLF split across chunks
    if (this.sawCR && text.startsWith('\n')) text = text.slice(1)
    this.sawCR = text.endsWith('\r')
    this.buffer += text
    const lines = this.buffer.split(/\r\n|\r|\n/)
    this.buffer = lines.pop() ?? ''
    for (const line of lines) this.line(line, out)
    return out
  }

  /** Flush at end of stream (dispatches a trailing message without blank line). */
  end(): SSEMessage[] {
    const out: SSEMessage[] = []
    if (this.buffer) {
      this.line(this.buffer, out)
      this.buffer = ''
    }
    this.line('', out)
    return out
  }

  private line(line: string, out: SSEMessage[]): void {
    if (line === '') {
      if (this.data.length) {
        out.push({ event: this.event || 'message', data: this.data.join('\n'), id: this.id, retry: this.retry })
      }
      this.data = []
      this.event = ''
      this.retry = undefined
      return
    }
    if (line.startsWith(':')) return
    const idx = line.indexOf(':')
    const field = idx === -1 ? line : line.slice(0, idx)
    let value = idx === -1 ? '' : line.slice(idx + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    switch (field) {
      case 'data':
        this.data.push(value)
        break
      case 'event':
        this.event = value
        break
      case 'id':
        if (!value.includes('\0')) this.id = value
        break
      case 'retry':
        if (/^\d+$/.test(value)) this.retry = Number(value)
        break
      default:
        break
    }
  }
}

export async function* readSSE(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<SSEMessage> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const parser = new SSEParser()
  const onAbort = () => void reader.cancel().catch(() => undefined)
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      for (const m of parser.push(decoder.decode(value, { stream: true }))) yield m
    }
    const tail = decoder.decode()
    if (tail) for (const m of parser.push(tail)) yield m
    for (const m of parser.end()) yield m
  } finally {
    signal?.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}

/** Newline-delimited JSON reader (alternative transport). */
export async function* readNDJSON(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const l of lines) if (l.trim()) yield l
    }
    buf += decoder.decode()
    if (buf.trim()) yield buf
  } finally {
    reader.releaseLock()
  }
}
