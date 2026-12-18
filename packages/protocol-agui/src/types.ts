/**
 * AG-UI wire types (protocol 1.x).
 *
 * Declared locally so @agx-js/protocol-agui has zero runtime dependencies; they
 * mirror `@ag-ui/core` and are intentionally loose (unknown fields allowed).
 */

export type AGUIRole = 'developer' | 'system' | 'assistant' | 'user' | 'tool' | 'activity' | 'reasoning'

export interface AGUIBaseEvent {
  type: string
  timestamp?: number
  rawEvent?: unknown
  metadata?: Record<string, unknown>
  subagentRunId?: string
  [key: string]: unknown
}

export type AGUIPartSource =
  | { type: 'data'; value: string; mimeType: string }
  | { type: 'url'; value: string; mimeType?: string }
  | { type: 'file'; value: string; provider?: string; mimeType?: string }

export type AGUIContentPart =
  | { type: 'text'; text: string; id?: string }
  | { type: 'image' | 'audio' | 'video' | 'document'; source: AGUIPartSource; id?: string; metadata?: unknown }

export interface AGUIToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type AGUIMessage =
  | { id: string; role: 'developer' | 'system'; content: string; name?: string }
  | { id: string; role: 'assistant'; content?: string; name?: string; toolCalls?: AGUIToolCall[] }
  | { id: string; role: 'user'; content: string | AGUIContentPart[]; name?: string }
  | { id: string; role: 'tool'; content: string | AGUIContentPart[]; toolCallId: string; error?: string }
  | { id: string; role: 'activity'; activityType: string; content: Record<string, unknown> }
  | { id: string; role: 'reasoning'; content: string }

export interface AGUITool {
  name: string
  description: string
  parameters?: unknown
}

export interface AGUIContext {
  description: string
  value: string
}

export interface AGUIResumeEntry {
  interruptId: string
  status: 'resolved' | 'cancelled'
  payload?: unknown
}

export interface RunAgentInput {
  threadId: string
  runId: string
  parentRunId?: string
  protocolVersion?: string
  state?: unknown
  messages: AGUIMessage[]
  tools: AGUITool[]
  context: AGUIContext[]
  forwardedProps?: Record<string, unknown>
  resume?: AGUIResumeEntry[]
}

export interface AGUIInterrupt {
  id: string
  reason: string
  message?: string
  toolCallId?: string
  responseSchema?: Record<string, unknown>
  expiresAt?: string
  metadata?: Record<string, unknown>
}

export const AGUIEventType = {
  TEXT_MESSAGE_START: 'TEXT_MESSAGE_START',
  TEXT_MESSAGE_CONTENT: 'TEXT_MESSAGE_CONTENT',
  TEXT_MESSAGE_END: 'TEXT_MESSAGE_END',
  TEXT_MESSAGE_CHUNK: 'TEXT_MESSAGE_CHUNK',
  TOOL_CALL_START: 'TOOL_CALL_START',
  TOOL_CALL_ARGS: 'TOOL_CALL_ARGS',
  TOOL_CALL_END: 'TOOL_CALL_END',
  TOOL_CALL_CHUNK: 'TOOL_CALL_CHUNK',
  TOOL_CALL_RESULT: 'TOOL_CALL_RESULT',
  STATE_SNAPSHOT: 'STATE_SNAPSHOT',
  STATE_DELTA: 'STATE_DELTA',
  MESSAGES_SNAPSHOT: 'MESSAGES_SNAPSHOT',
  ACTIVITY_SNAPSHOT: 'ACTIVITY_SNAPSHOT',
  ACTIVITY_DELTA: 'ACTIVITY_DELTA',
  RAW: 'RAW',
  CUSTOM: 'CUSTOM',
  RUN_STARTED: 'RUN_STARTED',
  RUN_FINISHED: 'RUN_FINISHED',
  RUN_ERROR: 'RUN_ERROR',
  STEP_STARTED: 'STEP_STARTED',
  STEP_FINISHED: 'STEP_FINISHED',
  REASONING_START: 'REASONING_START',
  REASONING_MESSAGE_START: 'REASONING_MESSAGE_START',
  REASONING_MESSAGE_CONTENT: 'REASONING_MESSAGE_CONTENT',
  REASONING_MESSAGE_END: 'REASONING_MESSAGE_END',
  REASONING_MESSAGE_CHUNK: 'REASONING_MESSAGE_CHUNK',
  REASONING_END: 'REASONING_END',
  REASONING_ENCRYPTED_VALUE: 'REASONING_ENCRYPTED_VALUE',
  SUBAGENT_STARTED: 'SUBAGENT_STARTED',
  SUBAGENT_FINISHED: 'SUBAGENT_FINISHED',
  SUBAGENT_ERROR: 'SUBAGENT_ERROR',
  /* legacy (pre-1.0) thinking events, still emitted by some servers */
  THINKING_START: 'THINKING_START',
  THINKING_END: 'THINKING_END',
  THINKING_TEXT_MESSAGE_START: 'THINKING_TEXT_MESSAGE_START',
  THINKING_TEXT_MESSAGE_CONTENT: 'THINKING_TEXT_MESSAGE_CONTENT',
  THINKING_TEXT_MESSAGE_END: 'THINKING_TEXT_MESSAGE_END',
} as const

export type AGUIEventTypeName = (typeof AGUIEventType)[keyof typeof AGUIEventType]

export const AGUI_PROTOCOL_VERSION = '1.0'
