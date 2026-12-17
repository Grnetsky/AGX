/**
 * Commands flow UI → AGX → Agent (spec §19).
 *
 * Events describe what happened; commands describe what the user wants.
 */

import type { MessageContent } from './state'
import type { JsonPatchOperation } from './utils/json-patch'

export interface MessageSendPayload {
  content: string | MessageContent[]
  /** Optional explicit id for the optimistic user message. */
  id?: string
  role?: 'user' | 'system'
  metadata?: Record<string, unknown>
  /** If false, the message is only added locally and no run is started. */
  run?: boolean
}

export type AGXCommand =
  | { type: 'MESSAGE_SEND'; payload: MessageSendPayload }
  | { type: 'RUN_START'; input?: Record<string, unknown> }
  | { type: 'RUN_CANCEL'; runId?: string; reason?: string }
  | { type: 'RUN_RETRY'; runId?: string }
  | { type: 'TOOL_CANCEL'; toolCallId: string; reason?: string }
  | { type: 'TOOL_RETRY'; toolCallId: string }
  | { type: 'TOOL_APPROVE'; toolCallId: string }
  | { type: 'TOOL_REJECT'; toolCallId: string; reason?: string }
  | { type: 'TOOL_RESULT'; toolCallId: string; result: unknown; error?: string }
  | { type: 'INTERRUPT_RESOLVE'; interruptId: string; result: unknown }
  | { type: 'INTERRUPT_CANCEL'; interruptId: string }
  | { type: 'UI_UPDATE'; uiId: string; value: unknown }
  | { type: 'UI_SUBMIT'; uiId: string; value: unknown }
  | { type: 'UI_CANCEL'; uiId: string }
  | { type: 'STATE_UPDATE'; state?: unknown; patch?: JsonPatchOperation[] }
  | { type: 'SESSION_RESET'; sessionId?: string; metadata?: Record<string, unknown> }
  | { type: 'SESSION_UPDATE'; title?: string; metadata?: Record<string, unknown> }
  | { type: 'ERROR_DISMISS'; errorId?: string }
  | { type: 'CONNECT' }
  | { type: 'DISCONNECT' }

export type AGXCommandType = AGXCommand['type']
export type AGXCommandOf<T extends AGXCommandType> = Extract<AGXCommand, { type: T }>

export const AGXCommandTypes = [
  'MESSAGE_SEND',
  'RUN_START',
  'RUN_CANCEL',
  'RUN_RETRY',
  'TOOL_CANCEL',
  'TOOL_RETRY',
  'TOOL_APPROVE',
  'TOOL_REJECT',
  'TOOL_RESULT',
  'INTERRUPT_RESOLVE',
  'INTERRUPT_CANCEL',
  'UI_UPDATE',
  'UI_SUBMIT',
  'UI_CANCEL',
  'STATE_UPDATE',
  'SESSION_RESET',
  'SESSION_UPDATE',
  'ERROR_DISMISS',
  'CONNECT',
  'DISCONNECT',
] as const satisfies readonly AGXCommandType[]

/** Small builder helpers so UI code does not hand-craft command objects. */
export const commands = {
  sendMessage: (content: string | MessageContent[], extra: Omit<MessageSendPayload, 'content'> = {}): AGXCommand => ({
    type: 'MESSAGE_SEND',
    payload: { content, ...extra },
  }),
  startRun: (input?: Record<string, unknown>): AGXCommand => ({ type: 'RUN_START', input }),
  cancelRun: (runId?: string, reason?: string): AGXCommand => ({ type: 'RUN_CANCEL', runId, reason }),
  retryRun: (runId?: string): AGXCommand => ({ type: 'RUN_RETRY', runId }),
  cancelTool: (toolCallId: string, reason?: string): AGXCommand => ({ type: 'TOOL_CANCEL', toolCallId, reason }),
  retryTool: (toolCallId: string): AGXCommand => ({ type: 'TOOL_RETRY', toolCallId }),
  approveTool: (toolCallId: string): AGXCommand => ({ type: 'TOOL_APPROVE', toolCallId }),
  rejectTool: (toolCallId: string, reason?: string): AGXCommand => ({ type: 'TOOL_REJECT', toolCallId, reason }),
  toolResult: (toolCallId: string, result: unknown): AGXCommand => ({ type: 'TOOL_RESULT', toolCallId, result }),
  resolveInterrupt: (interruptId: string, result: unknown): AGXCommand => ({ type: 'INTERRUPT_RESOLVE', interruptId, result }),
  cancelInterrupt: (interruptId: string): AGXCommand => ({ type: 'INTERRUPT_CANCEL', interruptId }),
  updateUI: (uiId: string, value: unknown): AGXCommand => ({ type: 'UI_UPDATE', uiId, value }),
  submitUI: (uiId: string, value: unknown): AGXCommand => ({ type: 'UI_SUBMIT', uiId, value }),
  cancelUI: (uiId: string): AGXCommand => ({ type: 'UI_CANCEL', uiId }),
  updateState: (state: unknown): AGXCommand => ({ type: 'STATE_UPDATE', state }),
  patchState: (patch: JsonPatchOperation[]): AGXCommand => ({ type: 'STATE_UPDATE', patch }),
  resetSession: (sessionId?: string): AGXCommand => ({ type: 'SESSION_RESET', sessionId }),
  dismissError: (errorId?: string): AGXCommand => ({ type: 'ERROR_DISMISS', errorId }),
}
