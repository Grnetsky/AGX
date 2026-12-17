/**
 * Built-in middleware: logging, persistence, metrics/telemetry, error reporting.
 */

import type { AGXCommand } from './commands'
import type { AGXError } from './errors'
import type { AGXEvent } from './events'
import type { AgentMiddleware } from './middleware'
import type { AgentState } from './state'

/* ------------------------------------------------------------------ */
/* Logging                                                            */
/* ------------------------------------------------------------------ */

export interface LoggingOptions {
  logger?: Pick<Console, 'log'> & Partial<Pick<Console, 'groupCollapsed' | 'groupEnd'>>
  /** Skip high-frequency delta events (default true). */
  collapseDeltas?: boolean
  filter?: (event: AGXEvent) => boolean
  logCommands?: boolean
  logState?: boolean
}

const DELTA_EVENTS = new Set(['MESSAGE_CONTENT', 'TOOL_CALL_ARGS', 'REASONING_CONTENT'])

export function loggingMiddleware(options: LoggingOptions = {}): AgentMiddleware {
  const logger = options.logger ?? console
  const collapse = options.collapseDeltas ?? true
  const fmt = (ts: number) => new Date(ts).toISOString().slice(11, 23)
  return {
    name: 'logging',
    onEvent(event, next, api) {
      if ((collapse && DELTA_EVENTS.has(event.type)) || (options.filter && !options.filter(event))) return next(event)
      next(event)
      const label = `[agx] ${fmt(event.timestamp)} ${event.type}${event.runId ? ` (${event.runId})` : ''}`
      if (options.logState && logger.groupCollapsed && logger.groupEnd) {
        logger.groupCollapsed(label)
        logger.log('event', event)
        logger.log('state', api.getState())
        logger.groupEnd()
      } else {
        logger.log(label, event.payload)
      }
    },
    onCommand(command, next) {
      if (options.logCommands !== false) logger.log(`[agx] ⇢ ${command.type}`, command)
      return next(command)
    },
  }
}

/* ------------------------------------------------------------------ */
/* Persistence                                                        */
/* ------------------------------------------------------------------ */

export interface PersistenceStorage {
  getItem(key: string): string | null | undefined | Promise<string | null | undefined>
  setItem(key: string, value: string): void | Promise<void>
  removeItem?(key: string): void | Promise<void>
}

export interface PersistenceOptions {
  storage: PersistenceStorage
  key?: string | ((state: AgentState) => string)
  /** Debounce writes (ms, default 300). */
  debounce?: number
  /** Transform state before saving (e.g. strip large tool results). */
  serialize?: (state: AgentState) => unknown
  deserialize?: (data: unknown) => AgentState
  /** Called after state was restored. */
  onRestore?: (state: AgentState) => void
  version?: number
}

/**
 * Makes a restored state safe: nothing can still be streaming or running
 * after a reload.
 */
export function sanitizeRestoredState(state: AgentState): AgentState {
  const runs = { ...state.runs }
  for (const [id, r] of Object.entries(runs)) {
    if (r.status === 'running') runs[id] = { ...r, status: 'cancelled' }
  }
  const messages = { ...state.messages }
  for (const [id, m] of Object.entries(messages)) {
    if (m.status === 'streaming' || m.status === 'pending') {
      messages[id] = {
        ...m,
        status: m.role === 'user' ? 'completed' : 'cancelled',
        content: m.content.map((p) => (p.type === 'reasoning' && p.status === 'streaming' ? { ...p, status: 'completed' as const } : p)),
      }
    }
  }
  const toolCalls = { ...state.toolCalls }
  for (const [id, t] of Object.entries(toolCalls)) {
    if (t.status === 'pending' || t.status === 'running') toolCalls[id] = { ...t, status: 'cancelled' }
  }
  const activities = { ...state.activities }
  for (const [id, a] of Object.entries(activities)) {
    if (a.status === 'running') activities[id] = { ...a, status: 'cancelled' }
  }
  return {
    ...state,
    runs,
    messages,
    toolCalls,
    activities,
    connection: 'disconnected',
    status: 'idle',
    activeRunId: undefined,
  }
}

export function persistenceMiddleware(options: PersistenceOptions): AgentMiddleware {
  const version = options.version ?? 1
  const keyOf = (s: AgentState) =>
    typeof options.key === 'function' ? options.key(s) : options.key ?? `agx:session:${s.session.id}`
  let timer: ReturnType<typeof setTimeout> | undefined
  let restoring = true
  let latest: AgentState | undefined

  const save = async (state: AgentState) => {
    const data = options.serialize ? options.serialize(state) : state
    const errorsless = { ...(data as AgentState), errors: [] }
    try {
      await options.storage.setItem(keyOf(state), JSON.stringify({ v: version, state: errorsless }))
    } catch {
      /* storage full / unavailable — ignore */
    }
  }

  return {
    name: 'persistence',
    setup(api) {
      const key = keyOf(api.getState())
      void Promise.resolve(options.storage.getItem(key))
        .then((raw) => {
          if (!raw) return
          const parsed = JSON.parse(raw) as { v?: number; state?: unknown }
          if (parsed.v !== version || !parsed.state) return
          const restored = sanitizeRestoredState(
            options.deserialize ? options.deserialize(parsed.state) : (parsed.state as AgentState),
          )
          api.receive({ type: 'SESSION_RESTORED', source: 'system', payload: { state: restored } })
          options.onRestore?.(api.getState())
        })
        .catch(() => undefined)
        .finally(() => {
          restoring = false
        })
      return () => {
        if (timer) clearTimeout(timer)
        if (latest) void save(latest)
      }
    },
    onStateChange(state, _prev, event) {
      if (event.type === 'SESSION_RESTORED' || (restoring && event.type === 'CONNECTION_CHANGED')) return
      latest = state
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        void save(state)
      }, options.debounce ?? 300)
    },
  }
}

/** In-memory storage (tests, SSR). */
export function createMemoryStorage(): PersistenceStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
}

/* ------------------------------------------------------------------ */
/* Metrics / telemetry                                                */
/* ------------------------------------------------------------------ */

export type AgentMetric =
  | { type: 'run.duration'; runId: string; value: number; status: string }
  | { type: 'run.time_to_first_token'; runId: string; value: number }
  | { type: 'message.chars'; messageId: string; runId?: string; value: number }
  | { type: 'tool.duration'; toolCallId: string; name: string; value: number; status: string }
  | { type: 'interrupt.wait'; interruptId: string; value: number }
  | { type: 'error'; code: string; source: string }
  | { type: 'command'; command: AGXCommand['type'] }

export function metricsMiddleware(options: { onMetric: (metric: AgentMetric) => void }): AgentMiddleware {
  const runStart = new Map<string, number>()
  const firstToken = new Set<string>()
  const emit = (m: AgentMetric) => {
    try {
      options.onMetric(m)
    } catch {
      /* ignore */
    }
  }
  return {
    name: 'metrics',
    onCommand(command, next) {
      emit({ type: 'command', command: command.type })
      return next(command)
    },
    onStateChange(state, prev, event) {
      switch (event.type) {
        case 'RUN_STARTED':
          runStart.set(event.payload.runId, event.timestamp)
          break
        case 'MESSAGE_CONTENT':
        case 'REASONING_CONTENT':
        case 'TOOL_CALL_STARTED': {
          const runId = event.runId ?? state.activeRunId
          if (runId && !firstToken.has(runId) && runStart.has(runId)) {
            firstToken.add(runId)
            emit({ type: 'run.time_to_first_token', runId, value: event.timestamp - runStart.get(runId)! })
          }
          break
        }
        case 'MESSAGE_END': {
          const m = state.messages[event.payload.messageId]
          if (m) {
            const chars = m.content.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 0), 0)
            emit({ type: 'message.chars', messageId: m.id, runId: m.runId, value: chars })
          }
          break
        }
        case 'RUN_FINISHED':
        case 'RUN_ERROR':
        case 'RUN_CANCELLED': {
          const runId = 'runId' in event.payload && event.payload.runId ? event.payload.runId : event.runId
          if (runId && runStart.has(runId)) {
            emit({
              type: 'run.duration',
              runId,
              value: event.timestamp - runStart.get(runId)!,
              status: state.runs[runId]?.status ?? 'unknown',
            })
            runStart.delete(runId)
            firstToken.delete(runId)
          }
          break
        }
        case 'INTERRUPT_RESOLVED': {
          const it = state.interrupts[event.payload.interruptId]
          if (it) emit({ type: 'interrupt.wait', interruptId: it.id, value: event.timestamp - it.createdAt })
          break
        }
        default:
          break
      }
      // tool durations: detect transitions into a final state
      if (state.toolCalls !== prev.toolCalls) {
        for (const id of state.order.toolCalls) {
          const tc = state.toolCalls[id]!
          const before = prev.toolCalls[id]
          if (tc.finishedAt && before && !before.finishedAt) {
            emit({ type: 'tool.duration', toolCallId: id, name: tc.name, value: tc.finishedAt - tc.startedAt, status: tc.status })
          }
        }
      }
    },
    onError(error) {
      emit({ type: 'error', code: error.code, source: error.source })
    },
  }
}

/* ------------------------------------------------------------------ */
/* Error reporting                                                    */
/* ------------------------------------------------------------------ */

export function errorReportingMiddleware(options: {
  report: (error: AGXError, state: AgentState) => void
  /** Only report non recoverable errors (default false). */
  onlyFatal?: boolean
}): AgentMiddleware {
  return {
    name: 'error-reporting',
    onError(error, api) {
      if (options.onlyFatal && error.recoverable) return
      options.report(error, api.getState())
    },
  }
}

/* ------------------------------------------------------------------ */
/* Event filter / transform                                           */
/* ------------------------------------------------------------------ */

/** Drop or rewrite events before they hit the reducer. */
export function eventTransformMiddleware(transform: (event: AGXEvent) => AGXEvent | null | undefined): AgentMiddleware {
  return {
    name: 'event-transform',
    onEvent(event, next) {
      const out = transform(event)
      if (out) next(out)
    },
  }
}
