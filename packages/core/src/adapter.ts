/**
 * Protocol adapter contract (spec §9).
 *
 * An adapter turns a wire protocol (AG-UI, A2A, MCP, custom...) into AGX
 * events and turns AGX requests into protocol calls.
 *
 * Contract:
 *  - `send({ type: 'run' })` starts a run and resolves when the run's stream
 *    ends (rejects on transport failure).
 *  - events belonging to that run MUST carry `runId === request.runId`
 *    (adapters remap server-side ids when needed).
 *  - `send({ type: 'cancel' })` aborts the matching in-flight run.
 */

import type { AGXEvent, AGXEventInit } from './events'
import { normalizeEvent } from './events'
import type { AgentState, MessageState, ToolCallState } from './state'
import { Emitter } from './utils/emitter'

export interface ToolDefinition {
  name: string
  description?: string
  /** JSON schema for the arguments. */
  parameters?: Record<string, unknown>
}

export interface ContextItem {
  description: string
  value: string
}

export interface ResumeRequest {
  interruptId: string
  result: unknown
  /** Agent-side payload attached to the interrupt (e.g. LangGraph interrupt value). */
  payload?: unknown
  status?: 'resolved' | 'cancelled'
}

export interface RunRequest {
  type: 'run'
  runId: string
  threadId: string
  parentRunId?: string
  /** Ordered conversation history. */
  messages: MessageState[]
  /** Tool calls referenced by assistant messages. */
  toolCalls: Record<string, ToolCallState>
  /** Shared agent state. */
  state: unknown
  /** Client-side (frontend) tools the agent may call. */
  tools: ToolDefinition[]
  context: ContextItem[]
  forwardedProps?: Record<string, unknown>
  resume?: ResumeRequest
  /** Extra input given to RUN_START. */
  input?: Record<string, unknown>
  /** Full snapshot, for adapters that need more than the above. */
  snapshot: AgentState
}

export interface CancelRequest {
  type: 'cancel'
  runId?: string
  toolCallId?: string
  reason?: string
}

export type AdapterInput = RunRequest | CancelRequest

export interface AdapterCapabilities {
  /** Adapter can cancel an individual tool call without cancelling the whole run. */
  toolCancel?: boolean
  /** Adapter supports resuming interrupted runs. */
  resume?: boolean
  /** Adapter streams events (vs. request/response). */
  streaming?: boolean
}

export interface AgentProtocolAdapter {
  readonly name?: string
  readonly capabilities?: AdapterCapabilities
  connect(): Promise<void>
  disconnect(): Promise<void>
  send(input: AdapterInput): Promise<void>
  subscribe(listener: (event: AGXEvent) => void): () => void
}

/**
 * Convenience base class: listener management + event normalisation.
 */
export abstract class BaseAdapter implements AgentProtocolAdapter {
  abstract readonly name: string
  readonly capabilities: AdapterCapabilities = { streaming: true }
  protected readonly events = new Emitter<[AGXEvent]>()
  protected connected = false

  get isConnected(): boolean {
    return this.connected
  }

  async connect(): Promise<void> {
    this.connected = true
  }

  async disconnect(): Promise<void> {
    this.connected = false
  }

  abstract send(input: AdapterInput): Promise<void>

  subscribe(listener: (event: AGXEvent) => void): () => void {
    return this.events.on(listener)
  }

  protected emit(event: AGXEventInit | AGXEvent): void {
    this.events.emit(normalizeEvent(event as AGXEventInit))
  }
}

/* ------------------------------------------------------------------ */
/* Mock adapter                                                       */
/* ------------------------------------------------------------------ */

export interface MockRunContext {
  request: RunRequest
  signal: AbortSignal
  /** Emit an event; `runId` defaults to the request's run id. */
  emit(event: AGXEventInit): void
  /** Abortable sleep. */
  sleep(ms: number): Promise<void>
}

export type MockHandler = (
  ctx: MockRunContext,
) => void | Promise<void> | AsyncIterable<AGXEventInit> | Iterable<AGXEventInit>

export interface MockAdapterOptions {
  /** Produces the events of a run. */
  handler?: MockHandler
  /** Delay (ms) inserted between iterated events. */
  delay?: number
  /** Simulated connect latency. */
  connectDelay?: number
  /** Make `connect()` fail. */
  failConnect?: boolean | Error
}

function abortError(): Error {
  const e = new Error('Aborted')
  e.name = 'AbortError'
  return e
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * In-memory adapter for tests, demos and prototyping without a backend.
 * Records every request in `requests`.
 */
export class MockAdapter extends BaseAdapter {
  readonly name = 'mock'
  override readonly capabilities: AdapterCapabilities = { streaming: true, resume: true, toolCancel: false }
  readonly requests: AdapterInput[] = []
  private readonly controllers = new Map<string, AbortController>()
  private handler?: MockHandler

  constructor(private readonly options: MockAdapterOptions = {}) {
    super()
    this.handler = options.handler
  }

  setHandler(handler: MockHandler | undefined): void {
    this.handler = handler
  }

  override async connect(): Promise<void> {
    if (this.options.connectDelay) await abortableSleep(this.options.connectDelay)
    if (this.options.failConnect) {
      throw this.options.failConnect instanceof Error ? this.options.failConnect : new Error('Connection refused')
    }
    this.connected = true
  }

  /** Push an event as if the agent sent it. */
  push(event: AGXEventInit): void {
    this.emit(event)
  }

  get lastRequest(): AdapterInput | undefined {
    return this.requests[this.requests.length - 1]
  }

  get runRequests(): RunRequest[] {
    return this.requests.filter((r): r is RunRequest => r.type === 'run')
  }

  async send(input: AdapterInput): Promise<void> {
    this.requests.push(input)
    if (input.type === 'cancel') {
      if (input.runId) this.controllers.get(input.runId)?.abort()
      else for (const c of this.controllers.values()) c.abort()
      return
    }
    const handler = this.handler
    if (!handler) return
    const controller = new AbortController()
    this.controllers.set(input.runId, controller)
    const signal = controller.signal
    const ctx: MockRunContext = {
      request: input,
      signal,
      emit: (event) => {
        if (signal.aborted) return
        this.emit({ ...event, runId: event.runId ?? input.runId } as AGXEventInit)
      },
      sleep: (ms) => abortableSleep(ms, signal),
    }
    try {
      const out = handler(ctx)
      if (out && typeof (out as Promise<void>).then === 'function') {
        await out
      } else if (out && (Symbol.asyncIterator in (out as object) || Symbol.iterator in (out as object))) {
        for await (const ev of out as AsyncIterable<AGXEventInit>) {
          if (signal.aborted) break
          if (this.options.delay) await ctx.sleep(this.options.delay)
          ctx.emit(ev)
        }
      }
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') throw e
    } finally {
      this.controllers.delete(input.runId)
    }
  }
}
