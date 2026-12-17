/**
 * The AGX reducer: (state, event) → state.
 *
 * Pure and deterministic given the same events — which is what makes replay,
 * snapshot testing and devtools time-travel possible (spec §30, §31).
 * Only containers that change get new references (structural sharing).
 */

import { createAGXError, ErrorCodes, type AGXError } from './errors'
import type { AGXEvent, InterruptInit, MessageInit, UIInit } from './events'
import {
  createInitialState,
  type ActivityState,
  type AgentState,
  type AgentStatus,
  type EntityOrder,
  type GenerativeUIState,
  type InterruptAction,
  type InterruptState,
  type MessageContent,
  type MessageState,
  type RunState,
  type SessionState,
  type ToolCallState,
} from './state'
import { applyPatch, JsonPatchError } from './utils/json-patch'
import { parsePartialJson, safeJsonParse } from './utils/partial-json'

export type Reducer = (state: AgentState, event: AGXEvent) => AgentState

/* ------------------------------------------------------------------ */
/* helpers                                                            */
/* ------------------------------------------------------------------ */

type Collections = 'runs' | 'messages' | 'toolCalls' | 'activities' | 'interrupts' | 'ui'
type EntityOf<C extends Collections> = AgentState[C][string]

function put<C extends Collections>(state: AgentState, coll: C, entity: EntityOf<C>): AgentState {
  const id = (entity as { id: string }).id
  const exists = id in state[coll]
  const next = { ...state, [coll]: { ...state[coll], [id]: entity } } as AgentState
  if (!exists) {
    const orderKey = coll as keyof EntityOrder
    next.order = { ...state.order, [orderKey]: [...state.order[orderKey], id] }
  }
  return next
}

function patch<C extends Collections>(
  state: AgentState,
  coll: C,
  id: string | undefined,
  fn: (e: EntityOf<C>) => EntityOf<C>,
): AgentState {
  if (!id) return state
  const cur = state[coll][id] as EntityOf<C> | undefined
  if (!cur) return state
  const next = fn(cur)
  if (next === cur) return state
  return { ...state, [coll]: { ...state[coll], [id]: next } } as AgentState
}

function remove<C extends Collections>(state: AgentState, coll: C, ids: string[]): AgentState {
  if (ids.length === 0) return state
  const set = new Set(ids)
  const rec = { ...state[coll] } as Record<string, unknown>
  for (const id of ids) delete rec[id]
  const orderKey = coll as keyof EntityOrder
  return {
    ...state,
    [coll]: rec,
    order: { ...state.order, [orderKey]: state.order[orderKey].filter((id) => !set.has(id)) },
  } as AgentState
}

function pushUnique(arr: string[], id: string): string[] {
  return arr.includes(id) ? arr : [...arr, id]
}

function linkToRun(state: AgentState, runId: string | undefined, key: 'messageIds' | 'toolCallIds' | 'activityIds' | 'interruptIds', id: string): AgentState {
  return patch(state, 'runs', runId, (run) => {
    const nextArr = pushUnique(run[key], id)
    return nextArr === run[key] ? run : { ...run, [key]: nextArr }
  })
}

function resolveRunId(state: AgentState, event: AGXEvent, explicit?: string): string | undefined {
  return explicit ?? event.runId ?? state.activeRunId
}

function lastAssistantMessageOfRun(state: AgentState, runId: string | undefined): MessageState | undefined {
  if (!runId) return undefined
  const run = state.runs[runId]
  if (!run) return undefined
  for (let i = run.messageIds.length - 1; i >= 0; i--) {
    const m = state.messages[run.messageIds[i]!]
    if (m && m.role === 'assistant') return m
    if (m && m.role === 'user') return undefined
  }
  return undefined
}

function completeReasoning(p: MessageContent, ts: number): MessageContent {
  return p.type === 'reasoning' && p.status === 'streaming' ? { ...p, status: 'completed', finishedAt: ts } : p
}

function toContent(content: string | MessageContent[]): MessageContent[] {
  if (typeof content === 'string') return content === '' ? [] : [{ type: 'text', text: content }]
  return content
}

function newMessage(
  id: string,
  role: MessageState['role'],
  ts: number,
  extra: Partial<MessageState> = {},
): MessageState {
  return {
    id,
    role,
    content: [],
    status: 'streaming',
    createdAt: ts,
    updatedAt: ts,
    ...extra,
  }
}

function addMessage(state: AgentState, msg: MessageState): AgentState {
  let s = put(state, 'messages', msg)
  if (msg.runId) s = linkToRun(s, msg.runId, 'messageIds', msg.id)
  return s
}

/** Ensures an assistant message exists to host tool calls / ui / reasoning. */
function ensureHostMessage(
  state: AgentState,
  runId: string | undefined,
  preferredId: string | undefined,
  fallbackId: string,
  ts: number,
): { state: AgentState; messageId: string } {
  if (preferredId) {
    if (state.messages[preferredId]) return { state, messageId: preferredId }
    return {
      state: addMessage(state, newMessage(preferredId, 'assistant', ts, { runId })),
      messageId: preferredId,
    }
  }
  const last = lastAssistantMessageOfRun(state, runId)
  if (last) return { state, messageId: last.id }
  return {
    state: addMessage(state, newMessage(fallbackId, 'assistant', ts, { runId })),
    messageId: fallbackId,
  }
}

function appendPart(state: AgentState, messageId: string, part: MessageContent, ts: number): AgentState {
  return patch(state, 'messages', messageId, (m) => {
    const exists = m.content.some(
      (p) =>
        (p.type === 'tool-call' && part.type === 'tool-call' && p.toolCallId === part.toolCallId) ||
        (p.type === 'ui' && part.type === 'ui' && p.uiId === part.uiId) ||
        (p.type === 'activity' && part.type === 'activity' && p.activityId === part.activityId),
    )
    if (exists) return m
    return { ...m, content: [...m.content, part], updatedAt: ts }
  })
}

function findReasoningMessage(state: AgentState, reasoningId: string): MessageState | undefined {
  const ids = state.order.messages
  for (let i = ids.length - 1; i >= 0; i--) {
    const m = state.messages[ids[i]!]
    if (m && m.content.some((p) => p.type === 'reasoning' && p.id === reasoningId)) return m
  }
  return undefined
}

const DEFAULT_ACTION_LABELS: Record<string, string> = {
  approve: 'Approve',
  approved: 'Approve',
  reject: 'Reject',
  rejected: 'Reject',
  submit: 'Submit',
  cancel: 'Cancel',
  confirm: 'Confirm',
  yes: 'Yes',
  no: 'No',
}

const DEFAULT_ACTION_VARIANTS: Record<string, InterruptAction['variant']> = {
  approve: 'primary',
  approved: 'primary',
  submit: 'primary',
  confirm: 'primary',
  yes: 'primary',
  reject: 'danger',
  rejected: 'danger',
}

export function normalizeInterruptActions(init: InterruptInit): InterruptAction[] {
  const raw = init.actions
  if (raw && raw.length > 0) {
    return raw.map((a) =>
      typeof a === 'string'
        ? {
            id: a,
            label: DEFAULT_ACTION_LABELS[a] ?? a.charAt(0).toUpperCase() + a.slice(1),
            variant: DEFAULT_ACTION_VARIANTS[a] ?? 'default',
          }
        : { variant: DEFAULT_ACTION_VARIANTS[a.id] ?? 'default', ...a },
    )
  }
  switch (init.type ?? 'approval') {
    case 'approval':
      return [
        { id: 'reject', label: 'Reject', variant: 'danger' },
        { id: 'approve', label: 'Approve', variant: 'primary' },
      ]
    case 'input':
    case 'form':
      return [
        { id: 'cancel', label: 'Cancel', variant: 'default' },
        { id: 'submit', label: 'Submit', variant: 'primary' },
      ]
    default:
      return [{ id: 'continue', label: 'Continue', variant: 'primary' }]
  }
}

/** Interprets an interrupt/approval resolution value. */
export function isApprovalResult(result: unknown): boolean | undefined {
  if (result === true || result === 'approve' || result === 'approved' || result === 'yes' || result === 'confirm') return true
  if (result === false || result === 'reject' || result === 'rejected' || result === 'no' || result === 'cancel') return false
  if (result && typeof result === 'object') {
    const r = result as { approved?: unknown; action?: unknown; decision?: unknown }
    if (typeof r.approved === 'boolean') return r.approved
    if (typeof r.action === 'string') return isApprovalResult(r.action)
    if (typeof r.decision === 'string') return isApprovalResult(r.decision)
  }
  return undefined
}

function parseResult(result: unknown): unknown {
  if (typeof result !== 'string') return result
  const t = result.trim()
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) return safeJsonParse(t)
  return result
}

export function stringifyResult(result: unknown): string {
  if (typeof result === 'string') return result
  if (result === undefined) return ''
  try {
    return JSON.stringify(result)
  } catch {
    return String(result)
  }
}

function messageFromInit(init: MessageInit, ts: number, status: MessageState['status'], prev?: MessageState): MessageState {
  let content = toContent(init.content)
  if (init.toolCalls?.length) {
    content = [...content, ...init.toolCalls.map((tc) => ({ type: 'tool-call' as const, toolCallId: tc.id }))]
  }
  if (prev) {
    // keep client-only parts (reasoning, ui, activities) the snapshot doesn't know about
    const extras = prev.content.filter(
      (p) => p.type === 'reasoning' || p.type === 'ui' || p.type === 'activity',
    )
    const known = new Set(content.map((p) => JSON.stringify(p)))
    content = [...extras.filter((p) => !known.has(JSON.stringify(p))), ...content]
  }
  return {
    id: init.id,
    role: init.role,
    content,
    status,
    runId: init.runId ?? prev?.runId,
    toolCallId: init.toolCallId,
    name: init.name,
    createdAt: init.createdAt ?? prev?.createdAt ?? ts,
    updatedAt: ts,
    metadata: init.metadata ?? prev?.metadata,
  }
}

function upsertToolCallsFromMessage(state: AgentState, init: MessageInit, ts: number): AgentState {
  let s = state
  for (const tc of init.toolCalls ?? []) {
    const prev = s.toolCalls[tc.id]
    const argumentsText =
      tc.argumentsText ?? (typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}))
    const args = tc.arguments !== undefined && typeof tc.arguments !== 'string' ? tc.arguments : safeJsonParse(argumentsText)
    s = put(s, 'toolCalls', {
      id: tc.id,
      name: tc.name,
      argumentsText,
      arguments: args,
      status: prev?.status ?? 'running',
      result: prev?.result,
      runId: prev?.runId ?? init.runId,
      messageId: init.id,
      origin: prev?.origin ?? 'agent',
      attempts: prev?.attempts ?? 0,
      approval: prev?.approval,
      error: prev?.error,
      startedAt: prev?.startedAt ?? ts,
      argsCompletedAt: prev?.argsCompletedAt ?? ts,
      finishedAt: prev?.finishedAt,
      metadata: prev?.metadata,
    })
    if (init.runId) s = linkToRun(s, init.runId, 'toolCallIds', tc.id)
  }
  return s
}

function applyToolResultToCall(state: AgentState, toolCallId: string | undefined, rawResult: unknown, ts: number): AgentState {
  return patch(state, 'toolCalls', toolCallId, (tc) => {
    const result = parseResult(rawResult)
    const keepStatus = tc.status === 'cancelled' || tc.approval === 'rejected'
    return {
      ...tc,
      result,
      status: keepStatus ? tc.status : 'completed',
      finishedAt: tc.finishedAt ?? ts,
      error: keepStatus ? tc.error : undefined,
    }
  })
}

/* ------------------------------------------------------------------ */
/* status derivation                                                  */
/* ------------------------------------------------------------------ */

const OPEN_TOOL_STATUSES = new Set<ToolCallState['status']>(['pending', 'running', 'interrupted'])

export function deriveStatus(state: AgentState): AgentStatus {
  const runIds = state.order.runs
  let anyRunning = false
  for (const id of runIds) {
    if (state.runs[id]?.status === 'running') {
      anyRunning = true
      break
    }
  }
  if (anyRunning) return 'running'

  for (const id of state.order.interrupts) {
    if (state.interrupts[id]?.status === 'pending') return 'waiting'
  }
  for (const id of state.order.toolCalls) {
    const tc = state.toolCalls[id]
    if (tc && tc.origin === 'client' && OPEN_TOOL_STATUSES.has(tc.status)) return 'waiting'
  }
  for (const id of state.order.runs) {
    if (state.runs[id]?.status === 'waiting') return 'waiting'
  }

  if (state.connection === 'error') return 'error'
  if (state.connection === 'connecting') return 'connecting'

  const lastRun = runIds.length ? state.runs[runIds[runIds.length - 1]!] : undefined
  if (lastRun) {
    if (lastRun.status === 'error') return 'error'
    if (lastRun.status === 'completed') return 'completed'
    if (lastRun.status === 'cancelled') return 'idle'
  }

  if (state.connection === 'disconnected') {
    return state.status === 'initializing' ? 'initializing' : 'disconnected'
  }
  return 'idle'
}

function deriveActiveRunId(state: AgentState): string | undefined {
  const ids = state.order.runs
  for (let i = ids.length - 1; i >= 0; i--) {
    const r = state.runs[ids[i]!]
    if (r && (r.status === 'running' || r.status === 'waiting')) return r.id
  }
  return undefined
}

function sessionStatusFor(status: AgentStatus): SessionState['status'] {
  switch (status) {
    case 'running':
    case 'waiting':
      return 'running'
    case 'completed':
      return 'completed'
    case 'error':
      return 'error'
    default:
      return 'idle'
  }
}

function finalize(prev: AgentState, next: AgentState, ts: number): AgentState {
  if (next === prev) return prev
  const activeRunId = deriveActiveRunId(next)
  const status = deriveStatus(next)
  const sessionStatus = sessionStatusFor(status)
  const session =
    next.session.status !== sessionStatus || next.session.updatedAt !== ts
      ? { ...next.session, status: sessionStatus, updatedAt: ts }
      : next.session
  return { ...next, activeRunId, status, session, version: prev.version + 1 }
}

/* ------------------------------------------------------------------ */
/* run lifecycle helpers                                              */
/* ------------------------------------------------------------------ */

function settleRun(
  state: AgentState,
  runId: string,
  outcome: 'completed' | 'error' | 'cancelled',
  ts: number,
): AgentState {
  const run = state.runs[runId]
  if (!run) return state
  let s = state
  const msgStatus: MessageState['status'] =
    outcome === 'completed' ? 'completed' : outcome === 'cancelled' ? 'cancelled' : 'error'

  for (const mid of run.messageIds) {
    s = patch(s, 'messages', mid, (m) => {
      if (m.status !== 'streaming' && m.status !== 'pending') return m
      const status: MessageState['status'] =
        outcome === 'error' && m.content.length > 0 ? 'completed' : msgStatus
      return {
        ...m,
        status,
        updatedAt: ts,
        content: m.content.map((p) =>
          completeReasoning(p, ts),
        ),
      }
    })
  }
  if (outcome !== 'completed') {
    for (const tid of run.toolCallIds) {
      s = patch(s, 'toolCalls', tid, (tc) => {
        if (!OPEN_TOOL_STATUSES.has(tc.status)) return tc
        // client tools keep running across the run boundary on success, but not on cancel/error
        return { ...tc, status: 'cancelled', finishedAt: ts }
      })
    }
    for (const iid of run.interruptIds) {
      s = patch(s, 'interrupts', iid, (it) =>
        it.status === 'pending' && it.origin === 'agent' && outcome === 'cancelled'
          ? { ...it, status: 'cancelled', resolvedAt: ts }
          : it,
      )
    }
  } else {
    // agent tool calls without a result stay "completed" once the run is done, unless awaiting a human
    for (const tid of run.toolCallIds) {
      s = patch(s, 'toolCalls', tid, (tc) =>
        tc.origin === 'agent' && (tc.status === 'pending' || tc.status === 'running')
          ? {
              ...tc,
              status: 'completed',
              finishedAt: ts,
              arguments: tc.arguments ?? (tc.argumentsText ? safeJsonParse(tc.argumentsText) : undefined),
            }
          : tc,
      )
    }
  }
  for (const aid of run.activityIds) {
    s = patch(s, 'activities', aid, (a) =>
      a.status === 'running'
        ? { ...a, status: outcome === 'completed' ? 'completed' : outcome, finishedAt: ts, updatedAt: ts }
        : a,
    )
  }
  const steps = run.steps.some((st) => st.status === 'running')
    ? run.steps.map((st) =>
        st.status === 'running'
          ? { ...st, status: outcome === 'completed' ? ('completed' as const) : ('error' as const), finishedAt: ts }
          : st,
      )
    : run.steps
  return patch(s, 'runs', runId, (r) => ({ ...r, steps }))
}

/* ------------------------------------------------------------------ */
/* reducer                                                            */
/* ------------------------------------------------------------------ */

export function agentReducer(state: AgentState, event: AGXEvent): AgentState {
  const next = reduce(state, event)
  return finalize(state, next, event.timestamp)
}

function reduce(state: AgentState, event: AGXEvent): AgentState {
  const ts = event.timestamp
  switch (event.type) {
    /* ------------------------------ session ------------------------------ */
    case 'SESSION_STARTED': {
      const p = event.payload
      return {
        ...state,
        session: {
          ...state.session,
          id: p.sessionId,
          threadId: p.threadId ?? state.session.threadId ?? p.sessionId,
          metadata: p.metadata ? { ...state.session.metadata, ...p.metadata } : state.session.metadata,
        },
      }
    }
    case 'SESSION_UPDATED': {
      const p = event.payload
      return {
        ...state,
        session: {
          ...state.session,
          title: p.title ?? state.session.title,
          metadata: p.metadata ? { ...state.session.metadata, ...p.metadata } : state.session.metadata,
        },
      }
    }
    case 'SESSION_RESET': {
      const p = event.payload
      const fresh = createInitialState({ sessionId: p.sessionId, threadId: p.threadId, metadata: p.metadata, now: ts })
      return { ...fresh, connection: state.connection, status: state.status === 'initializing' ? 'initializing' : 'idle' }
    }
    case 'SESSION_RESTORED':
      return { ...event.payload.state, connection: state.connection, version: state.version }

    case 'CONNECTION_CHANGED': {
      const p = event.payload
      let s: AgentState = { ...state, connection: p.status }
      if (p.error) s = { ...s, errors: [...s.errors, p.error] }
      return s
    }

    /* -------------------------------- runs ------------------------------- */
    case 'RUN_STARTED': {
      const p = event.payload
      const existing = state.runs[p.runId]
      if (existing) {
        return put(state, 'runs', { ...existing, status: 'running', finishedAt: undefined, error: undefined })
      }
      const run: RunState = {
        id: p.runId,
        threadId: p.threadId ?? state.session.threadId,
        parentRunId: p.parentRunId,
        status: 'running',
        startedAt: ts,
        messageIds: [],
        toolCallIds: [],
        activityIds: [],
        interruptIds: [],
        steps: [],
        input: p.input,
      }
      let s = put(state, 'runs', run)
      // adopt optimistic user messages sent right before this run
      const pending = state.order.messages.filter((id) => {
        const m = state.messages[id]
        return m && m.role === 'user' && !m.runId && m.status === 'pending'
      })
      for (const id of pending) {
        s = patch(s, 'messages', id, (m) => ({ ...m, runId: p.runId, status: 'completed' }))
        s = linkToRun(s, p.runId, 'messageIds', id)
      }
      return s
    }
    case 'RUN_FINISHED': {
      const p = event.payload
      if (!state.runs[p.runId]) return state
      let s = settleRun(state, p.runId, 'completed', ts)
      const hasPendingInterrupt = s.runs[p.runId]!.interruptIds.some(
        (id) => s.interrupts[id]?.status === 'pending',
      )
      s = patch(s, 'runs', p.runId, (r) => ({
        ...r,
        status: hasPendingInterrupt ? 'waiting' : 'completed',
        finishedAt: ts,
        result: p.result,
        metadata: p.usage !== undefined ? { ...r.metadata, usage: p.usage } : r.metadata,
      }))
      return s
    }
    case 'RUN_ERROR': {
      const p = event.payload
      const runId = resolveRunId(state, event, p.runId)
      const error: AGXError = { ...p.error, runId: p.error.runId ?? runId }
      let s: AgentState = { ...state, errors: [...state.errors, error] }
      if (runId && s.runs[runId]) {
        s = settleRun(s, runId, 'error', ts)
        s = patch(s, 'runs', runId, (r) => ({ ...r, status: 'error', error, finishedAt: ts }))
      }
      return s
    }
    case 'RUN_CANCELLED': {
      const p = event.payload
      if (!state.runs[p.runId]) return state
      const s = settleRun(state, p.runId, 'cancelled', ts)
      return patch(s, 'runs', p.runId, (r) => ({ ...r, status: 'cancelled', finishedAt: ts }))
    }
    case 'RUN_DISCARDED': {
      const run = state.runs[event.payload.runId]
      if (!run) return state
      let s = state
      // keep the user's input messages: only drop non-user messages of the run
      const msgIds = run.messageIds.filter((id) => state.messages[id]?.role !== 'user')
      s = remove(s, 'messages', msgIds)
      s = remove(s, 'toolCalls', run.toolCallIds)
      s = remove(s, 'activities', run.activityIds)
      s = remove(s, 'interrupts', run.interruptIds)
      s = remove(
        s,
        'ui',
        s.order.ui.filter((id) => s.ui[id]?.runId === run.id),
      )
      // user messages of the discarded run become "pending" again so the next run adopts them
      for (const id of run.messageIds) {
        s = patch(s, 'messages', id, (m) => (m.role === 'user' ? { ...m, runId: undefined, status: 'pending' } : m))
      }
      return remove(s, 'runs', [run.id])
    }
    case 'STEP_STARTED': {
      const p = event.payload
      return patch(state, 'runs', resolveRunId(state, event, p.runId), (r) => ({
        ...r,
        steps: [...r.steps, { name: p.name, status: 'running', startedAt: ts }],
      }))
    }
    case 'STEP_FINISHED': {
      const p = event.payload
      return patch(state, 'runs', resolveRunId(state, event, p.runId), (r) => {
        let idx = -1
        for (let i = r.steps.length - 1; i >= 0; i--) {
          if (r.steps[i]!.name === p.name && r.steps[i]!.status === 'running') {
            idx = i
            break
          }
        }
        if (idx === -1) {
          return {
            ...r,
            steps: [...r.steps, { name: p.name, status: p.error ? 'error' : 'completed', startedAt: ts, finishedAt: ts }],
          }
        }
        const steps = r.steps.slice()
        steps[idx] = { ...steps[idx]!, status: p.error ? 'error' : 'completed', finishedAt: ts }
        return { ...r, steps }
      })
    }

    /* ------------------------------ messages ----------------------------- */
    case 'MESSAGE_STARTED': {
      const p = event.payload
      const runId = resolveRunId(state, event)
      const existing = state.messages[p.messageId]
      if (existing) {
        return patch(state, 'messages', p.messageId, (m) => ({ ...m, status: 'streaming', updatedAt: ts }))
      }
      let s = state
      let inherited: MessageContent[] = []
      // merge a preceding reasoning-only holder message into this one
      const holder = lastAssistantMessageOfRun(state, runId)
      if (holder && holder.metadata?.agxReasoningHolder && holder.content.every((c) => c.type === 'reasoning')) {
        inherited = holder.content
        s = remove(s, 'messages', [holder.id])
        if (runId) {
          s = patch(s, 'runs', runId, (r) => ({ ...r, messageIds: r.messageIds.filter((id) => id !== holder.id) }))
        }
      }
      return addMessage(
        s,
        newMessage(p.messageId, p.role ?? 'assistant', ts, { runId, name: p.name, content: inherited }),
      )
    }
    case 'MESSAGE_CONTENT': {
      const p = event.payload
      if (!p.delta) return state
      let s = state
      if (!s.messages[p.messageId]) {
        s = addMessage(s, newMessage(p.messageId, 'assistant', ts, { runId: resolveRunId(state, event) }))
      }
      return patch(s, 'messages', p.messageId, (m) => {
        const content = m.content.slice()
        const last = content[content.length - 1]
        if (last && last.type === 'text') content[content.length - 1] = { type: 'text', text: last.text + p.delta }
        else content.push({ type: 'text', text: p.delta })
        return { ...m, content, status: m.status === 'pending' ? 'streaming' : m.status, updatedAt: ts }
      })
    }
    case 'MESSAGE_END': {
      return patch(state, 'messages', event.payload.messageId, (m) => ({
        ...m,
        status: 'completed',
        updatedAt: ts,
        content: m.content.map((p) =>
          completeReasoning(p, ts),
        ),
      }))
    }
    case 'MESSAGE_ADDED': {
      const p = event.payload
      const prev = state.messages[p.message.id]
      const runId = p.message.runId ?? (p.message.role === 'user' ? undefined : resolveRunId(state, event))
      const msg = messageFromInit({ ...p.message, runId }, ts, p.status ?? 'completed', prev)
      let s = addMessage(state, msg)
      s = upsertToolCallsFromMessage(s, { ...p.message, runId }, ts)
      if (msg.role === 'tool' && msg.toolCallId) {
        s = applyToolResultToCall(s, msg.toolCallId, typeof p.message.content === 'string' ? p.message.content : undefined, ts)
      }
      return s
    }
    case 'MESSAGE_UPDATED': {
      const p = event.payload
      return patch(state, 'messages', p.messageId, (m) => ({
        ...m,
        content: p.content ?? m.content,
        metadata: p.metadata ? { ...m.metadata, ...p.metadata } : m.metadata,
        updatedAt: ts,
      }))
    }
    case 'MESSAGE_REMOVED': {
      const id = event.payload.messageId
      const msg = state.messages[id]
      if (!msg) return state
      let s = remove(state, 'messages', [id])
      if (msg.runId) {
        s = patch(s, 'runs', msg.runId, (r) => ({ ...r, messageIds: r.messageIds.filter((x) => x !== id) }))
      }
      return s
    }
    case 'MESSAGES_SNAPSHOT': {
      const inits = event.payload.messages
      const messages: Record<string, MessageState> = {}
      const order: string[] = []
      let s = state
      for (const init of inits) {
        const prev = state.messages[init.id]
        const msg = messageFromInit(init, ts, 'completed', prev)
        messages[msg.id] = msg
        order.push(msg.id)
      }
      s = { ...s, messages, order: { ...s.order, messages: order } }
      for (const init of inits) {
        s = upsertToolCallsFromMessage(s, init, ts)
        if (init.role === 'tool' && init.toolCallId) {
          s = applyToolResultToCall(s, init.toolCallId, typeof init.content === 'string' ? init.content : undefined, ts)
        }
      }
      // drop dangling run → message links
      const known = new Set(order)
      for (const rid of s.order.runs) {
        s = patch(s, 'runs', rid, (r) => {
          const ids = r.messageIds.filter((id) => known.has(id))
          return ids.length === r.messageIds.length ? r : { ...r, messageIds: ids }
        })
      }
      return s
    }

    /* ------------------------------ reasoning ---------------------------- */
    case 'REASONING_STARTED': {
      const p = event.payload
      if (findReasoningMessage(state, p.reasoningId)) return state
      const runId = resolveRunId(state, event)
      let s = state
      let messageId = p.messageId
      if (!messageId) {
        const last = lastAssistantMessageOfRun(state, runId)
        if (last && last.status === 'streaming') messageId = last.id
      }
      if (!messageId || !s.messages[messageId]) {
        const id = messageId ?? `${p.reasoningId}_msg`
        s = addMessage(
          s,
          newMessage(id, 'assistant', ts, { runId, metadata: messageId ? undefined : { agxReasoningHolder: true } }),
        )
        messageId = id
      }
      return patch(s, 'messages', messageId, (m) => ({
        ...m,
        status: 'streaming',
        updatedAt: ts,
        content: [
          ...m.content,
          { type: 'reasoning', id: p.reasoningId, text: '', title: p.title, status: 'streaming', startedAt: ts },
        ],
      }))
    }
    case 'REASONING_CONTENT': {
      const p = event.payload
      let s = state
      let msg = findReasoningMessage(s, p.reasoningId)
      if (!msg) {
        s = reduce(s, { ...event, type: 'REASONING_STARTED', payload: { reasoningId: p.reasoningId } })
        msg = findReasoningMessage(s, p.reasoningId)
        if (!msg) return s
      }
      return patch(s, 'messages', msg.id, (m) => ({
        ...m,
        updatedAt: ts,
        content: m.content.map((c) =>
          c.type === 'reasoning' && c.id === p.reasoningId ? { ...c, text: c.text + p.delta } : c,
        ),
      }))
    }
    case 'REASONING_END': {
      const p = event.payload
      const msg = findReasoningMessage(state, p.reasoningId)
      if (!msg) return state
      return patch(state, 'messages', msg.id, (m) => ({
        ...m,
        updatedAt: ts,
        status: m.metadata?.agxReasoningHolder ? 'completed' : m.status,
        content: m.content.map((c): MessageContent =>
          c.type === 'reasoning' && c.id === p.reasoningId ? { ...c, status: 'completed', finishedAt: ts } : c,
        ),
      }))
    }

    /* ------------------------------ tool calls --------------------------- */
    case 'TOOL_CALL_STARTED': {
      const p = event.payload
      const runId = resolveRunId(state, event)
      const prev = state.toolCalls[p.toolCallId]
      const host = ensureHostMessage(state, runId, p.messageId, `${p.toolCallId}_msg`, ts)
      let s = host.state
      s = put(s, 'toolCalls', {
        id: p.toolCallId,
        name: p.name,
        argumentsText: prev?.argumentsText ?? '',
        arguments: prev?.arguments,
        status: 'pending',
        runId,
        messageId: host.messageId,
        origin: p.origin ?? prev?.origin ?? 'agent',
        attempts: prev?.attempts ?? 0,
        startedAt: prev?.startedAt ?? ts,
      })
      s = linkToRun(s, runId, 'toolCallIds', p.toolCallId)
      return appendPart(s, host.messageId, { type: 'tool-call', toolCallId: p.toolCallId }, ts)
    }
    case 'TOOL_CALL_ARGS': {
      const p = event.payload
      return patch(state, 'toolCalls', p.toolCallId, (tc) => {
        const argumentsText = tc.argumentsText + p.delta
        const parsed = parsePartialJson(argumentsText)
        return { ...tc, argumentsText, arguments: parsed ?? tc.arguments }
      })
    }
    case 'TOOL_CALL_END': {
      const p = event.payload
      return patch(state, 'toolCalls', p.toolCallId, (tc) => ({
        ...tc,
        arguments: p.arguments ?? (tc.argumentsText ? safeJsonParse(tc.argumentsText) : tc.arguments ?? {}),
        argumentsText: tc.argumentsText || (p.arguments !== undefined ? JSON.stringify(p.arguments) : ''),
        status: tc.status === 'pending' ? 'running' : tc.status,
        argsCompletedAt: ts,
      }))
    }
    case 'TOOL_CALL_EXECUTING': {
      return patch(state, 'toolCalls', event.payload.toolCallId, (tc) => ({
        ...tc,
        status: 'running',
        attempts: tc.attempts + 1,
        error: undefined,
        result: undefined,
        finishedAt: undefined,
      }))
    }
    case 'TOOL_CALL_RESULT': {
      const p = event.payload
      const tc = state.toolCalls[p.toolCallId]
      let s = applyToolResultToCall(state, p.toolCallId, p.result, ts)
      const messageId = p.messageId ?? `${p.toolCallId}_result`
      const runId = tc?.runId ?? resolveRunId(state, event)
      const prev = s.messages[messageId]
      const msg: MessageState = {
        id: messageId,
        role: 'tool',
        toolCallId: p.toolCallId,
        name: tc?.name,
        content: [{ type: 'text', text: stringifyResult(p.result) }],
        status: 'completed',
        runId: prev?.runId ?? runId,
        createdAt: prev?.createdAt ?? ts,
        updatedAt: ts,
      }
      s = addMessage(s, msg)
      return s
    }
    case 'TOOL_CALL_ERROR': {
      const p = event.payload
      return patch(state, 'toolCalls', p.toolCallId, (tc) => ({
        ...tc,
        status: 'error',
        error: p.error,
        finishedAt: ts,
      }))
    }
    case 'TOOL_CALL_CANCELLED': {
      return patch(state, 'toolCalls', event.payload.toolCallId, (tc) =>
        tc.status === 'completed' || tc.status === 'error' || tc.status === 'cancelled'
          ? tc
          : { ...tc, status: 'cancelled', finishedAt: ts, error: event.payload.reason ? { message: event.payload.reason, code: 'CANCELLED' } : tc.error },
      )
    }
    case 'TOOL_CALL_APPROVAL': {
      const p = event.payload
      return patch(state, 'toolCalls', p.toolCallId, (tc) => ({
        ...tc,
        approval: p.approval,
        status:
          p.approval === 'pending'
            ? 'interrupted'
            : p.approval === 'approved'
              ? 'running'
              : 'cancelled',
        error: p.approval === 'rejected' ? { message: 'Rejected by user', code: 'REJECTED' } : tc.error,
        finishedAt: p.approval === 'rejected' ? ts : tc.finishedAt,
      }))
    }

    /* ------------------------------ activities --------------------------- */
    case 'ACTIVITY_STARTED': {
      const p = event.payload
      const runId = resolveRunId(state, event)
      const prev = state.activities[p.activityId]
      const activity: ActivityState = {
        id: p.activityId,
        type: p.activityType,
        title: p.title ?? prev?.title,
        status: 'running',
        progress: p.progress ?? prev?.progress,
        content: p.content ?? prev?.content ?? {},
        runId: prev?.runId ?? runId,
        messageId: p.messageId ?? prev?.messageId,
        startedAt: prev?.startedAt ?? ts,
        updatedAt: ts,
      }
      let s = put(state, 'activities', activity)
      s = linkToRun(s, activity.runId, 'activityIds', activity.id)
      if (prev) return s
      // render the activity inline: in its declared message, else in the run's current assistant message
      if (p.messageId && s.messages[p.messageId]) {
        s = appendPart(s, p.messageId, { type: 'activity', activityId: p.activityId }, ts)
      } else if (activity.runId) {
        const host = ensureHostMessage(s, activity.runId, undefined, `${p.activityId}_msg`, ts)
        s = appendPart(host.state, host.messageId, { type: 'activity', activityId: p.activityId }, ts)
        s = patch(s, 'activities', p.activityId, (a) => ({ ...a, messageId: host.messageId }))
      }
      return s
    }
    case 'ACTIVITY_UPDATED': {
      const p = event.payload
      let s = state
      if (!s.activities[p.activityId]) {
        s = reduce(s, {
          ...event,
          type: 'ACTIVITY_STARTED',
          payload: { activityId: p.activityId, activityType: p.activityType ?? 'activity', title: p.title },
        })
      }
      try {
        return patch(s, 'activities', p.activityId, (a) => {
          let content = a.content
          if (p.content) content = p.replace ? p.content : { ...content, ...p.content }
          if (p.patch?.length) content = applyPatch(content, p.patch)
          return {
            ...a,
            type: p.activityType ?? a.type,
            title: p.title ?? a.title,
            progress: p.progress ?? a.progress,
            content,
            updatedAt: ts,
          }
        })
      } catch (e) {
        return pushError(s, e, ts)
      }
    }
    case 'ACTIVITY_END': {
      const p = event.payload
      return patch(state, 'activities', p.activityId, (a) => ({
        ...a,
        status: p.status ?? 'completed',
        progress: (p.status ?? 'completed') === 'completed' && a.progress !== undefined ? 1 : a.progress,
        finishedAt: ts,
        updatedAt: ts,
      }))
    }

    /* ------------------------------ interrupts --------------------------- */
    case 'INTERRUPT_REQUESTED': {
      const init = event.payload.interrupt
      const runId = resolveRunId(state, event)
      const prev = state.interrupts[init.id]
      const interrupt: InterruptState = {
        id: init.id,
        type: init.type ?? 'approval',
        message: init.message ?? '',
        title: init.title,
        actions: normalizeInterruptActions(init),
        schema: init.schema,
        payload: init.payload,
        runId: prev?.runId ?? runId,
        toolCallId: init.toolCallId,
        origin: init.origin ?? 'agent',
        status: 'pending',
        createdAt: prev?.createdAt ?? ts,
      }
      let s = put(state, 'interrupts', interrupt)
      s = linkToRun(s, interrupt.runId, 'interruptIds', interrupt.id)
      if (init.toolCallId) {
        s = patch(s, 'toolCalls', init.toolCallId, (tc) => ({ ...tc, status: 'interrupted', approval: 'pending' }))
      }
      return s
    }
    case 'INTERRUPT_RESOLVED': {
      const p = event.payload
      const it = state.interrupts[p.interruptId]
      if (!it) return state
      let s = patch(state, 'interrupts', p.interruptId, (i) => ({
        ...i,
        status: 'resolved',
        result: p.result,
        resolvedAt: ts,
      }))
      if (it.toolCallId) {
        const approved = isApprovalResult(p.result)
        s = patch(s, 'toolCalls', it.toolCallId, (tc) => {
          if (approved === false) {
            return { ...tc, approval: 'rejected', status: 'cancelled', finishedAt: ts, error: { message: 'Rejected by user', code: 'REJECTED' } }
          }
          return { ...tc, approval: 'approved', status: tc.status === 'interrupted' ? 'running' : tc.status }
        })
      }
      // a run that was only waiting on this interrupt is now complete
      if (it.runId) {
        s = patch(s, 'runs', it.runId, (r) => {
          if (r.status !== 'waiting') return r
          const stillPending = r.interruptIds.some((id) => s.interrupts[id]?.status === 'pending')
          return stillPending ? r : { ...r, status: 'completed' }
        })
      }
      // close generative UI bound to the interrupt
      for (const uid of s.order.ui) {
        s = patch(s, 'ui', uid, (u) =>
          u.interruptId === p.interruptId && u.status === 'active'
            ? { ...u, status: 'submitted', submittedAt: ts, updatedAt: ts }
            : u,
        )
      }
      return s
    }
    case 'INTERRUPT_CANCELLED': {
      const p = event.payload
      const it = state.interrupts[p.interruptId]
      if (!it) return state
      let s = patch(state, 'interrupts', p.interruptId, (i) => ({ ...i, status: 'cancelled', resolvedAt: ts }))
      if (it.runId) {
        s = patch(s, 'runs', it.runId, (r) => {
          if (r.status !== 'waiting') return r
          const stillPending = r.interruptIds.some((id) => s.interrupts[id]?.status === 'pending')
          return stillPending ? r : { ...r, status: 'completed' }
        })
      }
      return s
    }

    /* ---------------------------- generative ui -------------------------- */
    case 'UI_RENDER': {
      const init: UIInit = event.payload.ui
      const runId = resolveRunId(state, event)
      const prev = state.ui[init.id]
      let s = state
      let messageId = init.messageId
      if (!init.toolCallId && !init.interruptId) {
        const host = ensureHostMessage(s, runId, init.messageId, `${init.id}_msg`, ts)
        s = host.state
        messageId = host.messageId
      } else if (init.toolCallId) {
        messageId = s.toolCalls[init.toolCallId]?.messageId ?? messageId
      }
      const ui: GenerativeUIState = {
        id: init.id,
        type: init.type,
        schema: init.schema ?? prev?.schema,
        props: init.props ?? prev?.props ?? {},
        value: init.value ?? prev?.value,
        status: 'active',
        runId: prev?.runId ?? runId,
        messageId,
        toolCallId: init.toolCallId,
        interruptId: init.interruptId,
        createdAt: prev?.createdAt ?? ts,
        updatedAt: ts,
      }
      s = put(s, 'ui', ui)
      if (messageId && !init.toolCallId && !init.interruptId) s = appendPart(s, messageId, { type: 'ui', uiId: init.id }, ts)
      return s
    }
    case 'UI_UPDATED': {
      const p = event.payload
      return patch(state, 'ui', p.uiId, (u) => ({
        ...u,
        props: p.props ? { ...u.props, ...p.props } : u.props,
        value: 'value' in p ? p.value : u.value,
        schema: p.schema ?? u.schema,
        updatedAt: ts,
      }))
    }
    case 'UI_SUBMITTED': {
      const p = event.payload
      return patch(state, 'ui', p.uiId, (u) => ({
        ...u,
        value: p.value,
        status: 'submitted',
        submittedAt: ts,
        updatedAt: ts,
      }))
    }
    case 'UI_CANCELLED':
      return patch(state, 'ui', event.payload.uiId, (u) => ({ ...u, status: 'cancelled', updatedAt: ts }))
    case 'UI_REMOVED': {
      const id = event.payload.uiId
      if (!state.ui[id]) return state
      let s = remove(state, 'ui', [id])
      for (const mid of s.order.messages) {
        s = patch(s, 'messages', mid, (m) =>
          m.content.some((c) => c.type === 'ui' && c.uiId === id)
            ? { ...m, content: m.content.filter((c) => !(c.type === 'ui' && c.uiId === id)) }
            : m,
        )
      }
      return s
    }

    /* ----------------------------- shared state -------------------------- */
    case 'STATE_SNAPSHOT':
      return { ...state, sharedState: event.payload.state }
    case 'STATE_DELTA': {
      try {
        return { ...state, sharedState: applyPatch(state.sharedState, event.payload.patch) }
      } catch (e) {
        return pushError(state, e, ts)
      }
    }

    /* -------------------------------- errors ----------------------------- */
    case 'ERROR':
      return { ...state, errors: [...state.errors, event.payload.error] }
    case 'ERROR_DISMISSED': {
      const id = event.payload.errorId
      if (!id) return state.errors.length ? { ...state, errors: [] } : state
      return { ...state, errors: state.errors.filter((e) => e.id !== id) }
    }

    case 'CUSTOM':
    case 'RAW':
      return state

    default: {
      const _exhaustive: never = event
      void _exhaustive
      return state
    }
  }
}

function pushError(state: AgentState, e: unknown, ts: number): AgentState {
  const error = createAGXError({
    code: e instanceof JsonPatchError ? ErrorCodes.PROTOCOL : ErrorCodes.UNKNOWN,
    message: e instanceof Error ? e.message : String(e),
    source: 'protocol',
    recoverable: false,
    cause: e,
    timestamp: ts,
  })
  return { ...state, errors: [...state.errors, error] }
}

/** Convenience typed guard used by middleware authors. */
export function isEventType<T extends AGXEvent['type']>(event: AGXEvent, type: T): event is Extract<AGXEvent, { type: T }> {
  return event.type === type
}
