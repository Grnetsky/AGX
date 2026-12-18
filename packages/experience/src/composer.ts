/**
 * Composer controller: a framework-agnostic input model.
 *
 * Holds the draft text + attachments and derives `canSubmit` / `canStop`
 * from the agent status. Every renderer binds to the same controller, so a
 * React composer and a <agx-composer> element behave identically.
 */

import type { AgentStatus, MessageContent } from '@agx-js/core'
import { Observable, type ExperienceSource } from './base'
import { getExperienceLabels } from './labels'

export interface ComposerAttachment {
  id: string
  name: string
  mimeType?: string
  size?: number
  /** URL (http(s), blob:, data:) */
  url?: string
  /** base64 payload */
  data?: string
}

export interface ComposerSnapshot {
  value: string
  attachments: ComposerAttachment[]
  status: AgentStatus
  isRunning: boolean
  isWaiting: boolean
  disabled: boolean
  canSubmit: boolean
  canStop: boolean
  placeholder: string
  submitLabel: string
  stopLabel: string
}

export interface ComposerOptions {
  agent: ExperienceSource
  /** Allow sending while a run is active (default false). */
  allowSendWhileRunning?: boolean
  /** Allow sending while the agent waits on an interrupt (default false). */
  allowSendWhileWaiting?: boolean
  placeholder?: string
  initialValue?: string
  maxLength?: number
  /** Transform content before sending. */
  transform?: (content: MessageContent[]) => MessageContent[]
}

export interface ComposerController {
  getSnapshot(): ComposerSnapshot
  subscribe(listener: (snapshot: ComposerSnapshot) => void): () => void
  setValue(value: string): void
  addAttachment(attachment: Omit<ComposerAttachment, 'id'> & { id?: string }): void
  removeAttachment(id: string): void
  clear(): void
  /** Sends the draft. Resolves to false if nothing was sent. */
  submit(): Promise<boolean>
  stop(): Promise<void>
  /**
   * Keyboard helper: Enter submits, Shift+Enter inserts a newline, IME
   * composition is respected. Returns true when the event was handled
   * (caller should preventDefault).
   */
  handleKeyDown(event: { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number }): boolean
  destroy(): void
}

let attachmentSeq = 0

export function createComposer(options: ComposerOptions): ComposerController {
  const { agent } = options
  let value = options.initialValue ?? ''
  let attachments: ComposerAttachment[] = []

  const compute = (): ComposerSnapshot => {
    const L = getExperienceLabels()
    const status = agent.getState().status
    const isRunning = status === 'running'
    const isWaiting = status === 'waiting'
    const blocked = (isRunning && !options.allowSendWhileRunning) || (isWaiting && !options.allowSendWhileWaiting)
    const hasContent = value.trim().length > 0 || attachments.length > 0
    return {
      value,
      attachments,
      status,
      isRunning,
      isWaiting,
      disabled: blocked,
      canSubmit: hasContent && !blocked && status !== 'connecting',
      canStop: isRunning,
      placeholder: isRunning
        ? L.composer.placeholderRunning
        : isWaiting
          ? L.composer.placeholderWaiting
          : options.placeholder ?? L.composer.placeholder,
      submitLabel: L.actions.send,
      stopLabel: L.actions.stop,
    }
  }

  const state = new Observable<ComposerSnapshot>(compute())
  const refresh = () => {
    const next = compute()
    const cur = state.get()
    const changed = (Object.keys(next) as (keyof ComposerSnapshot)[]).some((k) => !Object.is(next[k], cur[k]))
    if (changed) state.set(next)
  }
  const unsubscribe = agent.subscribe((s, prev) => {
    if (s.status !== prev.status) refresh()
  })

  const controller: ComposerController = {
    getSnapshot: () => state.get(),
    subscribe: (l) => state.subscribe(l),
    setValue(next) {
      value = options.maxLength ? next.slice(0, options.maxLength) : next
      refresh()
    },
    addAttachment(a) {
      attachments = [...attachments, { ...a, id: a.id ?? `att_${++attachmentSeq}` }]
      refresh()
    },
    removeAttachment(id) {
      attachments = attachments.filter((a) => a.id !== id)
      refresh()
    },
    clear() {
      value = ''
      attachments = []
      refresh()
    },
    async submit() {
      const snap = state.get()
      if (!snap.canSubmit) return false
      let content: MessageContent[] = []
      const text = value.trim()
      if (text) content.push({ type: 'text', text })
      for (const a of attachments) {
        if (a.mimeType?.startsWith('image/') && (a.url || a.data)) {
          content.push({ type: 'image', url: a.url ?? `data:${a.mimeType};base64,${a.data}`, mimeType: a.mimeType, alt: a.name })
        } else {
          content.push({ type: 'file', name: a.name, url: a.url, data: a.data, mimeType: a.mimeType, size: a.size })
        }
      }
      if (options.transform) content = options.transform(content)
      value = ''
      attachments = []
      refresh()
      void agent.dispatch({ type: 'MESSAGE_SEND', payload: { content } })
      return true
    },
    stop: () => agent.dispatch({ type: 'RUN_CANCEL' }),
    handleKeyDown(e) {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return false
      void controller.submit()
      return true
    },
    destroy() {
      unsubscribe()
    },
  }
  return controller
}

/** Reads a browser File into an attachment (data URL for images, base64 otherwise). */
export async function fileToAttachment(file: { name: string; type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }): Promise<Omit<ComposerAttachment, 'id'>> {
  const buf = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < buf.length; i += 0x8000) binary += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  const data = typeof btoa === 'function' ? btoa(binary) : (globalThis as unknown as { Buffer: { from(b: Uint8Array): { toString(e: string): string } } }).Buffer.from(buf).toString('base64')
  return { name: file.name, mimeType: file.type || 'application/octet-stream', size: file.size, data }
}
