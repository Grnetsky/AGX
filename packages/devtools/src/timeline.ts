/**
 * Event timeline formatting & session tree (spec §22).
 *
 *   14:21:01 RUN_STARTED
 *   14:21:03 TOOL_CALL_STARTED
 *             └── search
 */

import { buildSessionTree, type AGXEvent, type AgentState, type RunTreeNode } from '@agx-js/core'

export interface TimelineEntry {
  seq?: number
  time: string
  timestamp: number
  type: string
  source: AGXEvent['source']
  runId?: string
  summary?: string
  /** Number of collapsed delta events represented by this entry. */
  count: number
  event: AGXEvent
}

const DELTAS = new Set(['MESSAGE_CONTENT', 'TOOL_CALL_ARGS', 'REASONING_CONTENT'])

export function formatTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function summarizeEvent(e: AGXEvent): string | undefined {
  switch (e.type) {
    case 'TOOL_CALL_STARTED':
      return e.payload.name
    case 'TOOL_CALL_RESULT':
      return truncate(typeof e.payload.result === 'string' ? e.payload.result : JSON.stringify(e.payload.result))
    case 'TOOL_CALL_ERROR':
      return e.payload.error.message
    case 'MESSAGE_STARTED':
      return e.payload.role ?? 'assistant'
    case 'MESSAGE_CONTENT':
    case 'REASONING_CONTENT':
    case 'TOOL_CALL_ARGS':
      return truncate(e.payload.delta)
    case 'MESSAGE_ADDED':
      return `${e.payload.message.role}: ${truncate(typeof e.payload.message.content === 'string' ? e.payload.message.content : e.payload.message.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join(''))}`
    case 'RUN_ERROR':
    case 'ERROR':
      return `${e.payload.error.code}: ${e.payload.error.message}`
    case 'STEP_STARTED':
    case 'STEP_FINISHED':
      return e.payload.name
    case 'INTERRUPT_REQUESTED':
      return `${e.payload.interrupt.type ?? 'approval'}: ${truncate(e.payload.interrupt.message ?? '')}`
    case 'INTERRUPT_RESOLVED':
      return truncate(JSON.stringify(e.payload.result))
    case 'ACTIVITY_STARTED':
      return `${e.payload.activityType}${e.payload.title ? ` · ${e.payload.title}` : ''}`
    case 'UI_RENDER':
      return e.payload.ui.type
    case 'CUSTOM':
      return e.payload.name
    case 'CONNECTION_CHANGED':
      return e.payload.status
    default:
      return undefined
  }
}

function truncate(s: string, n = 60): string {
  const one = s.replace(/\s+/g, ' ')
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

/** Builds timeline entries, merging consecutive streaming deltas of the same target. */
export function buildTimeline(events: readonly AGXEvent[], options: { collapseDeltas?: boolean } = {}): TimelineEntry[] {
  const collapse = options.collapseDeltas ?? true
  const out: TimelineEntry[] = []
  for (const e of events) {
    const last = out[out.length - 1]
    if (collapse && last && DELTAS.has(e.type) && last.type === e.type && targetOf(last.event) === targetOf(e)) {
      last.count++
      last.summary = truncate(`${(last.summary ?? '').replace(/…$/, '')}${(e.payload as { delta: string }).delta}`)
      continue
    }
    out.push({
      seq: e.seq,
      time: formatTime(e.timestamp),
      timestamp: e.timestamp,
      type: e.type,
      source: e.source,
      runId: e.runId,
      summary: summarizeEvent(e),
      count: 1,
      event: e,
    })
  }
  return out
}

function targetOf(e: AGXEvent): string | undefined {
  const p = e.payload as { messageId?: string; toolCallId?: string; reasoningId?: string }
  return p.messageId ?? p.toolCallId ?? p.reasoningId
}

/** Plain text timeline, as in the spec. */
export function formatTimeline(events: readonly AGXEvent[], options: { collapseDeltas?: boolean } = {}): string {
  return buildTimeline(events, options)
    .map((t) => {
      const head = `${t.time} ${t.type}${t.count > 1 ? ` ×${t.count}` : ''}`
      return t.summary ? `${head}\n          └── ${t.summary}` : head
    })
    .join('\n\n')
}

/* ------------------------------------------------------------------ */
/* Session tree                                                       */
/* ------------------------------------------------------------------ */

export interface TreeNode {
  label: string
  kind: 'session' | 'run' | 'message' | 'tool-call' | 'tool-result' | 'activity' | 'interrupt' | 'step'
  status?: string
  id?: string
  children: TreeNode[]
}

function runNode(n: RunTreeNode): TreeNode {
  const children: TreeNode[] = []
  for (const s of n.run.steps) children.push({ label: `Step ${s.name}`, kind: 'step', status: s.status, children: [] })
  for (const m of n.messages) {
    if (m.role === 'tool') {
      children.push({ label: `Tool Result ${m.toolCallId ?? ''}`.trim(), kind: 'tool-result', status: m.status, id: m.id, children: [] })
    } else {
      children.push({ label: `Message (${m.role})`, kind: 'message', status: m.status, id: m.id, children: [] })
    }
  }
  for (const t of n.toolCalls) children.push({ label: `Tool Call ${t.name}`, kind: 'tool-call', status: t.status, id: t.id, children: [] })
  for (const a of n.activities) children.push({ label: `Activity ${a.title ?? a.type}`, kind: 'activity', status: a.status, id: a.id, children: [] })
  for (const i of n.interrupts) children.push({ label: `Interrupt ${i.type}`, kind: 'interrupt', status: i.status, id: i.id, children: [] })
  for (const c of n.children) children.push(runNode(c))
  return { label: `Run ${n.run.id}`, kind: 'run', status: n.run.status, id: n.run.id, children }
}

export function buildStateTree(state: AgentState): TreeNode {
  const tree = buildSessionTree(state)
  return {
    label: `Session ${tree.session.id}`,
    kind: 'session',
    status: tree.session.status,
    id: tree.session.id,
    children: [
      ...tree.orphanMessages.map((m): TreeNode => ({ label: `Message (${m.role})`, kind: 'message', status: m.status, id: m.id, children: [] })),
      ...tree.runs.map(runNode),
    ],
  }
}

/** ASCII rendering of the session tree. */
export function formatStateTree(node: TreeNode, prefix = '', isLast = true, isRoot = true): string {
  const line = isRoot ? node.label : `${prefix}${isLast ? '└── ' : '├── '}${node.label}${node.status ? ` [${node.status}]` : ''}`
  const childPrefix = isRoot ? '' : `${prefix}${isLast ? '     ' : '│    '}`
  const lines = [isRoot && node.status ? `${line} [${node.status}]` : line]
  node.children.forEach((c, i) => lines.push(formatStateTree(c, childPrefix, i === node.children.length - 1, false)))
  return lines.join('\n')
}
