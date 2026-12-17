/**
 * Immutable RFC 6902 JSON Patch implementation.
 *
 * Used for AG-UI STATE_DELTA / ACTIVITY_DELTA events. Never mutates the input
 * document — only the containers along modified paths are copied.
 */

export type JsonPatchOperation =
  | { op: 'add'; path: string; value: unknown }
  | { op: 'remove'; path: string }
  | { op: 'replace'; path: string; value: unknown }
  | { op: 'move'; from: string; path: string }
  | { op: 'copy'; from: string; path: string }
  | { op: 'test'; path: string; value: unknown }

export class JsonPatchError extends Error {
  constructor(
    message: string,
    readonly operation?: JsonPatchOperation,
  ) {
    super(message)
    this.name = 'JsonPatchError'
  }
}

export function parsePointer(pointer: string): string[] {
  if (pointer === '') return []
  if (!pointer.startsWith('/')) throw new JsonPatchError(`Invalid JSON pointer "${pointer}"`)
  return pointer
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
}

export function getByPointer(doc: unknown, pointer: string | string[]): unknown {
  const tokens = typeof pointer === 'string' ? parsePointer(pointer) : pointer
  let cur: unknown = doc
  for (const t of tokens) {
    if (cur === null || typeof cur !== 'object') return undefined
    if (Array.isArray(cur)) {
      cur = cur[Number(t)]
    } else {
      cur = (cur as Record<string, unknown>)[t]
    }
  }
  return cur
}

function cloneContainer(value: unknown): Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) return value.slice()
  if (value !== null && typeof value === 'object') return { ...(value as Record<string, unknown>) }
  throw new JsonPatchError('Cannot traverse into a primitive value')
}

function arrayIndex(arr: unknown[], token: string, forInsert: boolean): number {
  if (token === '-') {
    if (!forInsert) throw new JsonPatchError('"-" index only valid for add')
    return arr.length
  }
  if (!/^(0|[1-9]\d*)$/.test(token)) throw new JsonPatchError(`Invalid array index "${token}"`)
  const i = Number(token)
  const max = forInsert ? arr.length : arr.length - 1
  if (i > max) throw new JsonPatchError(`Array index ${i} out of bounds`)
  return i
}

type Mutator = (parent: Record<string, unknown> | unknown[], key: string) => void

/** Copy-on-write walk to the parent of `tokens`, applying `mutate` there. */
function updateIn(doc: unknown, tokens: string[], mutate: Mutator): unknown {
  if (tokens.length === 0) throw new JsonPatchError('Root path must be handled by caller')
  const root = cloneContainer(doc)
  let parent: Record<string, unknown> | unknown[] = root
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i]!
    const child = Array.isArray(parent) ? parent[arrayIndex(parent, t, false)] : parent[t]
    if (child === undefined) throw new JsonPatchError(`Path not found: /${tokens.slice(0, i + 1).join('/')}`)
    const copy = cloneContainer(child)
    if (Array.isArray(parent)) parent[Number(t)] = copy
    else parent[t] = copy
    parent = copy
  }
  mutate(parent, tokens[tokens.length - 1]!)
  return root
}

function addValue(doc: unknown, path: string, value: unknown): unknown {
  const tokens = parsePointer(path)
  if (tokens.length === 0) return value
  return updateIn(doc, tokens, (parent, key) => {
    if (Array.isArray(parent)) parent.splice(arrayIndex(parent, key, true), 0, value)
    else parent[key] = value
  })
}

function removeValue(doc: unknown, path: string): unknown {
  const tokens = parsePointer(path)
  if (tokens.length === 0) return undefined
  return updateIn(doc, tokens, (parent, key) => {
    if (Array.isArray(parent)) parent.splice(arrayIndex(parent, key, false), 1)
    else {
      if (!(key in parent)) throw new JsonPatchError(`Path not found: ${path}`)
      delete parent[key]
    }
  })
}

function replaceValue(doc: unknown, path: string, value: unknown): unknown {
  const tokens = parsePointer(path)
  if (tokens.length === 0) return value
  return updateIn(doc, tokens, (parent, key) => {
    if (Array.isArray(parent)) parent[arrayIndex(parent, key, false)] = value
    else {
      if (!(key in parent)) throw new JsonPatchError(`Path not found: ${path}`)
      parent[key] = value
    }
  })
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function applyPatchOperation(doc: unknown, op: JsonPatchOperation): unknown {
  switch (op.op) {
    case 'add':
      return addValue(doc, op.path, op.value)
    case 'remove':
      return removeValue(doc, op.path)
    case 'replace':
      return replaceValue(doc, op.path, op.value)
    case 'move': {
      const value = getByPointer(doc, op.from)
      if (value === undefined) throw new JsonPatchError(`Path not found: ${op.from}`, op)
      return addValue(removeValue(doc, op.from), op.path, value)
    }
    case 'copy': {
      const value = getByPointer(doc, op.from)
      if (value === undefined) throw new JsonPatchError(`Path not found: ${op.from}`, op)
      return addValue(doc, op.path, structuredCloneSafe(value))
    }
    case 'test': {
      if (!deepEqualJson(getByPointer(doc, op.path), op.value)) {
        throw new JsonPatchError(`Test failed at ${op.path}`, op)
      }
      return doc
    }
    default:
      throw new JsonPatchError(`Unknown op ${(op as { op: string }).op}`)
  }
}

/** Applies all operations atomically: if any fails, the original doc is kept and an error thrown. */
export function applyPatch<T = unknown>(doc: T, ops: readonly JsonPatchOperation[]): T {
  let cur: unknown = doc
  for (const op of ops) {
    try {
      cur = applyPatchOperation(cur, op)
    } catch (e) {
      if (e instanceof JsonPatchError) throw new JsonPatchError(e.message, op)
      throw e
    }
  }
  return cur as T
}

function structuredCloneSafe<T>(v: T): T {
  if (v === null || typeof v !== 'object') return v
  return JSON.parse(JSON.stringify(v)) as T
}

/**
 * Computes a (non-minimal but correct) JSON patch transforming `a` into `b`.
 * Handy for devtools and for sending shared-state deltas.
 */
export function createPatch(a: unknown, b: unknown, base = ''): JsonPatchOperation[] {
  if (Object.is(a, b)) return []
  const isObj = (v: unknown) => v !== null && typeof v === 'object'
  if (!isObj(a) || !isObj(b) || Array.isArray(a) !== Array.isArray(b)) {
    return [{ op: 'replace', path: base, value: b }]
  }
  const ops: JsonPatchOperation[] = []
  const esc = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1')
  if (Array.isArray(a) && Array.isArray(b)) {
    const common = Math.min(a.length, b.length)
    for (let i = 0; i < common; i++) ops.push(...createPatch(a[i], b[i], `${base}/${i}`))
    for (let i = a.length - 1; i >= b.length; i--) ops.push({ op: 'remove', path: `${base}/${i}` })
    for (let i = a.length; i < b.length; i++) ops.push({ op: 'add', path: `${base}/${i}`, value: b[i] })
    return ops
  }
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  for (const k of Object.keys(ao)) {
    if (!(k in bo)) ops.push({ op: 'remove', path: `${base}/${esc(k)}` })
  }
  for (const k of Object.keys(bo)) {
    if (!(k in ao)) ops.push({ op: 'add', path: `${base}/${esc(k)}`, value: bo[k] })
    else ops.push(...createPatch(ao[k], bo[k], `${base}/${esc(k)}`))
  }
  return ops
}
