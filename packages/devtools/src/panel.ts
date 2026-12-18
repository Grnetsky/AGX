/**
 * Drop-in devtools panel (vanilla DOM, isolated in a shadow root).
 *
 *   import { mountDevtoolsPanel } from '@agx-js/devtools'
 *   mountDevtoolsPanel(agent)            // floating toggle button bottom-right
 *
 * Tabs: Timeline (events + commands, diff per event), State (JSON
 * inspector), Tree (Session → Run → Message / Tool / Activity), Replay
 * (time-travel slider over the recorded log).
 */

import type { Agent, AgentState } from '@agx-js/core'
import { createDevtools, type AGXDevtools } from './devtools'
import { buildStateTree, buildTimeline, type TreeNode } from './timeline'

const CSS = `
:host { all: initial; }
.wrap { position: fixed; z-index: 2147483000; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; color: #e6e6ef; }
.toggle { position: fixed; left: 16px; bottom: 16px; width: 40px; height: 40px; border-radius: 20px; border: 0; cursor: pointer;
  background: #4f46e5; color: #fff; font-weight: 700; box-shadow: 0 4px 14px rgba(0,0,0,.3); z-index: 2147483001; }
.panel { position: fixed; left: 16px; bottom: 64px; width: min(560px, calc(100vw - 32px)); height: min(520px, calc(100vh - 96px));
  background: #17181c; border: 1px solid #2e2f37; border-radius: 10px; display: flex; flex-direction: column; overflow: hidden;
  box-shadow: 0 12px 40px rgba(0,0,0,.45); }
.panel[hidden] { display: none; }
header { display: flex; align-items: center; gap: 4px; padding: 6px 8px; border-bottom: 1px solid #2e2f37; background: #1d1e23; }
header .title { font-weight: 700; margin-right: 8px; color: #a5a1ff; }
header button, .tools button { background: transparent; color: #b8b9c6; border: 1px solid transparent; border-radius: 6px; padding: 3px 8px; cursor: pointer; font: inherit; }
header button[aria-selected=true] { background: #2b2c35; color: #fff; border-color: #3a3b46; }
header .spacer { flex: 1; }
.status { padding: 1px 8px; border-radius: 99px; background: #2b2c35; }
.status[data-s=running] { background: #2f2a6b; color: #c7c4ff; } .status[data-s=waiting] { background: #4a3812; color: #ffd27a; }
.status[data-s=error] { background: #4a1a1a; color: #ff9b9b; } .status[data-s=completed], .status[data-s=idle] { background: #173a24; color: #8be0a8; }
.body { flex: 1; overflow: auto; }
.row { display: grid; grid-template-columns: 64px 1fr; gap: 6px; padding: 3px 8px; border-bottom: 1px solid #22232a; cursor: pointer; }
.row:hover, .row.sel { background: #22232b; }
.row .t { color: #7d7f8f; } .row .ty { font-weight: 600; } .row .s { color: #9b9db0; display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row.cmd .ty { color: #ffd27a; } .row[data-src=user] .ty { color: #8be0a8; } .row[data-src=system] .ty { color: #93c5fd; }
.ty .n { color: #7d7f8f; font-weight: 400; }
pre { margin: 0; padding: 8px; white-space: pre-wrap; word-break: break-word; color: #d6d7e0; }
.detail { border-top: 1px solid #2e2f37; max-height: 45%; overflow: auto; background: #131418; }
.split { display: flex; flex-direction: column; height: 100%; }
.split .list { flex: 1; overflow: auto; }
.tree ul { list-style: none; margin: 0; padding-left: 14px; border-left: 1px dashed #33343d; }
.tree > ul { border: 0; padding: 8px; }
.tree li { padding: 1px 0; }
.tree .st { color: #7d7f8f; margin-left: 6px; }
.tools { display: flex; gap: 6px; align-items: center; padding: 8px; border-bottom: 1px solid #2e2f37; }
.tools input[type=range] { flex: 1; }
.json-key { color: #a5a1ff; } .json-str { color: #8be0a8; } .json-num { color: #ffd27a; } .json-lit { color: #93c5fd; }
`

type Tab = 'timeline' | 'state' | 'tree' | 'replay'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  for (const c of children) e.append(c)
  return e
}

/** Syntax-highlighted JSON as DOM nodes (no innerHTML). */
function jsonNode(value: unknown): HTMLElement {
  const pre = el('pre')
  const text = JSON.stringify(value, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message } : v), 2) ?? 'undefined'
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) pre.append(text.slice(last, m.index))
    const cls = m[1] ? (m[2] ? 'json-key' : 'json-str') : m[3] ? 'json-num' : 'json-lit'
    pre.append(el('span', { class: cls }, m[1] ?? m[3] ?? m[4] ?? ''))
    if (m[2]) pre.append(m[2])
    last = m.index + m[0].length
  }
  pre.append(text.slice(last))
  return pre
}

function treeNode(n: TreeNode): HTMLElement {
  const li = el('li', {}, n.label, el('span', { class: 'st' }, n.status ?? ''))
  if (n.children.length) li.append(el('ul', {}, ...n.children.map(treeNode)))
  return li
}

export interface DevtoolsPanelOptions {
  container?: HTMLElement
  /** Start opened (default false). */
  open?: boolean
  devtools?: AGXDevtools
}

export interface DevtoolsPanel {
  devtools: AGXDevtools
  open(): void
  close(): void
  toggle(): void
  destroy(): void
}

export function mountDevtoolsPanel(agent: Agent, options: DevtoolsPanelOptions = {}): DevtoolsPanel {
  const devtools = options.devtools ?? createDevtools(agent)
  const host = el('div', { 'data-agx-devtools': '' })
  ;(options.container ?? document.body).append(host)
  const root = host.attachShadow({ mode: 'open' })
  root.append(el('style', {}, CSS))
  const wrap = el('div', { class: 'wrap' })
  root.append(wrap)

  const toggle = el('button', { class: 'toggle', title: 'AGX Devtools' }, 'AGX')
  const panel = el('div', { class: 'panel' })
  if (!options.open) panel.hidden = true
  wrap.append(toggle, panel)

  let tab: Tab = 'timeline'
  let selected: number | undefined
  let replayPos = -1
  let replayState: AgentState | undefined

  const tabs: Tab[] = ['timeline', 'state', 'tree', 'replay']
  const header = el('header')
  const status = el('span', { class: 'status' })
  const tabButtons = tabs.map((t) => {
    const b = el('button', { role: 'tab' }, t[0]!.toUpperCase() + t.slice(1))
    b.addEventListener('click', () => {
      tab = t
      render()
    })
    return b
  })
  const clear = el('button', { title: 'Clear log' }, '⌫')
  clear.addEventListener('click', () => devtools.clear())
  const exportBtn = el('button', { title: 'Export session' }, '⤓')
  exportBtn.addEventListener('click', () => {
    const blob = new Blob([devtools.exportSession()], { type: 'application/json' })
    const a = el('a', { href: URL.createObjectURL(blob), download: `agx-session-${Date.now()}.json` })
    a.click()
    URL.revokeObjectURL(a.href)
  })
  header.append(el('span', { class: 'title' }, 'AGX'), ...tabButtons, el('span', { class: 'spacer' }), status, clear, exportBtn)
  const body = el('div', { class: 'body' })
  panel.append(header, body)

  toggle.addEventListener('click', () => api.toggle())

  function renderTimeline(): HTMLElement {
    const list = el('div', { class: 'list' })
    const entries = buildTimeline(devtools.events.map((r) => r.event))
    const cmdByIdx = new Map<number, string[]>()
    for (const c of devtools.commands) {
      const arr = cmdByIdx.get(c.afterEventIndex) ?? []
      arr.push(c.command.type)
      cmdByIdx.set(c.afterEventIndex, arr)
    }
    const recByEvent = new Map(devtools.events.map((r) => [r.event, r.index]))
    for (const c of cmdByIdx.get(-1) ?? []) list.append(el('div', { class: 'row cmd' }, el('span', { class: 't' }, '⇢'), el('span', { class: 'ty' }, c)))
    for (const e of entries) {
      const idx = recByEvent.get(e.event) ?? -1
      const row = el(
        'div',
        { class: `row${selected === idx ? ' sel' : ''}`, 'data-src': e.source },
        el('span', { class: 't' }, e.time),
        el('span', {}, el('span', { class: 'ty' }, e.type, e.count > 1 ? el('span', { class: 'n' }, ` ×${e.count}`) : ''), e.summary ? el('span', { class: 's' }, e.summary) : ''),
      )
      row.addEventListener('click', () => {
        selected = idx
        render()
      })
      list.append(row)
      const lastIdx = idx + e.count - 1
      for (const c of cmdByIdx.get(lastIdx) ?? []) list.append(el('div', { class: 'row cmd' }, el('span', { class: 't' }, '⇢'), el('span', { class: 'ty' }, c)))
    }
    const split = el('div', { class: 'split' }, list)
    if (selected !== undefined) {
      const rec = devtools.events.find((r) => r.index === selected)
      if (rec) {
        const detail = el('div', { class: 'detail' })
        detail.append(jsonNode({ event: rec.event, diff: devtools.diff(rec.index) }))
        split.append(detail)
      }
    }
    queueMicrotask(() => {
      if (selected === undefined) list.scrollTop = list.scrollHeight
    })
    return split
  }

  function renderReplay(): HTMLElement {
    const recs = devtools.events
    const box = el('div', { class: 'split' })
    const tools = el('div', { class: 'tools' })
    const range = el('input', { type: 'range', min: '0', max: String(recs.length), value: String(replayPos < 0 ? recs.length : replayPos) })
    const label = el('span', {}, `${replayPos < 0 ? recs.length : replayPos}/${recs.length}`)
    const apply = el('button', { title: 'Apply this state to the live agent' }, 'Apply')
    const live = el('button', {}, 'Live')
    range.addEventListener('input', () => {
      replayPos = Number(range.value)
      const r = devtools.replayer()
      replayState = r.seek(replayPos)
      render()
    })
    apply.addEventListener('click', () => {
      if (replayState) agent.restore(replayState)
    })
    live.addEventListener('click', () => {
      replayPos = -1
      replayState = undefined
      render()
    })
    tools.append(range, label, apply, live)
    box.append(tools, el('div', { class: 'list tree' }, el('ul', {}, treeNode(buildStateTree(replayState ?? agent.getState())))))
    return box
  }

  function render(): void {
    if (panel.hidden) return
    const s = agent.getState()
    status.textContent = s.status
    status.setAttribute('data-s', s.status)
    tabButtons.forEach((b, i) => b.setAttribute('aria-selected', String(tabs[i] === tab)))
    let content: HTMLElement
    switch (tab) {
      case 'timeline':
        content = renderTimeline()
        break
      case 'state':
        content = jsonNode(s)
        break
      case 'tree':
        content = el('div', { class: 'tree' }, el('ul', {}, treeNode(buildStateTree(s))))
        break
      case 'replay':
        content = renderReplay()
        break
    }
    const scroll = body.querySelector('.list')?.scrollTop
    body.replaceChildren(content)
    if (scroll !== undefined && selected !== undefined) {
      const l = body.querySelector('.list')
      if (l) l.scrollTop = scroll
    }
  }

  let scheduled = false
  const schedule = () => {
    if (scheduled || tab === 'replay') return
    scheduled = true
    setTimeout(() => {
      scheduled = false
      render()
    }, 100)
  }
  const unsub = devtools.subscribe(schedule)
  const unsubState = agent.subscribe(schedule)

  const api: DevtoolsPanel = {
    devtools,
    open() {
      panel.hidden = false
      render()
    },
    close() {
      panel.hidden = true
    },
    toggle() {
      if (panel.hidden) api.open()
      else api.close()
    },
    destroy() {
      unsub()
      unsubState()
      if (!options.devtools) devtools.destroy()
      host.remove()
    },
  }
  if (options.open) render()
  return api
}
