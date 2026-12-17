/**
 * AGX core data model.
 *
 * Everything in here is plain, serialisable data. State objects are treated
 * as immutable: the reducer always produces new references for anything that
 * changed (structural sharing), which lets every renderer use cheap reference
 * equality to detect updates.
 */

import type { AGXError } from './errors'

/* ------------------------------------------------------------------ */
/* Agent / Session                                                    */
/* ------------------------------------------------------------------ */

/**
 * Overall agent status (lifecycle, spec §26).
 *
 * create → initialize → connect → idle → running → waiting → running → completed → idle
 */
export type AgentStatus =
  | 'initializing'
  | 'connecting'
  | 'idle'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'error'
  | 'disconnected'

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface SessionState {
  id: string
  /** Thread id used by the protocol. Defaults to the session id. */
  threadId: string
  title?: string
  status: 'idle' | 'running' | 'completed' | 'error'
  createdAt: number
  updatedAt: number
  metadata?: Record<string, unknown>
}

/* ------------------------------------------------------------------ */
/* Run                                                                */
/* ------------------------------------------------------------------ */

export type RunStatus = 'running' | 'waiting' | 'completed' | 'error' | 'cancelled'

export interface StepState {
  name: string
  status: 'running' | 'completed' | 'error'
  startedAt: number
  finishedAt?: number
}

export interface RunState {
  id: string
  threadId: string
  parentRunId?: string
  status: RunStatus
  startedAt: number
  finishedAt?: number
  /** Messages produced during this run (in order). */
  messageIds: string[]
  toolCallIds: string[]
  activityIds: string[]
  interruptIds: string[]
  steps: StepState[]
  input?: unknown
  result?: unknown
  error?: AGXError
  metadata?: Record<string, unknown>
}

/* ------------------------------------------------------------------ */
/* Message                                                            */
/* ------------------------------------------------------------------ */

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool'

export interface TextContent {
  type: 'text'
  text: string
}

export interface ReasoningContent {
  type: 'reasoning'
  id: string
  text: string
  title?: string
  status: 'streaming' | 'completed'
  startedAt?: number
  finishedAt?: number
}

export interface ToolCallContent {
  type: 'tool-call'
  toolCallId: string
}

export interface ImageContent {
  type: 'image'
  url: string
  mimeType?: string
  alt?: string
}

export interface FileContent {
  type: 'file'
  name: string
  url?: string
  /** base64 encoded payload (optional) */
  data?: string
  mimeType?: string
  size?: number
}

/** Reference to a generative UI element rendered inside a message. */
export interface UIContent {
  type: 'ui'
  uiId: string
}

/** Reference to an activity rendered inside a message. */
export interface ActivityContent {
  type: 'activity'
  activityId: string
}

export interface DataContent {
  type: 'data'
  data: unknown
  mimeType?: string
}

export type MessageContent =
  | TextContent
  | ReasoningContent
  | ToolCallContent
  | ImageContent
  | FileContent
  | UIContent
  | ActivityContent
  | DataContent

export type MessageStatus = 'pending' | 'streaming' | 'completed' | 'error' | 'cancelled'

export interface MessageState {
  id: string
  role: MessageRole
  content: MessageContent[]
  status: MessageStatus
  runId?: string
  /** For `role: 'tool'` messages: the tool call this message answers. */
  toolCallId?: string
  name?: string
  createdAt: number
  updatedAt: number
  error?: AGXError
  metadata?: Record<string, unknown>
}

/* ------------------------------------------------------------------ */
/* Tool call                                                          */
/* ------------------------------------------------------------------ */

export type ToolCallStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'error'
  /** Waiting for a human decision (HITL). */
  | 'interrupted'
  | 'cancelled'

export interface ToolCallState {
  id: string
  name: string
  /** Parsed arguments. While streaming this is a best-effort partial parse. */
  arguments?: unknown
  /** Raw streamed argument text. */
  argumentsText: string
  result?: unknown
  status: ToolCallStatus
  error?: { message: string; code?: string }
  runId?: string
  /** Assistant message that issued the call. */
  messageId?: string
  /** Who executes the tool: the remote agent or the client (frontend tool). */
  origin: 'agent' | 'client'
  approval?: 'pending' | 'approved' | 'rejected'
  /** Number of times this call has been (re-)executed on the client. */
  attempts: number
  startedAt: number
  argsCompletedAt?: number
  finishedAt?: number
  metadata?: Record<string, unknown>
}

/* ------------------------------------------------------------------ */
/* Activity                                                           */
/* ------------------------------------------------------------------ */

export type ActivityStatus = 'running' | 'completed' | 'error' | 'cancelled'

export interface ActivityState {
  id: string
  /** Free form activity type: 'search', 'plan', 'progress', 'task', 'browse' ... */
  type: string
  title?: string
  status: ActivityStatus
  /** 0..1, undefined = indeterminate */
  progress?: number
  content: Record<string, unknown>
  runId?: string
  messageId?: string
  startedAt: number
  updatedAt: number
  finishedAt?: number
}

/* ------------------------------------------------------------------ */
/* Interrupt (Human in the loop)                                      */
/* ------------------------------------------------------------------ */

export interface InterruptAction {
  /** Value sent back as the resolution result, e.g. 'approve' / 'reject'. */
  id: string
  label: string
  variant?: 'primary' | 'danger' | 'default'
}

export type InterruptType = 'approval' | 'input' | 'form' | 'choice' | (string & {})

export interface InterruptState {
  id: string
  type: InterruptType
  message: string
  title?: string
  actions: InterruptAction[]
  /** For input/form interrupts: schema describing the requested input. */
  schema?: unknown
  /** Arbitrary payload coming from the agent. */
  payload?: unknown
  runId?: string
  toolCallId?: string
  /** Where the interrupt originates: the remote agent or a client-side tool approval. */
  origin: 'agent' | 'client'
  status: 'pending' | 'resolved' | 'cancelled'
  result?: unknown
  createdAt: number
  resolvedAt?: number
}

/* ------------------------------------------------------------------ */
/* Generative UI                                                      */
/* ------------------------------------------------------------------ */

export interface GenerativeUIState {
  id: string
  /** 'form' | 'card' | 'table' | 'chart' | custom component name ... */
  type: string
  schema?: unknown
  props: Record<string, unknown>
  /** Current (possibly user-edited) value. */
  value?: unknown
  status: 'active' | 'submitted' | 'cancelled'
  runId?: string
  messageId?: string
  /** When the UI was produced by a tool call, submitting it answers that call. */
  toolCallId?: string
  /** When the UI was produced by an interrupt, submitting it resolves the interrupt. */
  interruptId?: string
  createdAt: number
  updatedAt: number
  submittedAt?: number
}

/* ------------------------------------------------------------------ */
/* Root                                                               */
/* ------------------------------------------------------------------ */

export interface EntityOrder {
  messages: string[]
  runs: string[]
  toolCalls: string[]
  activities: string[]
  interrupts: string[]
  ui: string[]
}

export interface AgentState {
  session: SessionState
  connection: ConnectionStatus
  status: AgentStatus

  runs: Record<string, RunState>
  messages: Record<string, MessageState>
  toolCalls: Record<string, ToolCallState>
  activities: Record<string, ActivityState>
  interrupts: Record<string, InterruptState>
  ui: Record<string, GenerativeUIState>

  /** Insertion order of every entity collection. */
  order: EntityOrder

  /** Currently active run (latest running/waiting run). */
  activeRunId?: string

  /** Shared agent state (AG-UI STATE_SNAPSHOT / STATE_DELTA). */
  sharedState: unknown

  errors: AGXError[]
  /** Monotonic counter incremented for each processed event. */
  version: number
}

export function createInitialState(init: {
  sessionId: string
  threadId?: string
  metadata?: Record<string, unknown>
  sharedState?: unknown
  now?: number
}): AgentState {
  const now = init.now ?? Date.now()
  return {
    session: {
      id: init.sessionId,
      threadId: init.threadId ?? init.sessionId,
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      metadata: init.metadata,
    },
    connection: 'disconnected',
    status: 'initializing',
    runs: {},
    messages: {},
    toolCalls: {},
    activities: {},
    interrupts: {},
    ui: {},
    order: { messages: [], runs: [], toolCalls: [], activities: [], interrupts: [], ui: [] },
    activeRunId: undefined,
    sharedState: init.sharedState ?? {},
    errors: [],
    version: 0,
  }
}
