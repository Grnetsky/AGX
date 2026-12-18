import type { AGXCommand } from '@agx-js/core'
import type { Dispatch } from './base'

export type ActionIntent = 'primary' | 'danger' | 'default'

/** A renderer-agnostic action: render a button, call `run()`. */
export interface ExperienceAction<T extends string = string> {
  type: T
  label: string
  intent: ActionIntent
  command: AGXCommand
  disabled?: boolean
  run(): Promise<void>
}

export function action<T extends string>(
  type: T,
  label: string,
  command: AGXCommand,
  dispatch: Dispatch,
  intent: ActionIntent = 'default',
  disabled = false,
): ExperienceAction<T> {
  return { type, label, intent, command, disabled, run: () => dispatch(command) }
}
