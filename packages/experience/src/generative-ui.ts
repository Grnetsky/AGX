import type { AGXCommand, GenerativeUIState } from '@agx-js/core'
import { createExperience, defineExperience, type ExperienceSource } from './base'
import { normalizeFormSchema, type FormField } from './form'

export interface GenerativeUIExperience {
  id: string
  /** 'form' | 'card' | 'table' | custom component name */
  type: string
  status: GenerativeUIState['status']
  isActive: boolean
  props: Record<string, unknown>
  schema?: unknown
  /** Normalised fields when the UI carries a form-like schema. */
  fields?: FormField[]
  value?: unknown
  title?: string
  description?: string
  submitLabel?: string
  toolCallId?: string
  interruptId?: string
  ui: GenerativeUIState
  submit(value: unknown): Promise<void>
  update(value: unknown): Promise<void>
  cancel(): Promise<void>
}

const FORM_TYPES = new Set(['form', 'input', 'confirm', 'select', 'choice'])

export const generativeUIExperience = defineExperience({
  name: 'generative-ui',
  inputs: (state, p: { uiId: string }) => [state.ui[p.uiId]] as const,
  build: ([ui], _p, dispatch): GenerativeUIExperience | undefined => {
    if (!ui) return undefined
    const fields = ui.schema && (FORM_TYPES.has(ui.type) || !!ui.schema) ? normalizeFormSchema(ui.schema) : undefined
    const send = (c: AGXCommand) => dispatch(c)
    const p = ui.props
    return {
      id: ui.id,
      type: ui.type,
      status: ui.status,
      isActive: ui.status === 'active',
      props: p,
      schema: ui.schema,
      fields: fields && fields.length ? fields : undefined,
      value: ui.value,
      title: typeof p.title === 'string' ? p.title : undefined,
      description: typeof p.description === 'string' ? p.description : typeof p.message === 'string' ? p.message : undefined,
      submitLabel: typeof p.submitLabel === 'string' ? p.submitLabel : undefined,
      toolCallId: ui.toolCallId,
      interruptId: ui.interruptId,
      ui,
      submit: (value) => send({ type: 'UI_SUBMIT', uiId: ui.id, value }),
      update: (value) => send({ type: 'UI_UPDATE', uiId: ui.id, value }),
      cancel: () => send({ type: 'UI_CANCEL', uiId: ui.id }),
    }
  },
})

export function createGenerativeUIExperience(options: { agent: ExperienceSource; uiId: string }) {
  return createExperience(options.agent, generativeUIExperience, { uiId: options.uiId })
}
