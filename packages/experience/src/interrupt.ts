import {
  selectPendingInterrupts,
  selectUIForInterrupt,
  type AGXCommand,
  type InterruptState,
  type ToolCallState,
} from '@agx-js/core'
import { action, type ExperienceAction } from './actions'
import { createExperience, defineExperience, type Dispatch, type ExperienceSource } from './base'
import { normalizeFormSchema, type FormField } from './form'
import { getExperienceLabels, humanize } from './labels'

export interface InterruptExperience {
  id: string
  type: InterruptState['type']
  title: string
  message: string
  status: InterruptState['status']
  isPending: boolean
  origin: InterruptState['origin']
  /** One action per interrupt action (approve / reject / submit ...). */
  actions: ExperienceAction[]
  /** Form fields when the interrupt requests structured input. */
  fields?: FormField[]
  schema?: unknown
  payload?: unknown
  result?: unknown
  toolCall?: ToolCallState
  isApproval: boolean
  /** Resolve with an arbitrary result. */
  resolve(result: unknown): Promise<void>
  /** Approval shortcut: resolve with 'approve'. */
  approve(): Promise<void>
  /** Approval shortcut: resolve with 'reject'. */
  reject(): Promise<void>
  /** Submit structured input (input/form interrupts). */
  submit(value: unknown): Promise<void>
  cancel(): Promise<void>
}

export function buildInterruptExperience(
  it: InterruptState,
  toolCall: ToolCallState | undefined,
  dispatch: Dispatch,
): InterruptExperience {
  const L = getExperienceLabels()
  const isPending = it.status === 'pending'
  const resolveCmd = (result: unknown): AGXCommand => ({ type: 'INTERRUPT_RESOLVE', interruptId: it.id, result })
  const fields = it.schema ? normalizeFormSchema(it.schema) : undefined
  const hasForm = !!fields && fields.length > 0
  const actions = it.actions
    // form-like interrupts submit through the form; keep only non-submit actions as buttons
    .filter((a) => !(hasForm && a.id === 'submit'))
    .map((a) => {
      const label = a.id === 'approve' ? L.actions.approve : a.id === 'reject' ? L.actions.reject : a.id === 'cancel' ? L.actions.cancel : a.label
      const cmd: AGXCommand = a.id === 'cancel' && hasForm ? { type: 'INTERRUPT_CANCEL', interruptId: it.id } : resolveCmd(a.id)
      return action(a.id, label, cmd, dispatch, a.variant ?? 'default', !isPending)
    })
  return {
    id: it.id,
    type: it.type,
    title: it.title ? humanize(it.title) : it.type === 'approval' ? L.approvalTitle : humanize(it.type),
    message: it.message,
    status: it.status,
    isPending,
    origin: it.origin,
    actions,
    fields,
    schema: it.schema,
    payload: it.payload,
    result: it.result,
    toolCall,
    isApproval: it.type === 'approval',
    resolve: (result) => dispatch(resolveCmd(result)),
    approve: () => dispatch(resolveCmd('approve')),
    reject: () => dispatch(resolveCmd('reject')),
    submit: (value) => dispatch(resolveCmd(value)),
    cancel: () => dispatch({ type: 'INTERRUPT_CANCEL', interruptId: it.id }),
  }
}

export const interruptExperience = defineExperience({
  name: 'interrupt',
  inputs: (state, p: { interruptId: string }) => {
    const it = state.interrupts[p.interruptId]
    return [it, it?.toolCallId ? state.toolCalls[it.toolCallId] : undefined, it ? selectUIForInterrupt(state, it.id) : undefined] as const
  },
  build: ([it, toolCall], _p, dispatch): InterruptExperience | undefined =>
    it ? buildInterruptExperience(it, toolCall, dispatch) : undefined,
})

export function createInterruptExperience(options: { agent: ExperienceSource; interruptId: string }) {
  return createExperience(options.agent, interruptExperience, { interruptId: options.interruptId })
}

/** All pending interrupts (spec §18 HITL). */
export const pendingInterruptsExperience = defineExperience({
  name: 'pending-interrupts',
  inputs: (state) => [selectPendingInterrupts(state), state.toolCalls] as const,
  build: ([pending, toolCalls], _p: void, dispatch): InterruptExperience[] =>
    pending.map((it) => buildInterruptExperience(it, it.toolCallId ? toolCalls[it.toolCallId] : undefined, dispatch)),
})

export function createPendingInterruptsExperience(options: { agent: ExperienceSource }) {
  return createExperience(options.agent, pendingInterruptsExperience, undefined)
}
