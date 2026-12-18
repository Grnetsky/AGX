import {
  selectInterruptForToolCall,
  selectUIForToolCall,
  stringifyResult,
  type GenerativeUIState,
  type InterruptState,
  type RunStatus,
  type ToolCallState,
} from '@agx-js/core'
import { action, type ExperienceAction } from './actions'
import { createExperience, defineExperience, type ExperienceSource } from './base'
import { getExperienceLabels, humanize } from './labels'

export type ToolActionType = 'approve' | 'reject' | 'cancel' | 'retry'

export interface ToolExperience {
  id: string
  name: string
  /** Human readable tool name. */
  title: string
  status: ToolCallState['status']
  statusLabel: string
  origin: ToolCallState['origin']
  arguments: unknown
  argumentsText: string
  /** Arguments are still streaming in. */
  isStreamingArgs: boolean
  isRunning: boolean
  isDone: boolean
  result: unknown
  resultText: string
  hasResult: boolean
  error?: ToolCallState['error']
  approval?: ToolCallState['approval']
  attempts: number
  /** ms, undefined while running */
  duration?: number
  interrupt?: InterruptState
  /** Generative UI bound to this call (client render-tools). */
  ui?: GenerativeUIState
  toolCall: ToolCallState

  canApprove: boolean
  canReject: boolean
  canCancel: boolean
  canRetry: boolean
  actions: ExperienceAction<ToolActionType>[]

  approve(): Promise<void>
  reject(reason?: string): Promise<void>
  cancel(): Promise<void>
  retry(): Promise<void>
}

export const toolExperience = defineExperience({
  name: 'tool',
  inputs: (state, p: { toolCallId: string }) => {
    const tc = state.toolCalls[p.toolCallId]
    return [
      tc,
      selectInterruptForToolCall(state, p.toolCallId),
      selectUIForToolCall(state, p.toolCallId),
      tc?.runId ? state.runs[tc.runId]?.status : undefined,
    ] as const
  },
  build: ([tc, interrupt, ui, runStatus], _p, dispatch): ToolExperience | undefined => {
    if (!tc) return undefined
    return buildToolExperience(tc, interrupt, ui, runStatus, dispatch)
  },
})

export function buildToolExperience(
  tc: ToolCallState,
  interrupt: InterruptState | undefined,
  ui: GenerativeUIState | undefined,
  runStatus: RunStatus | undefined,
  dispatch: (c: import('@agx-js/core').AGXCommand) => Promise<void>,
): ToolExperience {
  const L = getExperienceLabels()
  const pendingInterrupt = interrupt?.status === 'pending' ? interrupt : undefined
  const awaitingApproval = tc.status === 'interrupted' || tc.approval === 'pending' || !!pendingInterrupt
  const canApprove = awaitingApproval
  const canReject = awaitingApproval
  const canCancel = tc.status === 'pending' || tc.status === 'running' || tc.status === 'interrupted'
  const runActive = runStatus === 'running'
  const canRetry = (tc.status === 'error' || tc.status === 'cancelled') && !runActive && tc.approval !== 'rejected'

  const approveCmd = { type: 'TOOL_APPROVE', toolCallId: tc.id } as const
  const rejectCmd = { type: 'TOOL_REJECT', toolCallId: tc.id } as const
  const cancelCmd = { type: 'TOOL_CANCEL', toolCallId: tc.id } as const
  const retryCmd = { type: 'TOOL_RETRY', toolCallId: tc.id } as const

  const actions: ExperienceAction<ToolActionType>[] = []
  if (canReject) actions.push(action('reject', L.actions.reject, rejectCmd, dispatch, 'danger'))
  if (canApprove) actions.push(action('approve', L.actions.approve, approveCmd, dispatch, 'primary'))
  if (canCancel && !awaitingApproval) actions.push(action('cancel', L.actions.cancel, cancelCmd, dispatch))
  if (canRetry) actions.push(action('retry', L.actions.retry, retryCmd, dispatch, 'primary'))

  const hasResult = tc.result !== undefined
  return {
    id: tc.id,
    name: tc.name,
    title: humanize(tc.name),
    status: tc.status,
    statusLabel: L.toolStatus[tc.status] ?? tc.status,
    origin: tc.origin,
    arguments: tc.arguments,
    argumentsText: tc.argumentsText,
    isStreamingArgs: tc.status === 'pending' && tc.argsCompletedAt === undefined,
    isRunning: tc.status === 'pending' || tc.status === 'running',
    isDone: tc.status === 'completed' || tc.status === 'error' || tc.status === 'cancelled',
    result: tc.result,
    resultText: hasResult ? stringifyResult(tc.result) : '',
    hasResult,
    error: tc.error,
    approval: tc.approval,
    attempts: tc.attempts,
    duration: tc.finishedAt !== undefined ? tc.finishedAt - tc.startedAt : undefined,
    interrupt,
    ui,
    toolCall: tc,
    canApprove,
    canReject,
    canCancel,
    canRetry,
    actions,
    approve: () => dispatch(approveCmd),
    reject: (reason?: string) => dispatch({ ...rejectCmd, reason }),
    cancel: () => dispatch(cancelCmd),
    retry: () => dispatch(retryCmd),
  }
}

/** `createToolExperience({ agent, toolCallId: 'tool_123' })` (spec §11). */
export function createToolExperience(options: { agent: ExperienceSource; toolCallId: string }) {
  return createExperience(options.agent, toolExperience, { toolCallId: options.toolCallId })
}

/* ------------------------------------------------------------------ */
/* Tool call list                                                     */
/* ------------------------------------------------------------------ */

export interface ToolCallListExperience {
  toolCalls: ToolCallState[]
  running: ToolCallState[]
  awaitingApproval: ToolCallState[]
  failed: ToolCallState[]
}

export const toolCallListExperience = defineExperience({
  name: 'tool-list',
  inputs: (state, p: { runId?: string }) => [state.toolCalls, state.order.toolCalls, p.runId ? state.runs[p.runId] : undefined] as const,
  build: ([record, order, run]): ToolCallListExperience => {
    const ids = run ? run.toolCallIds : order
    const toolCalls = ids.map((id) => record[id]).filter((t): t is ToolCallState => !!t)
    return {
      toolCalls,
      running: toolCalls.filter((t) => t.status === 'pending' || t.status === 'running'),
      awaitingApproval: toolCalls.filter((t) => t.status === 'interrupted'),
      failed: toolCalls.filter((t) => t.status === 'error'),
    }
  },
})
