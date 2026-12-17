/**
 * AGX normalised events (spec §8).
 *
 * Protocol adapters translate their wire events (AG-UI, A2A, MCP, custom...)
 * into these. The UI never sees raw protocol events.
 */

import type { AGXError } from './errors'
import type {
  AgentState,
  ConnectionStatus,
  InterruptAction,
  InterruptType,
  MessageContent,
  MessageRole,
} from './state'
import type { JsonPatchOperation } from './utils/json-patch'

export type AGXEventSource = 'agent' | 'user' | 'system'

/** Message shape used by snapshots and MESSAGE_ADDED. */
export interface MessageInit {
  id: string
  role: MessageRole
  content: string | MessageContent[]
  name?: string
  toolCallId?: string
  runId?: string
  createdAt?: number
  metadata?: Record<string, unknown>
  /** Tool calls issued by an assistant message (snapshot restoration). */
  toolCalls?: Array<{ id: string; name: string; arguments?: unknown; argumentsText?: string }>
}

export interface InterruptInit {
  id: string
  type?: InterruptType
  message?: string
  title?: string
  actions?: Array<InterruptAction | string>
  schema?: unknown
  payload?: unknown
  toolCallId?: string
  origin?: 'agent' | 'client'
}

export interface UIInit {
  id: string
  type: string
  schema?: unknown
  props?: Record<string, unknown>
  value?: unknown
  messageId?: string
  toolCallId?: string
  interruptId?: string
}

/** Payload map: event type → payload shape. */
export interface AGXEventPayloads {
  /* session / connection */
  SESSION_STARTED: { sessionId: string; threadId?: string; metadata?: Record<string, unknown> }
  SESSION_UPDATED: { title?: string; metadata?: Record<string, unknown> }
  SESSION_RESET: { sessionId: string; threadId?: string; metadata?: Record<string, unknown> }
  /** Replace the whole state (persistence hydration / snapshot restoration). */
  SESSION_RESTORED: { state: AgentState }
  CONNECTION_CHANGED: { status: ConnectionStatus; error?: AGXError }

  /* run */
  RUN_STARTED: { runId: string; threadId?: string; parentRunId?: string; input?: unknown }
  RUN_FINISHED: { runId: string; result?: unknown; usage?: unknown }
  RUN_ERROR: { runId?: string; error: AGXError }
  RUN_CANCELLED: { runId: string; reason?: string }
  /** Remove a run and everything it produced (used by retry). */
  RUN_DISCARDED: { runId: string }
  STEP_STARTED: { runId?: string; name: string }
  STEP_FINISHED: { runId?: string; name: string; error?: boolean }

  /* messages */
  MESSAGE_STARTED: { messageId: string; role?: MessageRole; name?: string }
  MESSAGE_CONTENT: { messageId: string; delta: string }
  MESSAGE_END: { messageId: string }
  MESSAGE_ADDED: { message: MessageInit; status?: 'pending' | 'completed' }
  MESSAGE_UPDATED: { messageId: string; content?: MessageContent[]; metadata?: Record<string, unknown> }
  MESSAGE_REMOVED: { messageId: string }
  MESSAGES_SNAPSHOT: { messages: MessageInit[] }

  /* reasoning / thinking */
  REASONING_STARTED: { reasoningId: string; messageId?: string; title?: string }
  REASONING_CONTENT: { reasoningId: string; delta: string }
  REASONING_END: { reasoningId: string }

  /* tool calls */
  TOOL_CALL_STARTED: { toolCallId: string; name: string; messageId?: string; origin?: 'agent' | 'client' }
  TOOL_CALL_ARGS: { toolCallId: string; delta: string }
  TOOL_CALL_END: { toolCallId: string; arguments?: unknown }
  /** Tool call is being executed (client tools / agent progress). */
  TOOL_CALL_EXECUTING: { toolCallId: string }
  TOOL_CALL_RESULT: { toolCallId: string; result: unknown; messageId?: string }
  TOOL_CALL_ERROR: { toolCallId: string; error: { message: string; code?: string } }
  TOOL_CALL_CANCELLED: { toolCallId: string; reason?: string }
  TOOL_CALL_APPROVAL: { toolCallId: string; approval: 'pending' | 'approved' | 'rejected' }

  /* activities */
  ACTIVITY_STARTED: {
    activityId: string
    activityType: string
    title?: string
    content?: Record<string, unknown>
    progress?: number
    messageId?: string
  }
  ACTIVITY_UPDATED: {
    activityId: string
    activityType?: string
    title?: string
    /** Shallow merge into content (or replace when `replace` is true). */
    content?: Record<string, unknown>
    replace?: boolean
    /** JSON patch applied on content. */
    patch?: JsonPatchOperation[]
    progress?: number
  }
  ACTIVITY_END: { activityId: string; status?: 'completed' | 'error' | 'cancelled' }

  /* interrupts */
  INTERRUPT_REQUESTED: { interrupt: InterruptInit }
  INTERRUPT_RESOLVED: { interruptId: string; result: unknown }
  INTERRUPT_CANCELLED: { interruptId: string }

  /* generative ui */
  UI_RENDER: { ui: UIInit }
  UI_UPDATED: { uiId: string; props?: Record<string, unknown>; value?: unknown; schema?: unknown }
  UI_SUBMITTED: { uiId: string; value: unknown }
  UI_CANCELLED: { uiId: string }
  UI_REMOVED: { uiId: string }

  /* shared state */
  STATE_SNAPSHOT: { state: unknown }
  STATE_DELTA: { patch: JsonPatchOperation[] }

  /* misc */
  ERROR: { error: AGXError }
  ERROR_DISMISSED: { errorId?: string }
  CUSTOM: { name: string; value: unknown }
  RAW: { event: unknown; source?: string }
}

export type AGXEventType = keyof AGXEventPayloads

export interface AGXEventOf<T extends AGXEventType> {
  type: T
  timestamp: number
  sessionId?: string
  runId?: string
  source: AGXEventSource
  payload: AGXEventPayloads[T]
  /** Sequence number assigned by the agent when the event is processed. */
  seq?: number
}

/** Discriminated union of every AGX event. */
export type AGXEvent = { [K in AGXEventType]: AGXEventOf<K> }[AGXEventType]

/** Event input where bookkeeping fields are optional. */
export type AGXEventInit = {
  [K in AGXEventType]: {
    type: K
    payload: AGXEventPayloads[K]
    timestamp?: number
    sessionId?: string
    runId?: string
    source?: AGXEventSource
  }
}[AGXEventType]

export const AGXEventTypes = [
  'SESSION_STARTED',
  'SESSION_UPDATED',
  'SESSION_RESET',
  'SESSION_RESTORED',
  'CONNECTION_CHANGED',
  'RUN_STARTED',
  'RUN_FINISHED',
  'RUN_ERROR',
  'RUN_CANCELLED',
  'RUN_DISCARDED',
  'STEP_STARTED',
  'STEP_FINISHED',
  'MESSAGE_STARTED',
  'MESSAGE_CONTENT',
  'MESSAGE_END',
  'MESSAGE_ADDED',
  'MESSAGE_UPDATED',
  'MESSAGE_REMOVED',
  'MESSAGES_SNAPSHOT',
  'REASONING_STARTED',
  'REASONING_CONTENT',
  'REASONING_END',
  'TOOL_CALL_STARTED',
  'TOOL_CALL_ARGS',
  'TOOL_CALL_END',
  'TOOL_CALL_EXECUTING',
  'TOOL_CALL_RESULT',
  'TOOL_CALL_ERROR',
  'TOOL_CALL_CANCELLED',
  'TOOL_CALL_APPROVAL',
  'ACTIVITY_STARTED',
  'ACTIVITY_UPDATED',
  'ACTIVITY_END',
  'INTERRUPT_REQUESTED',
  'INTERRUPT_RESOLVED',
  'INTERRUPT_CANCELLED',
  'UI_RENDER',
  'UI_UPDATED',
  'UI_SUBMITTED',
  'UI_CANCELLED',
  'UI_REMOVED',
  'STATE_SNAPSHOT',
  'STATE_DELTA',
  'ERROR',
  'ERROR_DISMISSED',
  'CUSTOM',
  'RAW',
] as const satisfies readonly AGXEventType[]

export function isAGXEvent(value: unknown): value is AGXEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AGXEvent).type === 'string' &&
    (AGXEventTypes as readonly string[]).includes((value as AGXEvent).type) &&
    'payload' in value
  )
}

/** Fill bookkeeping fields of an event. */
export function createEvent<T extends AGXEventType>(
  type: T,
  payload: AGXEventPayloads[T],
  extra: { source?: AGXEventSource; runId?: string; sessionId?: string; timestamp?: number } = {},
): AGXEventOf<T> {
  return {
    type,
    payload,
    timestamp: extra.timestamp ?? Date.now(),
    source: extra.source ?? 'agent',
    runId: extra.runId,
    sessionId: extra.sessionId,
  }
}

export function normalizeEvent(init: AGXEventInit, defaults: { sessionId?: string } = {}): AGXEvent {
  return {
    ...init,
    timestamp: init.timestamp ?? Date.now(),
    source: init.source ?? 'agent',
    sessionId: init.sessionId ?? defaults.sessionId,
  } as AGXEvent
}
