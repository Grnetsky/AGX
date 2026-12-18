/**
 * AG-UI event → AGX event translation.
 *
 * Stateful (one translator per run): it expands chunk events into
 * start/content/end triples, remaps server run ids onto the client run id,
 * tracks open reasoning blocks and known activities.
 */

import {
  createAGXError,
  ErrorCodes,
  generateId,
  type AGXEventInit,
  type InterruptInit,
  type MessageContent,
  type MessageInit,
  type UIInit,
} from '@agx-js/core'
import type { AGUIBaseEvent, AGUIContentPart, AGUIInterrupt, AGUIMessage } from './types'

export type CustomEventMapper = (name: string, value: unknown, event: AGUIBaseEvent) => AGXEventInit[] | null | undefined

export interface TranslatorOptions {
  /** Client run id; events are attributed to it. */
  runId?: string
  /** Map CUSTOM events to AGX events. Return undefined to use the built-in mapping. */
  customEvents?: CustomEventMapper
  /** Names of CUSTOM events treated as interrupts (default: on_interrupt, interrupt, agx.interrupt). */
  interruptEventNames?: string[]
  /** Names of CUSTOM events treated as generative UI (default: agx.ui, generative_ui, render_ui, ui). */
  uiEventNames?: string[]
  /** Clock (testing). */
  now?: () => number
}

const DEFAULT_INTERRUPT_NAMES = ['on_interrupt', 'interrupt', 'agx.interrupt']
const DEFAULT_UI_NAMES = ['agx.ui', 'generative_ui', 'render_ui', 'ui']

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function parseMaybeJson(v: unknown): unknown {
  if (typeof v !== 'string') return v
  const t = v.trim()
  if (!(t.startsWith('{') || t.startsWith('['))) return v
  try {
    return JSON.parse(t)
  } catch {
    return v
  }
}

export function partsToText(content: string | AGUIContentPart[] | undefined): string {
  if (content === undefined) return ''
  if (typeof content === 'string') return content
  return content.map((p) => (p.type === 'text' ? p.text : '')).join('')
}

export function aguiPartsToContent(content: string | AGUIContentPart[] | undefined): MessageContent[] {
  if (content === undefined) return []
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  const out: MessageContent[] = []
  for (const p of content) {
    if (p.type === 'text') out.push({ type: 'text', text: p.text })
    else if (p.type === 'image') {
      const url = p.source.type === 'data' ? `data:${p.source.mimeType};base64,${p.source.value}` : p.source.value
      out.push({ type: 'image', url, mimeType: p.source.mimeType })
    } else {
      out.push({
        type: 'file',
        name: (p.metadata as { name?: string } | undefined)?.name ?? p.type,
        url: p.source.type === 'data' ? undefined : p.source.value,
        data: p.source.type === 'data' ? p.source.value : undefined,
        mimeType: p.source.mimeType,
      })
    }
  }
  return out
}

/** Infer an AGX interrupt type from an AG-UI interrupt reason. */
export function interruptTypeFromReason(reason: string | undefined, hasSchema: boolean): string {
  const r = (reason ?? '').toLowerCase()
  if (/approv|confirm|permission|consent/.test(r)) return 'approval'
  if (/form/.test(r)) return 'form'
  if (/choice|select|option/.test(r)) return 'choice'
  if (/input|question|clarif|human/.test(r) || hasSchema) return 'input'
  return reason || 'approval'
}

export function interruptFromAGUI(i: AGUIInterrupt): InterruptInit {
  const meta = (i.metadata ?? {}) as { actions?: Array<string | { id: string; label: string }>; title?: string; payload?: unknown }
  return {
    id: i.id,
    type: interruptTypeFromReason(i.reason, !!i.responseSchema),
    message: i.message ?? i.reason,
    title: meta.title,
    toolCallId: i.toolCallId,
    schema: i.responseSchema,
    actions: meta.actions,
    payload: i,
    origin: 'agent',
  }
}

/** Builds an interrupt from loosely-shaped CUSTOM payloads (LangGraph `on_interrupt`, etc.). */
export function interruptFromCustomValue(value: unknown): InterruptInit {
  const v = parseMaybeJson(value)
  if (typeof v === 'string') return { id: generateId('interrupt'), type: 'input', message: v, payload: value, origin: 'agent' }
  const o = (v ?? {}) as Record<string, unknown>
  const inner = (Array.isArray(o.value) ? o.value[0] : o.value) as Record<string, unknown> | string | undefined
  const src = inner && typeof inner === 'object' ? { ...o, ...inner } : o
  const message =
    str(src.message) ?? str(src.question) ?? str(src.prompt) ?? str(src.description) ?? (typeof inner === 'string' ? inner : '')
  const schema = src.schema ?? src.responseSchema
  return {
    id: str(src.id) ?? str(o.id) ?? generateId('interrupt'),
    type:
      str(src.type) ??
      (str(src.reason)
        ? interruptTypeFromReason(str(src.reason), !!schema)
        : src.question !== undefined || src.prompt !== undefined || schema
          ? 'input'
          : 'approval'),
    title: str(src.title),
    message,
    actions: Array.isArray(src.actions) ? (src.actions as InterruptInit['actions']) : undefined,
    schema,
    toolCallId: str(src.toolCallId) ?? str(src.tool_call_id),
    payload: value,
    origin: 'agent',
  }
}

export function uiFromCustomValue(value: unknown): UIInit | undefined {
  const v = parseMaybeJson(value)
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const type = str(o.type) ?? str(o.component) ?? str(o.name)
  if (!type) return undefined
  return {
    id: str(o.id) ?? generateId('ui'),
    type,
    schema: o.schema,
    props: (o.props as Record<string, unknown>) ?? (o.data as Record<string, unknown>) ?? {},
    value: o.value,
    messageId: str(o.messageId),
  }
}

export function messagesFromAGUI(messages: AGUIMessage[]): { messages: MessageInit[]; activities: AGXEventInit[] } {
  const out: MessageInit[] = []
  const activities: AGXEventInit[] = []
  for (const m of messages) {
    switch (m.role) {
      case 'activity':
        activities.push({
          type: 'ACTIVITY_STARTED',
          payload: { activityId: m.id, activityType: m.activityType, content: m.content },
        })
        break
      case 'reasoning':
        out.push({
          id: m.id,
          role: 'assistant',
          content: [{ type: 'reasoning', id: m.id, text: m.content, status: 'completed' }],
        })
        break
      case 'assistant':
        out.push({
          id: m.id,
          role: 'assistant',
          name: m.name,
          content: m.content ?? '',
          toolCalls: m.toolCalls?.map((tc) => ({ id: tc.id, name: tc.function.name, argumentsText: tc.function.arguments })),
        })
        break
      case 'tool':
        out.push({ id: m.id, role: 'tool', toolCallId: m.toolCallId, content: partsToText(m.content) })
        break
      case 'user':
        out.push({ id: m.id, role: 'user', name: m.name, content: aguiPartsToContent(m.content) })
        break
      case 'developer':
      case 'system':
        out.push({ id: m.id, role: 'system', name: m.name, content: m.content })
        break
      default:
        break
    }
  }
  return { messages: out, activities }
}

/* ------------------------------------------------------------------ */

export class AGUITranslator {
  private readonly runIdMap = new Map<string, string>()
  private openTextChunk?: string
  private openToolChunk?: string
  private openReasoningChunk?: string
  private readonly openReasoning = new Set<string>()
  private legacyThinkingId?: string
  private readonly knownActivities = new Set<string>()
  private readonly interruptNames: Set<string>
  private readonly uiNames: Set<string>
  private readonly now: () => number

  constructor(private readonly options: TranslatorOptions = {}) {
    this.interruptNames = new Set(options.interruptEventNames ?? DEFAULT_INTERRUPT_NAMES)
    this.uiNames = new Set(options.uiEventNames ?? DEFAULT_UI_NAMES)
    this.now = options.now ?? Date.now
  }

  get runId(): string | undefined {
    return this.options.runId
  }

  private mapRunId(serverRunId: string | undefined): string {
    if (!serverRunId) return this.options.runId ?? generateId('run')
    if (!this.options.runId) return serverRunId
    // first run id seen maps onto the client run id
    if (!this.runIdMap.has(serverRunId)) {
      this.runIdMap.set(serverRunId, this.runIdMap.size === 0 ? this.options.runId : serverRunId)
    }
    return this.runIdMap.get(serverRunId)!
  }

  /** Close any chunk-mode message still open (call at end of stream). */
  finish(): AGXEventInit[] {
    return this.closeChunks()
  }

  private closeChunks(except?: 'text' | 'tool' | 'reasoning'): AGXEventInit[] {
    const out: AGXEventInit[] = []
    if (except !== 'text' && this.openTextChunk) {
      out.push({ type: 'MESSAGE_END', payload: { messageId: this.openTextChunk } })
      this.openTextChunk = undefined
    }
    if (except !== 'tool' && this.openToolChunk) {
      out.push({ type: 'TOOL_CALL_END', payload: { toolCallId: this.openToolChunk } })
      this.openToolChunk = undefined
    }
    if (except !== 'reasoning' && this.openReasoningChunk) {
      out.push({ type: 'REASONING_END', payload: { reasoningId: this.openReasoningChunk } })
      this.openReasoning.delete(this.openReasoningChunk)
      this.openReasoningChunk = undefined
    }
    return out
  }

  translate(event: AGUIBaseEvent): AGXEventInit[] {
    const chunkKind =
      event.type === 'TEXT_MESSAGE_CHUNK'
        ? 'text'
        : event.type === 'TOOL_CALL_CHUNK'
          ? 'tool'
          : event.type === 'REASONING_MESSAGE_CHUNK'
            ? 'reasoning'
            : undefined
    const pre = this.closeChunks(chunkKind)
    const out = this.translateInner(event)
    const ts = typeof event.timestamp === 'number' ? event.timestamp : this.now()
    const runId = this.options.runId
    return [...pre, ...out].map((e) => {
      const withMeta = { ...e, timestamp: e.timestamp ?? ts, source: e.source ?? 'agent', runId: e.runId ?? runId } as AGXEventInit
      return withMeta
    })
  }

  private translateInner(e: AGUIBaseEvent): AGXEventInit[] {
    switch (e.type) {
      /* ------------------------------ lifecycle ------------------------------ */
      case 'RUN_STARTED': {
        const runId = this.mapRunId(str(e.runId))
        return [
          {
            type: 'RUN_STARTED',
            runId,
            payload: { runId, threadId: str(e.threadId), parentRunId: str(e.parentRunId), input: e.input },
          },
        ]
      }
      case 'RUN_FINISHED': {
        const runId = this.mapRunId(str(e.runId))
        const out: AGXEventInit[] = [...this.closeOpenReasoning()]
        const outcome = e.outcome as { type?: string; interrupts?: AGUIInterrupt[] } | undefined
        if (outcome?.type === 'interrupt') {
          for (const i of outcome.interrupts ?? []) {
            out.push({ type: 'INTERRUPT_REQUESTED', runId, payload: { interrupt: interruptFromAGUI(i) } })
          }
        }
        if (outcome?.type === 'cancelled') {
          out.push({ type: 'RUN_CANCELLED', runId, payload: { runId } })
          return out
        }
        out.push({ type: 'RUN_FINISHED', runId, payload: { runId, result: e.result, usage: e.usage } })
        return out
      }
      case 'RUN_ERROR': {
        const runId = this.options.runId
        return [
          ...this.closeOpenReasoning(),
          {
            type: 'RUN_ERROR',
            runId,
            payload: {
              runId,
              error: createAGXError({
                code: str(e.code) ?? ErrorCodes.AGENT,
                message: str(e.message) ?? 'Agent run failed',
                source: 'agent',
                recoverable: true,
                runId,
                cause: e,
              }),
            },
          },
        ]
      }
      case 'STEP_STARTED':
        return [{ type: 'STEP_STARTED', payload: { name: str(e.stepName) ?? 'step' } }]
      case 'STEP_FINISHED':
        return [{ type: 'STEP_FINISHED', payload: { name: str(e.stepName) ?? 'step' } }]

      /* ------------------------------- messages ------------------------------ */
      case 'TEXT_MESSAGE_START': {
        const role = str(e.role)
        return [
          {
            type: 'MESSAGE_STARTED',
            payload: {
              messageId: String(e.messageId),
              role: role === 'developer' ? 'system' : ((role as 'assistant' | 'user' | 'system' | undefined) ?? 'assistant'),
              name: str(e.name),
            },
          },
        ]
      }
      case 'TEXT_MESSAGE_CONTENT':
        return [{ type: 'MESSAGE_CONTENT', payload: { messageId: String(e.messageId), delta: str(e.delta) ?? '' } }]
      case 'TEXT_MESSAGE_END':
        return [{ type: 'MESSAGE_END', payload: { messageId: String(e.messageId) } }]
      case 'TEXT_MESSAGE_CHUNK': {
        const out: AGXEventInit[] = []
        const id = str(e.messageId) ?? this.openTextChunk ?? generateId('msg')
        if (this.openTextChunk && this.openTextChunk !== id) {
          out.push({ type: 'MESSAGE_END', payload: { messageId: this.openTextChunk } })
          this.openTextChunk = undefined
        }
        if (!this.openTextChunk) {
          const role = str(e.role)
          out.push({
            type: 'MESSAGE_STARTED',
            payload: { messageId: id, role: role === 'developer' ? 'system' : ((role as 'assistant') ?? 'assistant'), name: str(e.name) },
          })
          this.openTextChunk = id
        }
        if (str(e.delta)) out.push({ type: 'MESSAGE_CONTENT', payload: { messageId: id, delta: str(e.delta)! } })
        return out
      }

      /* ------------------------------- reasoning ----------------------------- */
      case 'REASONING_START':
        return []
      case 'REASONING_MESSAGE_START': {
        const id = String(e.messageId)
        this.openReasoning.add(id)
        return [{ type: 'REASONING_STARTED', payload: { reasoningId: id } }]
      }
      case 'REASONING_MESSAGE_CONTENT':
        return [{ type: 'REASONING_CONTENT', payload: { reasoningId: String(e.messageId), delta: str(e.delta) ?? '' } }]
      case 'REASONING_MESSAGE_END': {
        const id = String(e.messageId)
        this.openReasoning.delete(id)
        return [{ type: 'REASONING_END', payload: { reasoningId: id } }]
      }
      case 'REASONING_MESSAGE_CHUNK': {
        const out: AGXEventInit[] = []
        const id = str(e.messageId) ?? this.openReasoningChunk ?? generateId('reasoning')
        if (this.openReasoningChunk && this.openReasoningChunk !== id) {
          out.push({ type: 'REASONING_END', payload: { reasoningId: this.openReasoningChunk } })
          this.openReasoning.delete(this.openReasoningChunk)
          this.openReasoningChunk = undefined
        }
        if (!this.openReasoningChunk) {
          out.push({ type: 'REASONING_STARTED', payload: { reasoningId: id } })
          this.openReasoningChunk = id
          this.openReasoning.add(id)
        }
        if (str(e.delta)) out.push({ type: 'REASONING_CONTENT', payload: { reasoningId: id, delta: str(e.delta)! } })
        return out
      }
      case 'REASONING_END':
        return this.closeOpenReasoning()
      case 'REASONING_ENCRYPTED_VALUE':
        return [{ type: 'RAW', payload: { event: e, source: 'agui' } }]

      /* legacy thinking */
      case 'THINKING_START':
        this.legacyThinkingId = generateId('thinking')
        this.openReasoning.add(this.legacyThinkingId)
        return [{ type: 'REASONING_STARTED', payload: { reasoningId: this.legacyThinkingId, title: str(e.title) } }]
      case 'THINKING_TEXT_MESSAGE_START':
        if (!this.legacyThinkingId) {
          this.legacyThinkingId = generateId('thinking')
          this.openReasoning.add(this.legacyThinkingId)
          return [{ type: 'REASONING_STARTED', payload: { reasoningId: this.legacyThinkingId } }]
        }
        return []
      case 'THINKING_TEXT_MESSAGE_CONTENT':
        if (!this.legacyThinkingId) return []
        return [{ type: 'REASONING_CONTENT', payload: { reasoningId: this.legacyThinkingId, delta: str(e.delta) ?? '' } }]
      case 'THINKING_TEXT_MESSAGE_END':
        return []
      case 'THINKING_END': {
        const id = this.legacyThinkingId
        this.legacyThinkingId = undefined
        if (!id) return []
        this.openReasoning.delete(id)
        return [{ type: 'REASONING_END', payload: { reasoningId: id } }]
      }

      /* ------------------------------ tool calls ----------------------------- */
      case 'TOOL_CALL_START':
        return [
          {
            type: 'TOOL_CALL_STARTED',
            payload: { toolCallId: String(e.toolCallId), name: String(e.toolCallName), messageId: str(e.parentMessageId) },
          },
        ]
      case 'TOOL_CALL_ARGS':
        return [{ type: 'TOOL_CALL_ARGS', payload: { toolCallId: String(e.toolCallId), delta: str(e.delta) ?? '' } }]
      case 'TOOL_CALL_END':
        return [{ type: 'TOOL_CALL_END', payload: { toolCallId: String(e.toolCallId) } }]
      case 'TOOL_CALL_CHUNK': {
        const out: AGXEventInit[] = []
        const id = str(e.toolCallId) ?? this.openToolChunk
        if (!id) return []
        if (this.openToolChunk && this.openToolChunk !== id) {
          out.push({ type: 'TOOL_CALL_END', payload: { toolCallId: this.openToolChunk } })
          this.openToolChunk = undefined
        }
        if (!this.openToolChunk) {
          out.push({
            type: 'TOOL_CALL_STARTED',
            payload: { toolCallId: id, name: str(e.toolCallName) ?? 'tool', messageId: str(e.parentMessageId) },
          })
          this.openToolChunk = id
        }
        if (str(e.delta)) out.push({ type: 'TOOL_CALL_ARGS', payload: { toolCallId: id, delta: str(e.delta)! } })
        return out
      }
      case 'TOOL_CALL_RESULT':
        return [
          {
            type: 'TOOL_CALL_RESULT',
            payload: {
              toolCallId: String(e.toolCallId),
              messageId: str(e.messageId),
              result: partsToText(e.content as string | AGUIContentPart[]),
            },
          },
        ]

      /* ------------------------------ state / snapshots ---------------------- */
      case 'STATE_SNAPSHOT':
        return [{ type: 'STATE_SNAPSHOT', payload: { state: e.snapshot } }]
      case 'STATE_DELTA':
        return [{ type: 'STATE_DELTA', payload: { patch: (e.delta as never[]) ?? [] } }]
      case 'MESSAGES_SNAPSHOT': {
        const { messages, activities } = messagesFromAGUI((e.messages as AGUIMessage[]) ?? [])
        for (const a of activities) {
          if (a.type === 'ACTIVITY_STARTED') this.knownActivities.add(a.payload.activityId)
        }
        return [{ type: 'MESSAGES_SNAPSHOT', payload: { messages } }, ...activities]
      }

      /* ------------------------------ activities ----------------------------- */
      case 'ACTIVITY_SNAPSHOT': {
        const id = String(e.messageId)
        const content = (e.content ?? {}) as Record<string, unknown>
        const activityType = str(e.activityType) ?? 'activity'
        const title = str(content.title)
        const progress = typeof content.progress === 'number' ? content.progress : undefined
        const out: AGXEventInit[] = []
        if (!this.knownActivities.has(id)) {
          this.knownActivities.add(id)
          out.push({ type: 'ACTIVITY_STARTED', payload: { activityId: id, activityType, content, title, progress } })
        } else {
          if (e.replace === false) return []
          out.push({ type: 'ACTIVITY_UPDATED', payload: { activityId: id, activityType, content, replace: true, title, progress } })
        }
        const status = str(content.status)
        if (status === 'completed' || status === 'done' || status === 'error' || status === 'failed') {
          out.push({ type: 'ACTIVITY_END', payload: { activityId: id, status: status === 'error' || status === 'failed' ? 'error' : 'completed' } })
        }
        return out
      }
      case 'ACTIVITY_DELTA': {
        const id = String(e.messageId)
        const out: AGXEventInit[] = []
        if (!this.knownActivities.has(id)) {
          this.knownActivities.add(id)
          out.push({ type: 'ACTIVITY_STARTED', payload: { activityId: id, activityType: str(e.activityType) ?? 'activity', content: {} } })
        }
        out.push({ type: 'ACTIVITY_UPDATED', payload: { activityId: id, activityType: str(e.activityType), patch: (e.patch as never[]) ?? [] } })
        return out
      }

      /* ------------------------------- subagents ----------------------------- */
      case 'SUBAGENT_STARTED': {
        const id = `subagent_${String(e.subagentRunId)}`
        this.knownActivities.add(id)
        return [
          {
            type: 'ACTIVITY_STARTED',
            payload: {
              activityId: id,
              activityType: 'subagent',
              title: str(e.name),
              content: { description: e.description, parentToolCallId: e.parentToolCallId, subagentRunId: e.subagentRunId },
              messageId: str(e.parentMessageId),
            },
          },
        ]
      }
      case 'SUBAGENT_FINISHED': {
        const id = `subagent_${String(e.subagentRunId)}`
        const outcome = e.outcome as { type?: string } | undefined
        return [
          { type: 'ACTIVITY_UPDATED', payload: { activityId: id, content: { result: e.result, outcome: outcome?.type ?? 'success' } } },
          { type: 'ACTIVITY_END', payload: { activityId: id, status: 'completed' } },
        ]
      }
      case 'SUBAGENT_ERROR': {
        const id = `subagent_${String(e.subagentRunId)}`
        return [
          { type: 'ACTIVITY_UPDATED', payload: { activityId: id, content: { error: e.message, code: e.code } } },
          { type: 'ACTIVITY_END', payload: { activityId: id, status: 'error' } },
        ]
      }

      /* ------------------------------ custom / raw --------------------------- */
      case 'CUSTOM': {
        const name = String(e.name)
        const value = e.value
        const mapped = this.options.customEvents?.(name, value, e)
        if (mapped) return mapped
        const base: AGXEventInit = { type: 'CUSTOM', payload: { name, value } }
        if (this.interruptNames.has(name)) {
          return [base, { type: 'INTERRUPT_REQUESTED', payload: { interrupt: interruptFromCustomValue(value) } }]
        }
        if (this.uiNames.has(name)) {
          const ui = uiFromCustomValue(value)
          return ui ? [base, { type: 'UI_RENDER', payload: { ui } }] : [base]
        }
        return [base]
      }
      case 'RAW':
        return [{ type: 'RAW', payload: { event: e.event, source: str(e.source) } }]

      default:
        return [{ type: 'RAW', payload: { event: e, source: 'agui:unknown' } }]
    }
  }

  private closeOpenReasoning(): AGXEventInit[] {
    const out: AGXEventInit[] = []
    for (const id of this.openReasoning) out.push({ type: 'REASONING_END', payload: { reasoningId: id } })
    this.openReasoning.clear()
    this.openReasoningChunk = undefined
    this.legacyThinkingId = undefined
    return out
  }
}
