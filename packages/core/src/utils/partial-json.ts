/**
 * Tolerant JSON parser for streaming tool-call arguments.
 *
 * `parsePartialJson('{"query": "agent exp')` → `{ query: 'agent exp' }`
 *
 * It is a recursive-descent parser that accepts EOF anywhere and returns the
 * best-effort value parsed so far. Incomplete keys (without value) are dropped,
 * incomplete literals (`tru`, `nul`) and dangling numbers (`1.`, `-`) are omitted.
 */

const INCOMPLETE = Symbol('incomplete')
type Parsed = unknown | typeof INCOMPLETE

export function parsePartialJson(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    /* fall through to the tolerant parser */
  }
  const p = new PartialParser(trimmed)
  try {
    const v = p.parseValue()
    return v === INCOMPLETE ? undefined : v
  } catch {
    return undefined
  }
}

/** Try strict parse, fall back to the raw text. */
export function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

class PartialParser {
  private i = 0
  constructor(private readonly s: string) {}

  private eof(): boolean {
    return this.i >= this.s.length
  }

  private ws(): void {
    while (!this.eof() && /\s/.test(this.s[this.i]!)) this.i++
  }

  parseValue(): Parsed {
    this.ws()
    if (this.eof()) return INCOMPLETE
    const c = this.s[this.i]!
    if (c === '{') return this.parseObject()
    if (c === '[') return this.parseArray()
    if (c === '"') return this.parseString().value
    if (c === '-' || (c >= '0' && c <= '9')) return this.parseNumber()
    return this.parseLiteral()
  }

  private parseObject(): Parsed {
    this.i++ // {
    const out: Record<string, unknown> = {}
    for (;;) {
      this.ws()
      if (this.eof()) return out
      if (this.s[this.i] === '}') {
        this.i++
        return out
      }
      if (this.s[this.i] === ',') {
        this.i++
        continue
      }
      if (this.s[this.i] !== '"') throw new Error('Expected key')
      const key = this.parseString()
      if (!key.complete) return out
      this.ws()
      if (this.eof()) return out
      if (this.s[this.i] !== ':') throw new Error('Expected colon')
      this.i++
      const v = this.parseValue()
      if (v === INCOMPLETE) return out
      out[key.value] = v
    }
  }

  private parseArray(): Parsed {
    this.i++ // [
    const out: unknown[] = []
    for (;;) {
      this.ws()
      if (this.eof()) return out
      const c = this.s[this.i]
      if (c === ']') {
        this.i++
        return out
      }
      if (c === ',') {
        this.i++
        continue
      }
      const v = this.parseValue()
      if (v === INCOMPLETE) return out
      out.push(v)
    }
  }

  private parseString(): { value: string; complete: boolean } {
    this.i++ // opening quote
    let out = ''
    while (!this.eof()) {
      const c = this.s[this.i]!
      if (c === '"') {
        this.i++
        return { value: out, complete: true }
      }
      if (c === '\\') {
        if (this.i + 1 >= this.s.length) {
          this.i = this.s.length
          break
        }
        const n = this.s[this.i + 1]!
        const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' }
        if (n === 'u') {
          const hex = this.s.slice(this.i + 2, this.i + 6)
          if (hex.length < 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) {
            this.i = this.s.length
            break
          }
          out += String.fromCharCode(parseInt(hex, 16))
          this.i += 6
          continue
        }
        out += map[n] ?? n
        this.i += 2
        continue
      }
      out += c
      this.i++
    }
    return { value: out, complete: false }
  }

  private parseNumber(): Parsed {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(this.s.slice(this.i))
    if (!m || m[0] === '') {
      this.i = this.s.length
      return INCOMPLETE
    }
    this.i += m[0].length
    // dangling "1." / "1e" / "1e+" at EOF → keep the complete numeric prefix
    if (/^[.eE+-]\d*$/.test(this.s.slice(this.i)) && !this.eof()) this.i = this.s.length
    return Number(m[0])
  }

  private parseLiteral(): Parsed {
    const rest = this.s.slice(this.i)
    for (const [lit, val] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ] as const) {
      if (rest.startsWith(lit)) {
        this.i += lit.length
        return val
      }
      if (lit.startsWith(rest)) {
        this.i = this.s.length
        return INCOMPLETE
      }
    }
    throw new Error(`Unexpected token at ${this.i}`)
  }
}
