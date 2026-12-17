/**
 * Minimal keyed virtual DOM used by the AGX custom elements.
 *
 *   h('div', { class: 'x', onClick: fn, '.value': prop }, child, ...)
 *
 * Props:
 *  - `onXxx`          event listener (swapped in place on update)
 *  - `.name`          DOM property assignment (objects, experiences...)
 *  - value/checked/selected/open/disabled/hidden  set as properties
 *  - style            object or string
 *  - key              reconciliation key
 *  - ref              callback receiving the element
 *  - everything else  attribute (false/null/undefined removes it)
 */

export interface VElement {
  tag: string
  props: Record<string, unknown>
  children: VNode[]
  key?: string | number
}
export interface VText {
  tag: '#text'
  text: string
  key?: undefined
}
export type VNode = VElement | VText
export type VChild = VNode | string | number | boolean | null | undefined | VChild[]

export function h(tag: string, props?: Record<string, unknown> | null, ...children: VChild[]): VElement {
  const p = props ?? {}
  return { tag, props: p, children: normalize(children), key: p.key as string | number | undefined }
}

export function normalize(children: VChild[]): VNode[] {
  const out: VNode[] = []
  const walk = (c: VChild) => {
    if (c === null || c === undefined || c === false || c === true) return
    if (Array.isArray(c)) return c.forEach(walk)
    if (typeof c === 'string' || typeof c === 'number') {
      const last = out[out.length - 1]
      if (last && last.tag === '#text') (last as VText).text += String(c)
      else out.push({ tag: '#text', text: String(c) })
      return
    }
    out.push(c)
  }
  children.forEach(walk)
  return out
}

function isText(v: VNode): v is VText {
  return v.tag === '#text'
}

const VNODE = Symbol('agx-vnode')
const HANDLERS = Symbol('agx-handlers')

type Tracked = Node & { [VNODE]?: VNode; [HANDLERS]?: Record<string, (e: Event) => void> }

const PROPERTY_KEYS = new Set(['value', 'checked', 'selected', 'open', 'disabled', 'hidden', 'multiple', 'indeterminate'])

function setProp(el: HTMLElement, name: string, value: unknown, prev: unknown): void {
  if (name === 'key' || name === 'children') return
  if (name === 'ref') {
    if (typeof value === 'function') (value as (el: Element) => void)(el)
    return
  }
  if (name.startsWith('on') && name.length > 2) {
    const type = name.slice(2).toLowerCase()
    const t = el as unknown as Tracked
    const handlers = (t[HANDLERS] ??= {})
    if (typeof value === 'function') {
      if (!handlers[type]) el.addEventListener(type, (e) => handlers[type]?.(e))
      handlers[type] = value as (e: Event) => void
    } else {
      delete handlers[type]
    }
    return
  }
  if (name.startsWith('.')) {
    const key = name.slice(1)
    if ((el as unknown as Record<string, unknown>)[key] !== value) (el as unknown as Record<string, unknown>)[key] = value
    return
  }
  if (name === 'style') {
    if (typeof value === 'string') el.setAttribute('style', value)
    else if (value && typeof value === 'object') {
      const prevObj = (prev && typeof prev === 'object' ? prev : {}) as Record<string, string>
      for (const k of Object.keys(prevObj)) if (!(k in (value as object))) el.style.setProperty(k, '')
      for (const [k, v] of Object.entries(value as Record<string, string>)) {
        if (k.startsWith('--')) el.style.setProperty(k, v)
        else (el.style as unknown as Record<string, string>)[k] = v
      }
    } else el.removeAttribute('style')
    return
  }
  if (PROPERTY_KEYS.has(name) && name in el) {
    const v = name === 'value' ? (value ?? '') : !!value
    if ((el as unknown as Record<string, unknown>)[name] !== v) (el as unknown as Record<string, unknown>)[name] = v
    if (name !== 'value') {
      if (value) el.setAttribute(name, '')
      else el.removeAttribute(name)
    }
    return
  }
  const attr = name === 'className' ? 'class' : name
  if (value === false || value === null || value === undefined) el.removeAttribute(attr)
  else el.setAttribute(attr, value === true ? '' : String(value))
}

function patchProps(el: HTMLElement, next: Record<string, unknown>, prev: Record<string, unknown>): void {
  for (const k of Object.keys(prev)) {
    if (!(k in next)) setProp(el, k, undefined, prev[k])
  }
  for (const [k, v] of Object.entries(next)) {
    if (k === 'value' || k === 'checked' || k.startsWith('.') || k.startsWith('on') || prev[k] !== v || k === 'ref') setProp(el, k, v, prev[k])
  }
}

function create(v: VNode, ns?: string): Node {
  if (isText(v)) {
    const t = document.createTextNode(v.text) as Tracked
    t[VNODE] = v
    return t
  }
  const childNs = v.tag === 'svg' ? 'http://www.w3.org/2000/svg' : ns
  const el = (childNs ? document.createElementNS(childNs, v.tag) : document.createElement(v.tag)) as HTMLElement & Tracked
  // `value` must be set after <option> children exist for <select>
  const { value, ...rest } = v.props
  patchProps(el, rest, {})
  for (const c of v.children) el.appendChild(create(c, childNs))
  if ('value' in v.props) setProp(el, 'value', value, undefined)
  el[VNODE] = v
  return el
}

function sameType(a: VNode | undefined, b: VNode): boolean {
  return !!a && a.tag === b.tag && a.key === b.key
}

function patchNode(dom: Tracked, next: VNode): Node {
  const prev = dom[VNODE]
  if (!prev || !sameType(prev, next)) {
    const fresh = create(next)
    dom.parentNode?.replaceChild(fresh, dom)
    return fresh
  }
  if (isText(next)) {
    if ((prev as VText).text !== next.text) dom.textContent = next.text
  } else {
    const el = dom as unknown as HTMLElement
    const { value, ...rest } = next.props
    const { value: _pv, ...prevRest } = (prev as VElement).props
    patchProps(el, rest, prevRest)
    // custom elements own their subtree unless children are explicitly given
    if (!(next.tag.includes('-') && next.children.length === 0)) patchChildren(el, next.children)
    if ('value' in next.props) setProp(el, 'value', value, _pv)
  }
  dom[VNODE] = next
  return dom
}

/** Reconcile the children of `parent` against `next`. */
export function patchChildren(parent: Node, next: VNode[]): void {
  const existing = Array.from(parent.childNodes) as Tracked[]
  const keyed = new Map<string | number, Tracked>()
  const unkeyed: Tracked[] = []
  for (const n of existing) {
    const v = n[VNODE]
    if (v?.key !== undefined) keyed.set(v.key, n)
    else unkeyed.push(n)
  }
  const used = new Set<Node>()
  let unkeyedIdx = 0
  let ref: Node | null = parent.firstChild
  for (const v of next) {
    let match: Tracked | undefined
    if (v.key !== undefined) match = keyed.get(v.key)
    else {
      while (unkeyedIdx < unkeyed.length) {
        const cand = unkeyed[unkeyedIdx++]!
        if (cand[VNODE] && cand[VNODE]!.tag === v.tag) {
          match = cand
          break
        }
      }
    }
    if (match && used.has(match)) match = undefined
    const wasRef = !!match && match === ref
    const node = match ? patchNode(match, v) : create(v)
    used.add(node)
    if (wasRef) {
      ref = node.nextSibling
    } else {
      parent.insertBefore(node, ref)
    }
  }
  for (const n of Array.from(parent.childNodes)) {
    if (!used.has(n) && (n as Tracked)[VNODE]) parent.removeChild(n)
  }
}

/** Patch `host` itself from a root vnode (attributes + children); the tag is ignored. */
export function patchHost(host: HTMLElement, root: VElement | null, prev: VElement | null): void {
  if (!root) {
    patchChildren(host, [])
    return
  }
  patchProps(host, root.props, prev?.props ?? {})
  patchChildren(host, root.children)
}
