/**
 * Middleware (spec §21).
 *
 *   Event   → middleware.onEvent   → reducer → state → middleware.onStateChange
 *   Command → middleware.onCommand → command handler → adapter
 *
 * `onEvent` / `onCommand` follow the classic `(value, next)` onion model:
 * call `next(value)` to continue (optionally with a transformed value), or
 * don't call it to swallow the event/command.
 */

import type { AGXCommand } from './commands'
import type { AGXError } from './errors'
import type { AGXEvent, AGXEventInit } from './events'
import type { AgentState } from './state'

export interface MiddlewareAPI {
  getState(): AgentState
  dispatch(command: AGXCommand): Promise<void>
  receive(event: AGXEventInit | AGXEvent): void
  getEventLog(): readonly AGXEvent[]
}

export interface AgentMiddleware {
  name?: string
  /** Called once when installed. May return a teardown function. */
  setup?(api: MiddlewareAPI): void | (() => void)
  onEvent?(event: AGXEvent, next: (event: AGXEvent) => void, api: MiddlewareAPI): void
  onCommand?(
    command: AGXCommand,
    next: (command: AGXCommand) => Promise<void>,
    api: MiddlewareAPI,
  ): void | Promise<void>
  onStateChange?(state: AgentState, prevState: AgentState, event: AGXEvent, api: MiddlewareAPI): void
  onError?(error: AGXError, api: MiddlewareAPI): void
  teardown?(): void
}

export type MiddlewareFactory = (api: MiddlewareAPI) => AgentMiddleware
export type MiddlewareInput = AgentMiddleware | MiddlewareFactory

export function resolveMiddleware(input: MiddlewareInput, api: MiddlewareAPI): AgentMiddleware {
  return typeof input === 'function' ? input(api) : input
}

/** Compose event middleware into a single function ending in `final`. */
export function composeEventChain(
  middleware: readonly AgentMiddleware[],
  api: MiddlewareAPI,
  final: (event: AGXEvent) => void,
): (event: AGXEvent) => void {
  return middleware.reduceRight<(event: AGXEvent) => void>((next, mw) => {
    if (!mw.onEvent) return next
    const handler = mw.onEvent.bind(mw)
    return (event) => handler(event, next, api)
  }, final)
}

export function composeCommandChain(
  middleware: readonly AgentMiddleware[],
  api: MiddlewareAPI,
  final: (command: AGXCommand) => Promise<void>,
): (command: AGXCommand) => Promise<void> {
  return middleware.reduceRight<(command: AGXCommand) => Promise<void>>((next, mw) => {
    if (!mw.onCommand) return next
    const handler = mw.onCommand.bind(mw)
    return async (command) => {
      await handler(command, next, api)
    }
  }, final)
}

/** Helper for authoring typed middleware with inference. */
export function defineMiddleware(mw: AgentMiddleware): AgentMiddleware
export function defineMiddleware(factory: MiddlewareFactory): MiddlewareFactory
export function defineMiddleware(input: MiddlewareInput): MiddlewareInput {
  return input
}
