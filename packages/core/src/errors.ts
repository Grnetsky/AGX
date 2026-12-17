/**
 * Unified AGX error model (spec §29).
 */

export type AGXErrorSource = 'protocol' | 'agent' | 'tool' | 'network' | 'ui'

export interface AGXError {
  id: string
  code: string
  message: string
  source: AGXErrorSource
  /** UI may offer a "retry" affordance when true. */
  recoverable: boolean
  runId?: string
  toolCallId?: string
  timestamp: number
  cause?: unknown
}

export const ErrorCodes = {
  NETWORK: 'NETWORK_ERROR',
  HTTP: 'HTTP_ERROR',
  TIMEOUT: 'TIMEOUT',
  ABORTED: 'ABORTED',
  PROTOCOL: 'PROTOCOL_ERROR',
  PARSE: 'PARSE_ERROR',
  AGENT: 'AGENT_ERROR',
  RUN_FAILED: 'RUN_FAILED',
  TOOL_FAILED: 'TOOL_FAILED',
  TOOL_NOT_FOUND: 'TOOL_NOT_FOUND',
  NOT_CONNECTED: 'NOT_CONNECTED',
  INVALID_COMMAND: 'INVALID_COMMAND',
  MIDDLEWARE: 'MIDDLEWARE_ERROR',
  UNKNOWN: 'UNKNOWN_ERROR',
} as const

let errorSeq = 0

export interface AGXErrorInit {
  code?: string
  message: string
  source?: AGXErrorSource
  recoverable?: boolean
  runId?: string
  toolCallId?: string
  cause?: unknown
  timestamp?: number
}

export function createAGXError(init: AGXErrorInit): AGXError {
  return {
    id: `err_${Date.now().toString(36)}_${(errorSeq++).toString(36)}`,
    code: init.code ?? ErrorCodes.UNKNOWN,
    message: init.message,
    source: init.source ?? 'agent',
    recoverable: init.recoverable ?? true,
    runId: init.runId,
    toolCallId: init.toolCallId,
    timestamp: init.timestamp ?? Date.now(),
    cause: init.cause,
  }
}

export function isAGXError(value: unknown): value is AGXError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AGXError).code === 'string' &&
    typeof (value as AGXError).message === 'string' &&
    typeof (value as AGXError).source === 'string' &&
    typeof (value as AGXError).recoverable === 'boolean'
  )
}

/**
 * Converts anything thrown into an AGXError.
 */
export function toAGXError(
  value: unknown,
  defaults: Partial<Omit<AGXErrorInit, 'message'>> & { message?: string } = {},
): AGXError {
  if (isAGXError(value)) return value
  if (value instanceof AGXException) return value.error
  const isAbort =
    typeof value === 'object' && value !== null && (value as { name?: string }).name === 'AbortError'
  if (isAbort) {
    return createAGXError({
      code: ErrorCodes.ABORTED,
      source: defaults.source ?? 'network',
      recoverable: true,
      ...defaults,
      message: defaults.message ?? 'The operation was aborted',
      cause: value,
    })
  }
  const message =
    value instanceof Error
      ? value.message
      : typeof value === 'string'
        ? value
        : defaults.message ?? 'Unknown error'
  return createAGXError({
    code: defaults.code ?? ErrorCodes.UNKNOWN,
    source: defaults.source ?? 'agent',
    recoverable: defaults.recoverable ?? true,
    runId: defaults.runId,
    toolCallId: defaults.toolCallId,
    message,
    cause: value,
  })
}

/** Throwable wrapper around AGXError. */
export class AGXException extends Error {
  readonly error: AGXError
  constructor(error: AGXError | AGXErrorInit) {
    const e = isAGXError(error) ? error : createAGXError(error)
    super(e.message)
    this.name = 'AGXException'
    this.error = e
  }
}
