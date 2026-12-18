/**
 * AGX → AG-UI: builds `RunAgentInput` from an AGX RunRequest.
 */

import { stringifyResult, type MessageState, type RunRequest, type ToolCallState } from '@agx-js/core'
import type { AGUIContentPart, AGUIMessage, AGUIToolCall, RunAgentInput } from './types'
import { AGUI_PROTOCOL_VERSION } from './types'

export type ResumeStrategy = 'agui' | 'langgraph' | 'both'

export interface SerializeOptions {
  /** How interrupt resolutions are sent back (default 'both'). */
  resumeStrategy?: ResumeStrategy
  /** Extra forwarded props merged into every request. */
  forwardedProps?: Record<string, unknown>
  /** Include `protocolVersion` in the input (default true). */
  includeProtocolVersion?: boolean
}

function textOf(m: MessageState): string {
  let s = ''
  for (const p of m.content) if (p.type === 'text') s += p.text
  return s
}

function userContent(m: MessageState): string | AGUIContentPart[] {
  const rich = m.content.some((p) => p.type === 'image' || p.type === 'file')
  if (!rich) {
    // structured data parts are sent only when there is no textual rendition
    const hasText = m.content.some((p) => p.type === 'text')
    return m.content
      .map((p) => (p.type === 'text' ? p.text : p.type === 'data' && !hasText ? stringifyResult(p.data) : ''))
      .join('')
  }
  const parts: AGUIContentPart[] = []
  for (const p of m.content) {
    if (p.type === 'text') parts.push({ type: 'text', text: p.text })
    else if (p.type === 'image') {
      const m2 = /^data:([^;]+);base64,(.*)$/.exec(p.url)
      parts.push({
        type: 'image',
        source: m2 ? { type: 'data', mimeType: m2[1]!, value: m2[2]! } : { type: 'url', value: p.url, mimeType: p.mimeType },
      })
    } else if (p.type === 'file') {
      const source = p.data
        ? { type: 'data' as const, value: p.data, mimeType: p.mimeType ?? 'application/octet-stream' }
        : { type: 'url' as const, value: p.url ?? '', mimeType: p.mimeType }
      parts.push({ type: 'document', source, metadata: { name: p.name, size: p.size } })
    }
  }
  return parts
}

function toolCallToAGUI(tc: ToolCallState): AGUIToolCall {
  return {
    id: tc.id,
    type: 'function',
    function: {
      name: tc.name,
      arguments: tc.argumentsText || JSON.stringify(tc.arguments ?? {}),
    },
  }
}

/**
 * Converts AGX messages into AG-UI messages.
 * Client tool calls that never produced a result (cancelled / failed) get a
 * synthetic tool message, because most LLM APIs require one per tool call.
 */
export function toAGUIMessages(messages: MessageState[], toolCalls: Record<string, ToolCallState>): AGUIMessage[] {
  const out: AGUIMessage[] = []
  const answered = new Set(messages.filter((m) => m.role === 'tool' && m.toolCallId).map((m) => m.toolCallId!))
  for (const m of messages) {
    switch (m.role) {
      case 'user':
        out.push({ id: m.id, role: 'user', content: userContent(m), ...(m.name ? { name: m.name } : {}) })
        break
      case 'system':
        out.push({ id: m.id, role: 'system', content: textOf(m) })
        break
      case 'tool': {
        const tc = m.toolCallId ? toolCalls[m.toolCallId] : undefined
        out.push({
          id: m.id,
          role: 'tool',
          toolCallId: m.toolCallId ?? '',
          content: textOf(m),
          ...(tc?.status === 'error' && tc.error ? { error: tc.error.message } : {}),
        })
        break
      }
      case 'assistant': {
        const calls = m.content
          .filter((p): p is { type: 'tool-call'; toolCallId: string } => p.type === 'tool-call')
          .map((p) => toolCalls[p.toolCallId])
          .filter((tc): tc is ToolCallState => !!tc)
        const text = textOf(m)
        if (!text && calls.length === 0) break
        out.push({
          id: m.id,
          role: 'assistant',
          ...(text ? { content: text } : {}),
          ...(m.name ? { name: m.name } : {}),
          ...(calls.length ? { toolCalls: calls.map(toolCallToAGUI) } : {}),
        })
        for (const tc of calls) {
          if (answered.has(tc.id) || tc.origin !== 'client') continue
          if (tc.status === 'error' || tc.status === 'cancelled') {
            out.push({
              id: `${tc.id}_synthetic`,
              role: 'tool',
              toolCallId: tc.id,
              content: JSON.stringify({ error: tc.error?.message ?? 'Tool call did not complete', status: tc.status }),
              ...(tc.error ? { error: tc.error.message } : {}),
            })
          }
        }
        break
      }
    }
  }
  return out
}

export function buildRunAgentInput(request: RunRequest, options: SerializeOptions = {}): RunAgentInput {
  const strategy = options.resumeStrategy ?? 'both'
  let forwardedProps: Record<string, unknown> | undefined =
    options.forwardedProps || request.forwardedProps || request.input
      ? { ...options.forwardedProps, ...request.forwardedProps, ...(request.input ? { input: request.input } : {}) }
      : undefined
  const input: RunAgentInput = {
    threadId: request.threadId,
    runId: request.runId,
    ...(request.parentRunId ? { parentRunId: request.parentRunId } : {}),
    ...(options.includeProtocolVersion === false ? {} : { protocolVersion: AGUI_PROTOCOL_VERSION }),
    state: request.state ?? {},
    messages: toAGUIMessages(request.messages, request.toolCalls),
    tools: request.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      ...(t.parameters ? { parameters: t.parameters } : {}),
    })),
    context: request.context,
  }
  if (request.resume) {
    if (strategy === 'agui' || strategy === 'both') {
      input.resume = [
        {
          interruptId: request.resume.interruptId,
          status: request.resume.status ?? 'resolved',
          payload: request.resume.result,
        },
      ]
    }
    if (strategy === 'langgraph' || strategy === 'both') {
      forwardedProps = { ...forwardedProps, command: { resume: request.resume.result } }
    }
  }
  if (forwardedProps) input.forwardedProps = forwardedProps
  return input
}
