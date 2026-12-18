/**
 * AG-UI protocol adapters.
 *
 *  - AGUIAdapter        HTTP POST + SSE (the standard AG-UI HTTP transport)
 *  - AGUIStreamAdapter  any async-iterable transport (WebSocket, workers, tests)
 *  - AGUIClientAdapter  wraps an `@ag-ui/client` agent (`agent.run(input)` observable)
 */

import {
  AGXException,
  BaseAdapter,
  createAGXError,
  ErrorCodes,
  type AdapterCapabilities,
  type AdapterInput,
  type AGXEventInit,
  type RunRequest,
} from '@agx-js/core'
import { buildRunAgentInput, type ResumeStrategy } from './serializer'
import { readNDJSON, readSSE } from './sse'
import { AGUITranslator, type CustomEventMapper } from './translator'
import type { AGUIBaseEvent, RunAgentInput } from './types'

export interface AGUIBaseAdapterOptions {
  /** Map CUSTOM events (interrupts, generative UI, app specific). */
  customEvents?: CustomEventMapper
  interruptEventNames?: string[]
  uiEventNames?: string[]
  resumeStrategy?: ResumeStrategy
  forwardedProps?: Record<string, unknown>
  /** Last chance to modify the RunAgentInput. */
  transformInput?: (input: RunAgentInput, request: RunRequest) => RunAgentInput | Promise<RunAgentInput>
  /** Observe every raw AG-UI event. */
  onRawEvent?: (event: AGUIBaseEvent) => void
}

/**
 * Shared run orchestration: serialisation, translation, cancellation.
 * Subclasses only provide the transport (`stream`).
 */
export abstract class AGUIBaseAdapter extends BaseAdapter {
  override readonly capabilities: AdapterCapabilities = { streaming: true, resume: true, toolCancel: false }
  protected readonly controllers = new Map<string, AbortController>()

  constructor(protected readonly baseOptions: AGUIBaseAdapterOptions = {}) {
    super()
  }

  protected abstract stream(input: RunAgentInput, signal: AbortSignal): AsyncIterable<AGUIBaseEvent>

  async send(input: AdapterInput): Promise<void> {
    if (input.type === 'cancel') {
      if (input.runId) this.controllers.get(input.runId)?.abort()
      else for (const c of this.controllers.values()) c.abort()
      return
    }
    await this.run(input)
  }

  protected async run(request: RunRequest): Promise<void> {
    const controller = new AbortController()
    this.controllers.set(request.runId, controller)
    const translator = new AGUITranslator({
      runId: request.runId,
      customEvents: this.baseOptions.customEvents,
      interruptEventNames: this.baseOptions.interruptEventNames,
      uiEventNames: this.baseOptions.uiEventNames,
    })
    try {
      let body = buildRunAgentInput(request, {
        resumeStrategy: this.baseOptions.resumeStrategy,
        forwardedProps: this.baseOptions.forwardedProps,
      })
      if (this.baseOptions.transformInput) body = await this.baseOptions.transformInput(body, request)
      for await (const event of this.stream(body, controller.signal)) {
        if (controller.signal.aborted) break
        this.baseOptions.onRawEvent?.(event)
        this.emitAll(translator.translate(event))
      }
      this.emitAll(translator.finish())
    } catch (e) {
      this.emitAll(translator.finish())
      throw e
    } finally {
      this.controllers.delete(request.runId)
    }
  }

  protected emitAll(events: AGXEventInit[]): void {
    for (const e of events) this.emit(e)
  }

  /** Emit a non-fatal protocol error (e.g. a malformed event). */
  protected protocolError(message: string, cause?: unknown): void {
    this.emit({
      type: 'ERROR',
      source: 'system',
      payload: {
        error: createAGXError({ code: ErrorCodes.PARSE, message, source: 'protocol', recoverable: false, cause }),
      },
    })
  }

  override async disconnect(): Promise<void> {
    for (const c of this.controllers.values()) c.abort()
    this.controllers.clear()
    this.connected = false
  }
}

/* ------------------------------------------------------------------ */
/* HTTP + SSE                                                         */
/* ------------------------------------------------------------------ */

export type HeadersInput = Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>)

export interface AGUIAdapterOptions extends AGUIBaseAdapterOptions {
  /** AG-UI endpoint, e.g. '/api/agui'. */
  url: string
  headers?: HeadersInput
  /** Custom fetch (SSR, testing, auth wrappers). */
  fetch?: typeof fetch
  credentials?: RequestCredentials
  requestInit?: Omit<RequestInit, 'body' | 'method' | 'signal' | 'headers'>
  /** Retry connection failures and 5xx/429 before the stream starts. */
  retry?: { attempts?: number; delay?: number; backoff?: number }
  /** Optional URL checked by `connect()` (GET, expects 2xx). */
  healthCheckUrl?: string
  /** Abort if no response headers arrive in time (ms). */
  timeout?: number
}

export class AGUIAdapter extends AGUIBaseAdapter {
  readonly name = 'agui-http'

  constructor(readonly options: AGUIAdapterOptions) {
    super(options)
    if (!options.url) throw new Error('AGUIAdapter: `url` is required')
  }

  private get fetchImpl(): typeof fetch {
    const f = this.options.fetch ?? (globalThis.fetch as typeof fetch | undefined)
    if (!f) throw new Error('AGUIAdapter: no fetch implementation available')
    return f
  }

  private async headers(): Promise<Record<string, string>> {
    const h = this.options.headers
    return typeof h === 'function' ? await h() : h ?? {}
  }

  override async connect(): Promise<void> {
    if (this.options.healthCheckUrl) {
      const res = await this.fetchImpl(this.options.healthCheckUrl, {
        method: 'GET',
        headers: await this.headers(),
        credentials: this.options.credentials,
      })
      if (!res.ok) {
        throw new AGXException({
          code: ErrorCodes.HTTP,
          message: `Health check failed: HTTP ${res.status}`,
          source: 'network',
          recoverable: true,
        })
      }
    }
    this.connected = true
  }

  private async request(input: RunAgentInput, signal: AbortSignal): Promise<Response> {
    const attempts = Math.max(1, this.options.retry?.attempts ?? 1)
    const baseDelay = this.options.retry?.delay ?? 500
    const backoff = this.options.retry?.backoff ?? 2
    let lastError: unknown
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await sleep(baseDelay * backoff ** (attempt - 1), signal)
      const timeoutCtl = new AbortController()
      const onAbort = () => timeoutCtl.abort()
      signal.addEventListener('abort', onAbort, { once: true })
      const timer = this.options.timeout ? setTimeout(() => timeoutCtl.abort(), this.options.timeout) : undefined
      try {
        const res = await this.fetchImpl(this.options.url, {
          ...this.options.requestInit,
          method: 'POST',
          signal: timeoutCtl.signal,
          credentials: this.options.credentials,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            ...(await this.headers()),
          },
          body: JSON.stringify(input),
        })
        if (res.ok) return res
        const text = await res.text().catch(() => '')
        const retryable = res.status >= 500 || res.status === 429
        lastError = new AGXException({
          code: ErrorCodes.HTTP,
          message: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${text ? `: ${text.slice(0, 300)}` : ''}`,
          source: 'network',
          recoverable: retryable,
          cause: { status: res.status, body: text },
        })
        if (!retryable) throw lastError
      } catch (e) {
        if (signal.aborted) throw e
        if (timeoutCtl.signal.aborted) {
          lastError = new AGXException({ code: ErrorCodes.TIMEOUT, message: 'Request timed out', source: 'network', recoverable: true })
        } else if (e instanceof AGXException && !e.error.recoverable) {
          throw e
        } else {
          lastError = e instanceof AGXException ? e : new AGXException({
            code: ErrorCodes.NETWORK,
            message: e instanceof Error ? e.message : 'Network error',
            source: 'network',
            recoverable: true,
            cause: e,
          })
        }
      } finally {
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
      }
    }
    throw lastError
  }

  protected async *stream(input: RunAgentInput, signal: AbortSignal): AsyncIterable<AGUIBaseEvent> {
    const res = await this.request(input, signal)
    const type = res.headers.get('content-type') ?? ''
    if (!res.body || type.includes('application/json')) {
      // non streaming fallback: array of events or { events: [...] }
      const json = (await res.json()) as unknown
      const events = Array.isArray(json) ? json : (json as { events?: unknown[] }).events ?? []
      for (const e of events) yield e as AGUIBaseEvent
      return
    }
    if (type.includes('ndjson') || type.includes('jsonl')) {
      for await (const line of readNDJSON(res.body)) {
        const parsed = this.parse(line)
        if (parsed) yield parsed
      }
      return
    }
    for await (const msg of readSSE(res.body, signal)) {
      if (!msg.data || msg.data === '[DONE]') continue
      const parsed = this.parse(msg.data, msg.event)
      if (parsed) yield parsed
    }
  }

  private parse(data: string, sseEvent?: string): AGUIBaseEvent | undefined {
    try {
      const obj = JSON.parse(data) as AGUIBaseEvent
      if (!obj || typeof obj !== 'object') throw new Error('not an object')
      if (!obj.type && sseEvent && sseEvent !== 'message') obj.type = sseEvent
      if (!obj.type) throw new Error('missing "type"')
      return obj
    } catch (e) {
      this.protocolError(`Malformed AG-UI event: ${(e as Error).message}`, data)
      return undefined
    }
  }
}

/* ------------------------------------------------------------------ */
/* Generic stream transport                                           */
/* ------------------------------------------------------------------ */

export interface AGUIStreamAdapterOptions extends AGUIBaseAdapterOptions {
  /** Produce the AG-UI events of a run. */
  run: (input: RunAgentInput, signal: AbortSignal) => AsyncIterable<AGUIBaseEvent> | Promise<AsyncIterable<AGUIBaseEvent>>
  connect?: () => Promise<void>
  disconnect?: () => Promise<void>
}

export class AGUIStreamAdapter extends AGUIBaseAdapter {
  readonly name = 'agui-stream'
  constructor(private readonly streamOptions: AGUIStreamAdapterOptions) {
    super(streamOptions)
  }
  override async connect(): Promise<void> {
    await this.streamOptions.connect?.()
    this.connected = true
  }
  override async disconnect(): Promise<void> {
    await super.disconnect()
    await this.streamOptions.disconnect?.()
  }
  protected async *stream(input: RunAgentInput, signal: AbortSignal): AsyncIterable<AGUIBaseEvent> {
    yield* await this.streamOptions.run(input, signal)
  }
}

/* ------------------------------------------------------------------ */
/* @ag-ui/client bridge                                               */
/* ------------------------------------------------------------------ */

interface ObservableLike<T> {
  subscribe(observer: { next(v: T): void; error(e: unknown): void; complete(): void }): { unsubscribe(): void }
}

/** Anything with an observable `run(input)` — e.g. `HttpAgent` from @ag-ui/client. */
export interface AGUIClientLike {
  run(input: RunAgentInput): ObservableLike<AGUIBaseEvent>
  abortRun?(): void
}

export class AGUIClientAdapter extends AGUIBaseAdapter {
  readonly name = 'agui-client'
  constructor(private readonly client: AGUIClientLike, options: AGUIBaseAdapterOptions = {}) {
    super(options)
  }
  protected stream(input: RunAgentInput, signal: AbortSignal): AsyncIterable<AGUIBaseEvent> {
    return observableToAsyncIterable(this.client.run(input), signal, () => this.client.abortRun?.())
  }
}

export function observableToAsyncIterable<T>(obs: ObservableLike<T>, signal?: AbortSignal, onAbort?: () => void): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const queue: T[] = []
      let done = false
      let error: unknown
      let wake: (() => void) | undefined
      const notify = () => {
        wake?.()
        wake = undefined
      }
      const sub = obs.subscribe({
        next: (v) => {
          queue.push(v)
          notify()
        },
        error: (e) => {
          error = e
          done = true
          notify()
        },
        complete: () => {
          done = true
          notify()
        },
      })
      const abort = () => {
        onAbort?.()
        sub.unsubscribe()
        done = true
        notify()
      }
      signal?.addEventListener('abort', abort, { once: true })
      return {
        async next(): Promise<IteratorResult<T>> {
          for (;;) {
            if (queue.length) return { value: queue.shift()!, done: false }
            if (error) throw error
            if (done) {
              signal?.removeEventListener('abort', abort)
              return { value: undefined, done: true }
            }
            await new Promise<void>((r) => (wake = r))
          }
        },
        async return(): Promise<IteratorResult<T>> {
          sub.unsubscribe()
          signal?.removeEventListener('abort', abort)
          return { value: undefined, done: true }
        },
      }
    },
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
      },
      { once: true },
    )
  })
}
