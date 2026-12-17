/**
 * The AGX Agent: event processing + state + commands + middleware + client tools.
 *
 *   adapter events ──► middleware ──► reducer ──► store ──► subscribers (renderers)
 *   UI commands    ──► middleware ──► handlers ──► adapter
 */

import type { AdapterInput, AgentProtocolAdapter, ContextItem, ResumeRequest, RunRequest, ToolDefinition } from './adapter'
import type { AGXCommand, AGXCommandOf } from './commands'
import { createAGXError, ErrorCodes, toAGXError, type AGXError } from './errors'
import { normalizeEvent, type AGXEvent, type AGXEventInit, type AGXEventOf, type AGXEventType } from './events'
import {
  composeCommandChain,
  composeEventChain,
  resolveMiddleware,
  type AgentMiddleware,
  type MiddlewareAPI,
  type MiddlewareInput,
} from './middleware'
import { agentReducer, isApprovalResult, type Reducer } from './reducer'
import { selectMessages } from './selectors'
import { createInitialState, type AgentState, type MessageContent } from './state'
import { createStore, subscribeSelector, type NotifyScheduler, type StateListener, type Store } from './store'
import type { ClientTool, ToolRenderSpec } from './tools'
import { Emitter } from './utils/emitter'
import { generateId } from './utils/id'

export interface Logger {
  debug(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

export interface CreateAgentOptions {
  adapter?: AgentProtocolAdapter
  sessionId?: string
  threadId?: string
  sessionMetadata?: Record<string, unknown>
  /** Initial state (e.g. server-rendered or restored). */
  initialState?: AgentState
  /** Initial shared agent state. */
  sharedState?: unknown
  /** Client-side tools the agent may call. */
  tools?: ClientTool[]
  /** Context items sent with every run. */
  context?: ContextItem[]
  /** Extra props forwarded to the protocol with every run. */
  forwardedProps?: Record<string, unknown>
  middleware?: MiddlewareInput[]
  /** Wrap / replace the reducer (e.g. to handle CUSTOM events). */
  reducer?: (base: Reducer) => Reducer
  /** Notification scheduling, see {@link NotifyScheduler}. Default 'sync'. */
  notify?: NotifyScheduler
  /** Max number of events kept in the event log (default 10 000, 0 = unlimited). */
  eventLogLimit?: number
  /** Connect when the first command needs the adapter (default true). */
  autoConnect?: boolean
  /** Continue the run automatically after client tools finish (default true). */
  autoContinue?: boolean
  logger?: Logger
}

const silentLogger: Logger = { debug() {}, warn() {}, error() {} }

type EventListener = (event: AGXEvent, state: AgentState) => void
type CommandListener = (command: AGXCommand) => void

export interface AgentStore {
  getState(): AgentState
  subscribe(listener: StateListener<AgentState>): () => void
  dispatch(command: AGXCommand): Promise<void>
}

export class Agent implements AgentStore {
  readonly id = generateId('agent')
  readonly adapter?: AgentProtocolAdapter

  private readonly store: Store<AgentState>
  private reducer: Reducer
  private readonly logger: Logger
  private readonly eventLogLimit: number
  private readonly autoConnect: boolean
  private readonly autoContinue: boolean

  private eventLog: AGXEvent[] = []
  private seq = 0
  private queue: AGXEvent[] = []
  private processing = false

  private middleware: AgentMiddleware[] = []
  private middlewareTeardowns = new Map<AgentMiddleware, () => void>()
  private eventChain!: (event: AGXEvent) => void
  private commandChain!: (command: AGXCommand) => Promise<void>
  private readonly api: MiddlewareAPI

  private readonly eventListeners = new Emitter<[AGXEvent, AgentState]>()
  private readonly commandListeners = new Emitter<[AGXCommand]>()
  private readonly errorListeners = new Emitter<[AGXError]>()

  private readonly tools = new Map<string, ClientTool>()
  private context: ContextItem[]
  private forwardedProps?: Record<string, unknown>

  private adapterUnsubscribe?: () => void
  private connectPromise?: Promise<void>
  private readonly toolControllers = new Map<string, AbortController>()
  private readonly continuedRuns = new Set<string>()
  private readonly inflightRuns = new Map<string, Promise<void>>()
  private destroyed = false

  constructor(options: CreateAgentOptions = {}) {
    this.adapter = options.adapter
    this.logger = options.logger ?? silentLogger
    this.eventLogLimit = options.eventLogLimit ?? 10_000
    this.autoConnect = options.autoConnect ?? true
    this.autoContinue = options.autoContinue ?? true
    this.context = options.context ?? []
    this.forwardedProps = options.forwardedProps
    this.reducer = options.reducer ? options.reducer(agentReducer) : agentReducer

    const sessionId = options.sessionId ?? generateId('session')
    const initial =
      options.initialState ??
      createInitialState({
        sessionId,
        threadId: options.threadId,
        metadata: options.sessionMetadata,
        sharedState: options.sharedState,
      })
    this.store = createStore(initial, options.notify ?? 'sync')

    for (const tool of options.tools ?? []) this.tools.set(tool.name, tool)

    this.api = {
      getState: () => this.getState(),
      dispatch: (c) => this.dispatch(c),
      receive: (e) => this.receive(e),
      getEventLog: () => this.eventLog,
    }
    this.rebuildChains()
    for (const mw of options.middleware ?? []) this.use(mw)

    if (this.adapter) {
      this.adapterUnsubscribe = this.adapter.subscribe((event) => this.receive(event))
    }
  }

  /* ================================================================== */
  /* Store API                                                          */
  /* ================================================================== */

  getState(): AgentState {
    return this.store.getState()
  }

  subscribe(listener: StateListener<AgentState>): () => void {
    return this.store.subscribe(listener)
  }

  /** Subscribe to a derived value; fires only when it changes. */
  select<T>(
    selector: (state: AgentState) => T,
    listener: (value: T, prev: T) => void,
    options: { equals?: (a: T, b: T) => boolean; fireImmediately?: boolean } = {},
  ): () => void {
    return subscribeSelector(this.store, selector, listener, options.equals, options)
  }

  /** Listen to every processed event (after it has been reduced). */
  onEvent(listener: EventListener): () => void {
    return this.eventListeners.on(listener)
  }

  /** Listen to a specific event type. */
  on<T extends AGXEventType>(type: T, listener: (event: AGXEventOf<T>, state: AgentState) => void): () => void {
    return this.eventListeners.on((event, state) => {
      if (event.type === type) listener(event as AGXEventOf<T>, state)
    })
  }

  onCommand(listener: CommandListener): () => void {
    return this.commandListeners.on(listener)
  }

  onError(listener: (error: AGXError) => void): () => void {
    return this.errorListeners.on(listener)
  }

  /** Flush batched notifications (only relevant with a non-sync scheduler). */
  flush(): void {
    this.store.flush()
  }

  /* ================================================================== */
  /* Event processing                                                   */
  /* ================================================================== */

  /**
   * Feed events into AGX. Adapters call this; tests and fixtures can too.
   * Re-entrant calls are queued and processed in order.
   */
  receive(input: AGXEventInit | AGXEvent | Array<AGXEventInit | AGXEvent>): void {
    if (this.destroyed) return
    const list = Array.isArray(input) ? input : [input]
    for (const e of list) {
      this.queue.push(normalizeEvent(e as AGXEventInit, { sessionId: this.getState().session.id }))
    }
    if (this.processing) return
    this.processing = true
    try {
      while (this.queue.length) {
        const event = this.queue.shift()!
        try {
          this.eventChain(event)
        } catch (e) {
          const error = toAGXError(e, { code: ErrorCodes.MIDDLEWARE, source: 'ui', recoverable: false })
          this.logger.error('[agx] event processing failed', e)
          this.reportError(error)
        }
      }
    } finally {
      this.processing = false
    }
  }

  private applyEvent = (input: AGXEvent): void => {
    const event = this.preprocess(input)
    event.seq = ++this.seq
    const prev = this.store.getState()
    const next = this.reducer(prev, event)

    this.eventLog.push(event)
    if (this.eventLogLimit > 0 && this.eventLog.length > this.eventLogLimit) {
      this.eventLog.splice(0, this.eventLog.length - this.eventLogLimit)
    }

    this.store.setState(next)
    this.eventListeners.emit(event, next)

    if (next !== prev) {
      for (const mw of this.middleware) {
        if (!mw.onStateChange) continue
        try {
          mw.onStateChange(next, prev, event, this.api)
        } catch (e) {
          this.logger.error(`[agx] middleware ${mw.name ?? ''} onStateChange failed`, e)
        }
      }
    }

    if (event.type === 'RUN_ERROR' || event.type === 'ERROR') this.reportError(event.payload.error, false)

    this.runEffects(event, prev, next)
  }

  /** Tag client tool calls before they hit the reducer. */
  private preprocess(event: AGXEvent): AGXEvent {
    if (event.type === 'TOOL_CALL_STARTED' && !event.payload.origin && this.tools.has(event.payload.name)) {
      return { ...event, payload: { ...event.payload, origin: 'client' } }
    }
    return event
  }

  private reportError(error: AGXError, emitEvent = true): void {
    if (emitEvent) {
      this.receive({ type: 'ERROR', payload: { error }, source: 'system' })
      return
    }
    this.errorListeners.emit(error)
    for (const mw of this.middleware) {
      try {
        mw.onError?.(error, this.api)
      } catch {
        /* ignore */
      }
    }
  }

  /* ================================================================== */
  /* Side effects (client tools, HITL, continuation)                    */
  /* ================================================================== */

  private runEffects(event: AGXEvent, prev: AgentState, state: AgentState): void {
    switch (event.type) {
      case 'TOOL_CALL_END': {
        const tc = state.toolCalls[event.payload.toolCallId]
        if (tc && tc.origin === 'client' && prev.toolCalls[tc.id]?.argsCompletedAt === undefined) {
          this.handleClientToolCall(tc.id)
        }
        break
      }
      case 'INTERRUPT_RESOLVED': {
        const it = state.interrupts[event.payload.interruptId]
        if (it?.origin === 'client' && it.toolCallId) {
          const approved = isApprovalResult(event.payload.result) !== false
          if (approved) this.startClientTool(it.toolCallId)
          else this.rejectClientTool(it.toolCallId)
        }
        break
      }
      case 'INTERRUPT_CANCELLED': {
        const it = state.interrupts[event.payload.interruptId]
        if (it?.origin === 'client' && it.toolCallId) this.rejectClientTool(it.toolCallId)
        break
      }
      case 'TOOL_CALL_RESULT':
      case 'RUN_FINISHED': {
        const runId =
          event.type === 'RUN_FINISHED' ? event.payload.runId : state.toolCalls[event.payload.toolCallId]?.runId
        if (runId) this.maybeContinue(runId)
        break
      }
      default:
        break
    }
  }

  private handleClientToolCall(toolCallId: string): void {
    const tc = this.getState().toolCalls[toolCallId]
    if (!tc) return
    const tool = this.tools.get(tc.name)
    if (!tool) {
      this.receive({
        type: 'TOOL_CALL_ERROR',
        source: 'system',
        payload: { toolCallId, error: { message: `Unknown client tool "${tc.name}"`, code: ErrorCodes.TOOL_NOT_FOUND } },
      })
      return
    }
    const needsApproval =
      typeof tool.requiresApproval === 'function' ? tool.requiresApproval(tc.arguments) : !!tool.requiresApproval
    if (needsApproval) {
      const message =
        typeof tool.approvalMessage === 'function'
          ? tool.approvalMessage(tc.arguments)
          : tool.approvalMessage ?? `Allow the agent to run "${tool.name}"?`
      this.receive({
        type: 'INTERRUPT_REQUESTED',
        source: 'system',
        runId: tc.runId,
        payload: {
          interrupt: {
            id: `approval_${toolCallId}`,
            type: 'approval',
            title: tool.name,
            message,
            toolCallId,
            origin: 'client',
            payload: { arguments: tc.arguments },
          },
        },
      })
      return
    }
    this.startClientTool(toolCallId)
  }

  private startClientTool(toolCallId: string): void {
    const tc = this.getState().toolCalls[toolCallId]
    if (!tc) return
    const tool = this.tools.get(tc.name)
    if (!tool) return

    if (tool.render) {
      const spec: ToolRenderSpec = typeof tool.render === 'function' ? tool.render(tc.arguments) : tool.render
      const args = (tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {}) as Record<string, unknown>
      this.receive({
        type: 'UI_RENDER',
        source: 'system',
        runId: tc.runId,
        payload: {
          ui: {
            id: `ui_${toolCallId}`,
            type: spec.type,
            schema: spec.schema ?? (args.schema as unknown) ?? tool.parameters,
            props: { ...args, ...spec.props },
            toolCallId,
            messageId: tc.messageId,
          },
        },
      })
      return
    }
    if (tool.handler) void this.executeClientTool(toolCallId)
    // otherwise: wait for TOOL_RESULT
  }

  private rejectClientTool(toolCallId: string): void {
    this.receive({
      type: 'TOOL_CALL_RESULT',
      source: 'system',
      payload: { toolCallId, result: { rejected: true, message: 'The user rejected this tool call.' } },
    })
  }

  private async executeClientTool(toolCallId: string): Promise<void> {
    const tc = this.getState().toolCalls[toolCallId]
    const tool = tc && this.tools.get(tc.name)
    if (!tc || !tool?.handler) return

    this.toolControllers.get(toolCallId)?.abort()
    const controller = new AbortController()
    this.toolControllers.set(toolCallId, controller)
    this.receive({ type: 'TOOL_CALL_EXECUTING', source: 'system', payload: { toolCallId } })

    const progressId = `progress_${toolCallId}`
    let progressStarted = false
    const ctx = {
      toolCallId,
      signal: controller.signal,
      getState: () => this.getState(),
      toolCall: this.getState().toolCalls[toolCallId]!,
      reportProgress: (progress: number | undefined, message?: string) => {
        if (controller.signal.aborted) return
        if (!progressStarted) {
          progressStarted = true
          this.receive({
            type: 'ACTIVITY_STARTED',
            source: 'system',
            runId: tc.runId,
            payload: { activityId: progressId, activityType: 'tool-progress', title: tool.name, progress, content: { toolCallId, message } },
          })
        } else {
          this.receive({
            type: 'ACTIVITY_UPDATED',
            source: 'system',
            payload: { activityId: progressId, progress, content: { message } },
          })
        }
      },
    }

    try {
      const exec = Promise.resolve(tool.handler(tc.arguments, ctx))
      const abort = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => {
          const e = new Error('Tool call cancelled')
          e.name = 'AbortError'
          reject(e)
        }, { once: true })
      })
      const racers: Promise<unknown>[] = [exec, abort]
      if (tool.timeout) {
        racers.push(
          new Promise((_, reject) => setTimeout(() => reject(new Error(`Tool "${tool.name}" timed out after ${tool.timeout}ms`)), tool.timeout)),
        )
      }
      const result = await Promise.race(racers)
      if (controller.signal.aborted) return
      if (progressStarted) this.receive({ type: 'ACTIVITY_END', source: 'system', payload: { activityId: progressId } })
      this.receive({ type: 'TOOL_CALL_RESULT', source: 'system', payload: { toolCallId, result } })
    } catch (e) {
      if (progressStarted) {
        this.receive({ type: 'ACTIVITY_END', source: 'system', payload: { activityId: progressId, status: controller.signal.aborted ? 'cancelled' : 'error' } })
      }
      if (controller.signal.aborted || (e as Error)?.name === 'AbortError') return
      const err = toAGXError(e, { code: ErrorCodes.TOOL_FAILED, source: 'tool', toolCallId, runId: tc.runId })
      this.receive({
        type: 'TOOL_CALL_ERROR',
        source: 'system',
        payload: { toolCallId, error: { message: err.message, code: err.code } },
      })
    } finally {
      if (this.toolControllers.get(toolCallId) === controller) this.toolControllers.delete(toolCallId)
    }
  }

  /** After a run finished, continue it once every client tool call has a result. */
  private maybeContinue(runId: string): void {
    if (!this.autoContinue || this.continuedRuns.has(runId)) return
    const state = this.getState()
    const run = state.runs[runId]
    if (!run || (run.status !== 'completed' && run.status !== 'waiting')) return
    const clientCalls = run.toolCallIds.map((id) => state.toolCalls[id]).filter((tc) => tc && tc.origin === 'client')
    if (clientCalls.length === 0) return
    const allDone = clientCalls.every(
      (tc) => tc!.status === 'completed' || tc!.status === 'cancelled' || (tc!.status === 'error' && tc!.result !== undefined),
    )
    if (!allDone) return
    const followUp = clientCalls.some((tc) => this.tools.get(tc!.name)?.followUp !== false)
    if (!followUp) return
    const hasResults = clientCalls.some((tc) => tc!.result !== undefined)
    if (!hasResults) return
    this.continuedRuns.add(runId)
    // defer so the current event finishes processing first
    queueMicrotask(() => {
      void this.startRun({ parentRunId: runId })
    })
  }

  /* ================================================================== */
  /* Connection                                                         */
  /* ================================================================== */

  async connect(): Promise<void> {
    if (!this.adapter) {
      this.receive({ type: 'CONNECTION_CHANGED', source: 'system', payload: { status: 'connected' } })
      return
    }
    if (this.getState().connection === 'connected') return
    if (this.connectPromise) return this.connectPromise
    this.receive({ type: 'CONNECTION_CHANGED', source: 'system', payload: { status: 'connecting' } })
    this.connectPromise = this.adapter
      .connect()
      .then(() => {
        this.receive({ type: 'CONNECTION_CHANGED', source: 'system', payload: { status: 'connected' } })
      })
      .catch((e) => {
        const error = toAGXError(e, { code: ErrorCodes.NETWORK, source: 'network', recoverable: true })
        this.receive({ type: 'CONNECTION_CHANGED', source: 'system', payload: { status: 'error', error } })
        this.reportError(error, false)
        throw error
      })
      .finally(() => {
        this.connectPromise = undefined
      })
    return this.connectPromise
  }

  async disconnect(): Promise<void> {
    for (const c of this.toolControllers.values()) c.abort()
    const active = this.getState().activeRunId
    if (active && this.getState().runs[active]?.status === 'running') {
      await this.handleCommand({ type: 'RUN_CANCEL', runId: active, reason: 'disconnect' })
    }
    await this.adapter?.disconnect()
    this.receive({ type: 'CONNECTION_CHANGED', source: 'system', payload: { status: 'disconnected' } })
  }

  private async ensureConnected(): Promise<boolean> {
    if (this.getState().connection === 'connected') return true
    if (!this.autoConnect) {
      this.reportError(
        createAGXError({ code: ErrorCodes.NOT_CONNECTED, message: 'Agent is not connected', source: 'network', recoverable: true }),
      )
      return false
    }
    try {
      await this.connect()
      return true
    } catch {
      return false
    }
  }

  /* ================================================================== */
  /* Commands                                                           */
  /* ================================================================== */

  /**
   * Dispatch a command. Resolves when its immediate work is done (for
   * commands starting a run: when the run's stream ends). Never rejects;
   * failures surface as AGX errors in state.
   */
  async dispatch(command: AGXCommand): Promise<void> {
    if (this.destroyed) return
    this.commandListeners.emit(command)
    try {
      await this.commandChain(command)
    } catch (e) {
      this.logger.error('[agx] command failed', command, e)
      this.reportError(toAGXError(e, { code: ErrorCodes.INVALID_COMMAND, source: 'ui' }))
    }
  }

  private handleCommand = async (command: AGXCommand): Promise<void> => {
    switch (command.type) {
      case 'MESSAGE_SEND':
        return this.cmdMessageSend(command)
      case 'RUN_START':
        return this.startRun({ input: command.input })
      case 'RUN_CANCEL':
        return this.cmdRunCancel(command)
      case 'RUN_RETRY':
        return this.cmdRunRetry(command)
      case 'TOOL_CANCEL':
        return this.cmdToolCancel(command)
      case 'TOOL_RETRY':
        return this.cmdToolRetry(command)
      case 'TOOL_APPROVE':
      case 'TOOL_REJECT':
        return this.cmdToolDecision(command)
      case 'TOOL_RESULT': {
        const tc = this.getState().toolCalls[command.toolCallId]
        if (!tc) return this.warn('TOOL_RESULT for unknown tool call', command)
        this.toolControllers.get(command.toolCallId)?.abort()
        if (command.error) {
          this.receive({ type: 'TOOL_CALL_ERROR', source: 'user', payload: { toolCallId: tc.id, error: { message: command.error } } })
        }
        this.receive({ type: 'TOOL_CALL_RESULT', source: 'user', payload: { toolCallId: tc.id, result: command.result } })
        return
      }
      case 'INTERRUPT_RESOLVE':
        return this.cmdInterruptResolve(command)
      case 'INTERRUPT_CANCEL': {
        const it = this.getState().interrupts[command.interruptId]
        if (!it || it.status !== 'pending') return this.warn('INTERRUPT_CANCEL for unknown/settled interrupt', command)
        this.receive({ type: 'INTERRUPT_CANCELLED', source: 'user', payload: { interruptId: it.id } })
        return
      }
      case 'UI_UPDATE':
        this.receive({ type: 'UI_UPDATED', source: 'user', payload: { uiId: command.uiId, value: command.value } })
        return
      case 'UI_SUBMIT':
        return this.cmdUISubmit(command)
      case 'UI_CANCEL': {
        const ui = this.getState().ui[command.uiId]
        if (!ui) return this.warn('UI_CANCEL for unknown ui', command)
        this.receive({ type: 'UI_CANCELLED', source: 'user', payload: { uiId: ui.id } })
        if (ui.toolCallId) {
          this.receive({ type: 'TOOL_CALL_RESULT', source: 'user', payload: { toolCallId: ui.toolCallId, result: { cancelled: true } } })
        } else if (ui.interruptId) {
          await this.handleCommand({ type: 'INTERRUPT_CANCEL', interruptId: ui.interruptId })
        }
        return
      }
      case 'STATE_UPDATE':
        if (command.patch) this.receive({ type: 'STATE_DELTA', source: 'user', payload: { patch: command.patch } })
        else this.receive({ type: 'STATE_SNAPSHOT', source: 'user', payload: { state: command.state } })
        return
      case 'SESSION_RESET': {
        const state = this.getState()
        for (const id of state.order.runs) {
          if (state.runs[id]?.status === 'running') await this.cmdRunCancel({ type: 'RUN_CANCEL', runId: id, reason: 'session reset' })
        }
        for (const c of this.toolControllers.values()) c.abort()
        this.continuedRuns.clear()
        const sessionId = command.sessionId ?? generateId('session')
        this.receive({ type: 'SESSION_RESET', source: 'user', payload: { sessionId, metadata: command.metadata } })
        return
      }
      case 'SESSION_UPDATE':
        this.receive({ type: 'SESSION_UPDATED', source: 'user', payload: { title: command.title, metadata: command.metadata } })
        return
      case 'ERROR_DISMISS':
        this.receive({ type: 'ERROR_DISMISSED', source: 'user', payload: { errorId: command.errorId } })
        return
      case 'CONNECT':
        return this.connect().catch(() => undefined)
      case 'DISCONNECT':
        return this.disconnect()
      default: {
        const unknown = command as { type: string }
        this.warn(`Unknown command ${unknown.type}`, command)
      }
    }
  }

  private warn(message: string, detail?: unknown): void {
    this.logger.warn(`[agx] ${message}`, detail)
  }

  private async cmdMessageSend(command: AGXCommandOf<'MESSAGE_SEND'>): Promise<void> {
    const p = command.payload
    const content: MessageContent[] =
      typeof p.content === 'string' ? (p.content ? [{ type: 'text', text: p.content }] : []) : p.content
    if (content.length === 0) return this.warn('MESSAGE_SEND with empty content')
    const id = p.id ?? generateId('msg')
    this.receive({
      type: 'MESSAGE_ADDED',
      source: 'user',
      payload: { message: { id, role: p.role ?? 'user', content, metadata: p.metadata }, status: 'pending' },
    })
    if (p.run === false) return
    await this.startRun()
  }

  private async cmdRunCancel(command: AGXCommandOf<'RUN_CANCEL'>): Promise<void> {
    const state = this.getState()
    const runId = command.runId ?? state.activeRunId
    if (!runId || !state.runs[runId]) return this.warn('RUN_CANCEL: no active run')
    const run = state.runs[runId]!
    for (const tid of run.toolCallIds) this.toolControllers.get(tid)?.abort()
    this.continuedRuns.add(runId)
    if (run.status === 'running') {
      try {
        await this.adapter?.send({ type: 'cancel', runId, reason: command.reason })
      } catch (e) {
        this.logger.warn('[agx] adapter cancel failed', e)
      }
    }
    if (run.status === 'running' || run.status === 'waiting') {
      this.receive({ type: 'RUN_CANCELLED', source: 'user', runId, payload: { runId, reason: command.reason } })
    }
    // client tools / interrupts waiting after the run finished
    const s = this.getState()
    for (const tid of run.toolCallIds) {
      const tc = s.toolCalls[tid]
      if (tc && (tc.status === 'running' || tc.status === 'pending' || tc.status === 'interrupted')) {
        this.receive({ type: 'TOOL_CALL_CANCELLED', source: 'user', payload: { toolCallId: tid, reason: command.reason } })
      }
    }
    for (const iid of run.interruptIds) {
      if (this.getState().interrupts[iid]?.status === 'pending') {
        this.receive({ type: 'INTERRUPT_CANCELLED', source: 'user', payload: { interruptId: iid } })
      }
    }
  }

  private async cmdRunRetry(command: AGXCommandOf<'RUN_RETRY'>): Promise<void> {
    const state = this.getState()
    const runId = command.runId ?? state.order.runs[state.order.runs.length - 1]
    const run = runId ? state.runs[runId] : undefined
    if (!run) return this.warn('RUN_RETRY: no run to retry')
    if (run.status === 'running') await this.cmdRunCancel({ type: 'RUN_CANCEL', runId: run.id, reason: 'retry' })
    this.continuedRuns.delete(run.id)
    this.receive({ type: 'RUN_DISCARDED', source: 'user', payload: { runId: run.id } })
    await this.startRun({ input: run.input as Record<string, unknown> | undefined, parentRunId: run.parentRunId })
  }

  private async cmdToolCancel(command: AGXCommandOf<'TOOL_CANCEL'>): Promise<void> {
    const tc = this.getState().toolCalls[command.toolCallId]
    if (!tc) return this.warn('TOOL_CANCEL for unknown tool call', command)
    if (tc.origin === 'client') {
      this.toolControllers.get(tc.id)?.abort()
      const pending = Object.values(this.getState().interrupts).find((i) => i.toolCallId === tc.id && i.status === 'pending')
      if (pending) this.receive({ type: 'INTERRUPT_CANCELLED', source: 'user', payload: { interruptId: pending.id } })
      this.receive({ type: 'TOOL_CALL_CANCELLED', source: 'user', payload: { toolCallId: tc.id, reason: command.reason } })
      // tell the agent the tool was cancelled so the conversation can continue
      this.receive({
        type: 'TOOL_CALL_RESULT',
        source: 'user',
        payload: { toolCallId: tc.id, result: { cancelled: true, message: command.reason ?? 'The user cancelled this tool call.' } },
      })
      return
    }
    const run = tc.runId ? this.getState().runs[tc.runId] : undefined
    if (this.adapter?.capabilities?.toolCancel) {
      await this.adapter.send({ type: 'cancel', runId: tc.runId, toolCallId: tc.id, reason: command.reason })
      this.receive({ type: 'TOOL_CALL_CANCELLED', source: 'user', payload: { toolCallId: tc.id, reason: command.reason } })
    } else if (run && run.status === 'running') {
      this.receive({ type: 'TOOL_CALL_CANCELLED', source: 'user', payload: { toolCallId: tc.id, reason: command.reason } })
      await this.cmdRunCancel({ type: 'RUN_CANCEL', runId: run.id, reason: command.reason ?? 'tool cancelled' })
    } else {
      this.receive({ type: 'TOOL_CALL_CANCELLED', source: 'user', payload: { toolCallId: tc.id, reason: command.reason } })
    }
  }

  private async cmdToolRetry(command: AGXCommandOf<'TOOL_RETRY'>): Promise<void> {
    const tc = this.getState().toolCalls[command.toolCallId]
    if (!tc) return this.warn('TOOL_RETRY for unknown tool call', command)
    if (tc.origin === 'client' && this.tools.get(tc.name)?.handler) {
      if (tc.runId) this.continuedRuns.delete(tc.runId)
      await this.executeClientTool(tc.id)
      return
    }
    if (tc.runId) await this.cmdRunRetry({ type: 'RUN_RETRY', runId: tc.runId })
  }

  private async cmdToolDecision(command: AGXCommandOf<'TOOL_APPROVE'> | AGXCommandOf<'TOOL_REJECT'>): Promise<void> {
    const approve = command.type === 'TOOL_APPROVE'
    const state = this.getState()
    const tc = state.toolCalls[command.toolCallId]
    if (!tc) return this.warn(`${command.type} for unknown tool call`, command)
    const interrupt = state.order.interrupts
      .map((id) => state.interrupts[id]!)
      .find((i) => i.toolCallId === tc.id && i.status === 'pending')
    if (interrupt) {
      const result = approve
        ? 'approve'
        : command.type === 'TOOL_REJECT' && command.reason
          ? { action: 'reject', reason: command.reason }
          : 'reject'
      return this.cmdInterruptResolve({ type: 'INTERRUPT_RESOLVE', interruptId: interrupt.id, result })
    }
    this.receive({
      type: 'TOOL_CALL_APPROVAL',
      source: 'user',
      payload: { toolCallId: tc.id, approval: approve ? 'approved' : 'rejected' },
    })
    if (tc.origin === 'client') {
      if (approve) this.startClientTool(tc.id)
      else this.rejectClientTool(tc.id)
    }
  }

  private async cmdInterruptResolve(command: AGXCommandOf<'INTERRUPT_RESOLVE'>): Promise<void> {
    const it = this.getState().interrupts[command.interruptId]
    if (!it || it.status !== 'pending') return this.warn('INTERRUPT_RESOLVE for unknown/settled interrupt', command)
    this.receive({ type: 'INTERRUPT_RESOLVED', source: 'user', payload: { interruptId: it.id, result: command.result } })
    if (it.origin === 'agent') {
      await this.startRun({
        resume: { interruptId: it.id, result: command.result, payload: it.payload },
        parentRunId: it.runId,
      })
    }
  }

  private async cmdUISubmit(command: AGXCommandOf<'UI_SUBMIT'>): Promise<void> {
    const ui = this.getState().ui[command.uiId]
    if (!ui) return this.warn('UI_SUBMIT for unknown ui', command)
    this.receive({ type: 'UI_SUBMITTED', source: 'user', payload: { uiId: ui.id, value: command.value } })
    if (ui.toolCallId) {
      this.receive({ type: 'TOOL_CALL_RESULT', source: 'user', payload: { toolCallId: ui.toolCallId, result: command.value } })
      return
    }
    if (ui.interruptId) {
      return this.cmdInterruptResolve({ type: 'INTERRUPT_RESOLVE', interruptId: ui.interruptId, result: command.value })
    }
    await this.cmdMessageSend({
      type: 'MESSAGE_SEND',
      payload: {
        content: [
          { type: 'text', text: JSON.stringify(command.value) },
          { type: 'data', data: { uiId: ui.id, uiType: ui.type, value: command.value } },
        ],
        metadata: { uiSubmission: ui.id, hidden: true },
      },
    })
  }

  /* ================================================================== */
  /* Runs                                                               */
  /* ================================================================== */

  private async startRun(opts: { input?: Record<string, unknown>; resume?: ResumeRequest; parentRunId?: string } = {}): Promise<void> {
    if (!this.adapter) {
      this.reportError(
        createAGXError({ code: ErrorCodes.NOT_CONNECTED, message: 'No protocol adapter configured', source: 'protocol', recoverable: false }),
      )
      return
    }
    if (!(await this.ensureConnected())) return

    const state = this.getState()
    const runId = generateId('run')
    const request: RunRequest = {
      type: 'run',
      runId,
      threadId: state.session.threadId,
      parentRunId: opts.parentRunId,
      messages: selectMessages(state),
      toolCalls: state.toolCalls,
      state: state.sharedState,
      tools: this.getToolDefinitions(),
      context: this.context,
      forwardedProps: this.forwardedProps,
      resume: opts.resume,
      input: opts.input,
      snapshot: state,
    }
    this.receive({
      type: 'RUN_STARTED',
      source: 'system',
      runId,
      payload: { runId, threadId: request.threadId, parentRunId: opts.parentRunId, input: opts.input },
    })

    const promise = this.adapter
      .send(request)
      .then(() => {
        const run = this.getState().runs[runId]
        if (run?.status === 'running') {
          this.receive({ type: 'RUN_FINISHED', source: 'system', runId, payload: { runId } })
        }
      })
      .catch((e) => {
        const run = this.getState().runs[runId]
        if (run?.status === 'running') {
          const error = toAGXError(e, { code: ErrorCodes.NETWORK, source: 'network', recoverable: true, runId })
          if (error.code === ErrorCodes.ABORTED) {
            this.receive({ type: 'RUN_CANCELLED', source: 'system', runId, payload: { runId } })
          } else {
            this.receive({ type: 'RUN_ERROR', source: 'system', runId, payload: { runId, error } })
          }
        }
      })
      .finally(() => this.inflightRuns.delete(runId))
    this.inflightRuns.set(runId, promise)
    return promise
  }

  /** Send any raw adapter input (escape hatch). */
  async send(input: AdapterInput): Promise<void> {
    await this.adapter?.send(input)
  }

  /* ================================================================== */
  /* Tools / context                                                    */
  /* ================================================================== */

  registerTool(tool: ClientTool): () => void {
    this.tools.set(tool.name, tool)
    return () => {
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name)
    }
  }

  getTools(): ClientTool[] {
    return [...this.tools.values()]
  }

  getToolDefinitions(): ToolDefinition[] {
    return this.getTools().map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }))
  }

  /** Add a context item sent with every run; returns a remover. */
  addContext(item: ContextItem): () => void {
    this.context = [...this.context, item]
    return () => {
      this.context = this.context.filter((c) => c !== item)
    }
  }

  setForwardedProps(props: Record<string, unknown> | undefined): void {
    this.forwardedProps = props
  }

  /* ================================================================== */
  /* Middleware                                                         */
  /* ================================================================== */

  use(input: MiddlewareInput): () => void {
    const mw = resolveMiddleware(input, this.api)
    this.middleware = [...this.middleware, mw]
    this.rebuildChains()
    const teardown = mw.setup?.(this.api)
    if (teardown) this.middlewareTeardowns.set(mw, teardown)
    return () => {
      this.middleware = this.middleware.filter((m) => m !== mw)
      this.rebuildChains()
      this.middlewareTeardowns.get(mw)?.()
      this.middlewareTeardowns.delete(mw)
      mw.teardown?.()
    }
  }

  private rebuildChains(): void {
    this.eventChain = composeEventChain(this.middleware, this.api, this.applyEvent)
    this.commandChain = composeCommandChain(this.middleware, this.api, this.handleCommand)
  }

  /* ================================================================== */
  /* Convenience                                                        */
  /* ================================================================== */

  sendMessage(content: string | MessageContent[], extra: { metadata?: Record<string, unknown> } = {}): Promise<void> {
    return this.dispatch({ type: 'MESSAGE_SEND', payload: { content, ...extra } })
  }

  cancel(runId?: string): Promise<void> {
    return this.dispatch({ type: 'RUN_CANCEL', runId })
  }

  retry(runId?: string): Promise<void> {
    return this.dispatch({ type: 'RUN_RETRY', runId })
  }

  getEventLog(): readonly AGXEvent[] {
    return this.eventLog
  }

  clearEventLog(): void {
    this.eventLog = []
  }

  /** Replace the reducer at runtime (advanced). */
  replaceReducer(reducer: Reducer): void {
    this.reducer = reducer
  }

  /** Replace the whole state, e.g. after loading a persisted session. */
  restore(state: AgentState): void {
    this.receive({ type: 'SESSION_RESTORED', source: 'system', payload: { state } })
  }

  /** Resolves once `predicate(state)` is true. */
  waitFor(predicate: (state: AgentState) => boolean, timeoutMs = 30_000): Promise<AgentState> {
    return new Promise((resolve, reject) => {
      if (predicate(this.getState())) return resolve(this.getState())
      const timer = setTimeout(() => {
        unsub()
        reject(new Error('waitFor timed out'))
      }, timeoutMs)
      const unsub = this.subscribe((s) => {
        if (predicate(s)) {
          clearTimeout(timer)
          unsub()
          resolve(s)
        }
      })
    })
  }

  /** Resolves when no run is running and no network request is in flight. */
  async waitForIdle(timeoutMs = 30_000): Promise<AgentState> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      await Promise.all([...this.inflightRuns.values()])
      await new Promise((r) => setTimeout(r, 0))
      if (this.inflightRuns.size === 0 && this.getState().status !== 'running') return this.getState()
      if (Date.now() > deadline) throw new Error('waitForIdle timed out')
    }
  }

  destroy(): void {
    if (this.destroyed) return
    for (const c of this.toolControllers.values()) c.abort()
    this.adapterUnsubscribe?.()
    for (const mw of this.middleware) {
      this.middlewareTeardowns.get(mw)?.()
      mw.teardown?.()
    }
    this.middleware = []
    this.eventListeners.clear()
    this.commandListeners.clear()
    this.errorListeners.clear()
    this.destroyed = true
    void this.adapter?.disconnect().catch(() => undefined)
  }
}

export function createAgent(options: CreateAgentOptions = {}): Agent {
  return new Agent(options)
}
