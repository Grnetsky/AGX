import { selectLastRun, selectPendingInterrupts, type AGXError, type AgentState, type AgentStatus } from '@agx-js/core'
import { action, type ExperienceAction } from './actions'
import { createExperience, defineExperience, type ExperienceSource } from './base'
import { getExperienceLabels } from './labels'

export interface AgentExperience {
  status: AgentStatus
  statusLabel: string
  connection: AgentState['connection']
  session: AgentState['session']
  isRunning: boolean
  isWaiting: boolean
  isIdle: boolean
  isBusy: boolean
  hasError: boolean
  activeRunId?: string
  pendingInterruptCount: number
  lastError?: AGXError
  canCancel: boolean
  canRetry: boolean
  actions: ExperienceAction<'stop' | 'retry' | 'reset'>[]
  cancel(): Promise<void>
  retry(): Promise<void>
  reset(): Promise<void>
}

export const agentExperience = defineExperience({
  name: 'agent',
  inputs: (state) =>
    [state.status, state.connection, state.session, state.activeRunId, selectPendingInterrupts(state), state.errors, selectLastRun(state)] as const,
  build: ([status, connection, session, activeRunId, pending, errors, lastRun], _p: void, dispatch): AgentExperience => {
    const L = getExperienceLabels()
    const lastError = errors[errors.length - 1]
    const canCancel = status === 'running' || status === 'waiting'
    const canRetry = !!lastRun && lastRun.status === 'error' && (lastRun.error?.recoverable ?? true)
    const actions: AgentExperience['actions'] = []
    if (canCancel) actions.push(action('stop', L.actions.stop, { type: 'RUN_CANCEL' }, dispatch, 'danger'))
    if (canRetry) actions.push(action('retry', L.actions.retry, { type: 'RUN_RETRY', runId: lastRun!.id }, dispatch, 'primary'))
    actions.push(action('reset', L.actions.reset, { type: 'SESSION_RESET' }, dispatch))
    return {
      status,
      statusLabel: L.status[status] ?? status,
      connection,
      session,
      isRunning: status === 'running',
      isWaiting: status === 'waiting',
      isIdle: status === 'idle' || status === 'completed',
      isBusy: status === 'running' || status === 'waiting' || status === 'connecting',
      hasError: status === 'error',
      activeRunId,
      pendingInterruptCount: pending.length,
      lastError,
      canCancel,
      canRetry,
      actions,
      cancel: () => dispatch({ type: 'RUN_CANCEL' }),
      retry: () => dispatch({ type: 'RUN_RETRY', runId: lastRun?.id }),
      reset: () => dispatch({ type: 'SESSION_RESET' }),
    }
  },
})

export function createAgentExperience(options: { agent: ExperienceSource }) {
  return createExperience(options.agent, agentExperience, undefined)
}

/* ------------------------------------------------------------------ */
/* Errors                                                             */
/* ------------------------------------------------------------------ */

export interface ErrorItemExperience extends AGXError {
  canRetry: boolean
  dismiss(): Promise<void>
  retry(): Promise<void>
}

export interface ErrorExperience {
  errors: ErrorItemExperience[]
  latest?: ErrorItemExperience
  hasErrors: boolean
  dismissAll(): Promise<void>
}

export const errorExperience = defineExperience({
  name: 'errors',
  inputs: (state) => [state.errors, state.runs] as const,
  build: ([errors, runs], _p: void, dispatch): ErrorExperience => {
    const items = errors.map((e): ErrorItemExperience => {
      const run = e.runId ? runs[e.runId] : undefined
      const canRetry = e.recoverable && !!run && run.status === 'error'
      return {
        ...e,
        canRetry,
        dismiss: () => dispatch({ type: 'ERROR_DISMISS', errorId: e.id }),
        retry: async () => {
          await dispatch({ type: 'ERROR_DISMISS', errorId: e.id })
          if (canRetry) await dispatch({ type: 'RUN_RETRY', runId: e.runId })
        },
      }
    })
    return {
      errors: items,
      latest: items[items.length - 1],
      hasErrors: items.length > 0,
      dismissAll: () => dispatch({ type: 'ERROR_DISMISS' }),
    }
  },
})

export function createErrorExperience(options: { agent: ExperienceSource }) {
  return createExperience(options.agent, errorExperience, undefined)
}
