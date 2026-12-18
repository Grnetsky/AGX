import {
  getMessageText,
  selectVisibleMessages,
  type AGXCommand,
  type AgentState,
  type MessageContent,
  type MessageState,
  type RunState,
  type VisibleMessageOptions,
} from '@agx-js/core'
import { action, type ExperienceAction } from './actions'
import { createExperience, defineExperience, type Dispatch, type ExperienceSource } from './base'
import { formatLabel, getExperienceLabels } from './labels'

export type MessagePart =
  | { key: string; type: 'text'; text: string }
  | {
      key: string
      type: 'reasoning'
      id: string
      text: string
      title?: string
      isStreaming: boolean
      durationMs?: number
      /** "Thinking…" / "Thought for 3s" */
      label: string
    }
  | { key: string; type: 'tool-call'; toolCallId: string }
  | { key: string; type: 'ui'; uiId: string }
  | { key: string; type: 'activity'; activityId: string }
  | { key: string; type: 'image'; url: string; alt?: string; mimeType?: string }
  | { key: string; type: 'file'; name: string; url?: string; mimeType?: string; size?: number }
  | { key: string; type: 'data'; data: unknown }

export interface MessageExperience {
  id: string
  role: MessageState['role']
  status: MessageState['status']
  isUser: boolean
  isAssistant: boolean
  isStreaming: boolean
  /** Streaming but no visible content yet (show a typing indicator). */
  isPendingContent: boolean
  text: string
  parts: MessagePart[]
  toolCallIds: string[]
  runId?: string
  createdAt: number
  name?: string
  error?: MessageState['error']
  metadata?: Record<string, unknown>
  /** This is the last assistant message of the latest run. */
  isLatest: boolean
  canRetry: boolean
  canCancel: boolean
  actions: ExperienceAction<'retry' | 'stop'>[]
  retry(): Promise<void>
  cancel(): Promise<void>
}

export function messageParts(content: MessageContent[], now = Date.now()): MessagePart[] {
  const L = getExperienceLabels()
  const parts: MessagePart[] = []
  content.forEach((p, i) => {
    const key = `${p.type}-${i}`
    switch (p.type) {
      case 'text':
        if (p.text) parts.push({ key, type: 'text', text: p.text })
        break
      case 'reasoning': {
        const isStreaming = p.status === 'streaming'
        const durationMs = p.startedAt !== undefined ? (p.finishedAt ?? now) - p.startedAt : undefined
        parts.push({
          key: `reasoning-${p.id}`,
          type: 'reasoning',
          id: p.id,
          text: p.text,
          title: p.title,
          isStreaming,
          durationMs,
          label: isStreaming
            ? L.reasoning.thinking
            : formatLabel(L.reasoning.thought, { seconds: Math.max(1, Math.round((durationMs ?? 0) / 1000)) }),
        })
        break
      }
      case 'tool-call':
        parts.push({ key: `tool-${p.toolCallId}`, type: 'tool-call', toolCallId: p.toolCallId })
        break
      case 'ui':
        parts.push({ key: `ui-${p.uiId}`, type: 'ui', uiId: p.uiId })
        break
      case 'activity':
        parts.push({ key: `activity-${p.activityId}`, type: 'activity', activityId: p.activityId })
        break
      case 'image':
        parts.push({ key, type: 'image', url: p.url, alt: p.alt, mimeType: p.mimeType })
        break
      case 'file':
        parts.push({ key, type: 'file', name: p.name, url: p.url, mimeType: p.mimeType, size: p.size })
        break
      case 'data':
        parts.push({ key, type: 'data', data: p.data })
        break
    }
  })
  return parts
}

function isLatestAssistant(state: AgentState, m: MessageState): boolean {
  if (m.role !== 'assistant') return false
  const ids = state.order.messages
  for (let i = ids.length - 1; i >= 0; i--) {
    const x = state.messages[ids[i]!]
    if (!x || x.role === 'tool' || x.metadata?.hidden) continue
    return x.id === m.id
  }
  return false
}

export function buildMessageExperience(
  m: MessageState,
  run: RunState | undefined,
  isLatest: boolean,
  dispatch: Dispatch,
): MessageExperience {
  const L = getExperienceLabels()
  const parts = messageParts(m.content)
  const isStreaming = m.status === 'streaming' || m.status === 'pending'
  const runSettled = !run || run.status === 'completed' || run.status === 'error' || run.status === 'cancelled'
  const canRetry = m.role === 'assistant' && isLatest && runSettled && !!run
  const canCancel = m.role === 'assistant' && isStreaming && run?.status === 'running'
  const retryCmd: AGXCommand = { type: 'RUN_RETRY', runId: run?.id }
  const cancelCmd: AGXCommand = { type: 'RUN_CANCEL', runId: run?.id }
  const actions: ExperienceAction<'retry' | 'stop'>[] = []
  if (canRetry) actions.push(action('retry', L.actions.retry, retryCmd, dispatch))
  if (canCancel) actions.push(action('stop', L.actions.stop, cancelCmd, dispatch, 'danger'))
  return {
    id: m.id,
    role: m.role,
    status: m.status,
    isUser: m.role === 'user',
    isAssistant: m.role === 'assistant',
    isStreaming,
    isPendingContent: isStreaming && parts.length === 0,
    text: getMessageText(m),
    parts,
    toolCallIds: m.content.filter((p): p is { type: 'tool-call'; toolCallId: string } => p.type === 'tool-call').map((p) => p.toolCallId),
    runId: m.runId,
    createdAt: m.createdAt,
    name: m.name,
    error: m.error,
    metadata: m.metadata,
    isLatest,
    canRetry,
    canCancel,
    actions,
    retry: () => dispatch(retryCmd),
    cancel: () => dispatch(cancelCmd),
  }
}

export const messageExperience = defineExperience({
  name: 'message',
  inputs: (state, p: { messageId: string }) => {
    const m = state.messages[p.messageId]
    return [m, m?.runId ? state.runs[m.runId] : undefined, m ? isLatestAssistant(state, m) : false] as const
  },
  build: ([m, run, latest], _p, dispatch): MessageExperience | undefined =>
    m ? buildMessageExperience(m, run, latest, dispatch) : undefined,
})

export function createMessageExperience(options: { agent: ExperienceSource; messageId: string }) {
  return createExperience(options.agent, messageExperience, { messageId: options.messageId })
}

/* ------------------------------------------------------------------ */
/* Message list                                                       */
/* ------------------------------------------------------------------ */

export interface MessageListExperience {
  messages: MessageState[]
  messageIds: string[]
  isEmpty: boolean
  isRunning: boolean
  isWaiting: boolean
  /** Show a "the agent is typing" placeholder: running but no assistant output yet. */
  showTypingIndicator: boolean
  emptyLabel: string
}

export const messageListExperience = defineExperience({
  name: 'message-list',
  inputs: (state, p: VisibleMessageOptions) => {
    const messages = selectVisibleMessages(state, p)
    const active = state.activeRunId ? state.runs[state.activeRunId] : undefined
    return [messages, state.status, active] as const
  },
  build: ([messages, status, activeRun], _p, _d, state): MessageListExperience => {
    let typing = false
    if (status === 'running' && activeRun) {
      const hasOutput = activeRun.messageIds.some((id) => {
        const m = state.messages[id]
        return m && m.role === 'assistant' && m.content.length > 0
      })
      typing = !hasOutput
    }
    return {
      messages,
      messageIds: messages.map((m) => m.id),
      isEmpty: messages.length === 0,
      isRunning: status === 'running',
      isWaiting: status === 'waiting',
      showTypingIndicator: typing,
      emptyLabel: getExperienceLabels().emptyList,
    }
  },
})

export function createMessageListExperience(options: { agent: ExperienceSource } & VisibleMessageOptions) {
  const { agent, ...rest } = options
  return createExperience(agent, messageListExperience, rest)
}
