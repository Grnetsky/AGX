/**
 * Experience definitions (spec §10, §11).
 *
 * An experience turns raw AgentState into a UI-ready model — status labels,
 * capabilities (canApprove / canCancel...) and bound actions — so renderers
 * never need to understand agent business logic.
 *
 * Experiences are memoised on their inputs, so a live experience only emits
 * a new snapshot when something relevant changed.
 */

import type { AGXCommand, AgentState } from '@agx-js/core'
import { shallowEqual } from '@agx-js/core'

/** The minimal agent surface experiences need (Agent satisfies it). */
export interface ExperienceSource {
  getState(): AgentState
  subscribe(listener: (state: AgentState, prev: AgentState) => void): () => void
  dispatch(command: AGXCommand): Promise<void>
}

export type Dispatch = (command: AGXCommand) => Promise<void>

export interface ExperienceDefinition<P, T, I extends readonly unknown[] = readonly unknown[]> {
  name: string
  /** Extract the inputs the experience depends on. Compared shallowly. */
  inputs(state: AgentState, params: P): I
  /** Build the experience model from inputs. */
  build(inputs: I, params: P, dispatch: Dispatch, state: AgentState): T
}

export function defineExperience<P, T, I extends readonly unknown[]>(
  def: ExperienceDefinition<P, T, I>,
): ExperienceDefinition<P, T, I> {
  return def
}

/** One-off computation (no memoisation). */
export function computeExperience<P, T, I extends readonly unknown[]>(
  def: ExperienceDefinition<P, T, I>,
  state: AgentState,
  params: P,
  dispatch: Dispatch,
): T {
  return def.build(def.inputs(state, params), params, dispatch, state)
}

/** A memoised selector bound to a definition + params. */
export function createExperienceSelector<P, T, I extends readonly unknown[]>(
  def: ExperienceDefinition<P, T, I>,
  params: P,
  dispatch: Dispatch,
): (state: AgentState) => T {
  let lastInputs: I | undefined
  let last: T
  return (state) => {
    const inputs = def.inputs(state, params)
    if (lastInputs && shallowEqual(lastInputs, inputs)) return last
    lastInputs = inputs
    last = def.build(inputs, params, dispatch, state)
    return last
  }
}

export interface ExperienceStore<T> {
  getSnapshot(): T
  subscribe(listener: (value: T) => void): () => void
  destroy(): void
}

/**
 * A live experience: `getSnapshot()` is referentially stable between
 * relevant changes (works directly with React's useSyncExternalStore).
 */
export function createExperience<P, T, I extends readonly unknown[]>(
  source: ExperienceSource,
  def: ExperienceDefinition<P, T, I>,
  params: P,
): ExperienceStore<T> {
  const dispatch: Dispatch = (c) => source.dispatch(c)
  const select = createExperienceSelector(def, params, dispatch)
  let current = select(source.getState())
  const listeners = new Set<(value: T) => void>()
  let unsubscribe: (() => void) | undefined

  const ensure = () => {
    if (unsubscribe) return
    unsubscribe = source.subscribe((state) => {
      const next = select(state)
      if (next === current) return
      current = next
      for (const l of [...listeners]) l(next)
    })
  }

  return {
    getSnapshot() {
      // refresh lazily when nobody is subscribed
      if (!unsubscribe) current = select(source.getState())
      return current
    },
    subscribe(listener) {
      listeners.add(listener)
      ensure()
      current = select(source.getState())
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && unsubscribe) {
          unsubscribe()
          unsubscribe = undefined
        }
      }
    },
    destroy() {
      listeners.clear()
      unsubscribe?.()
      unsubscribe = undefined
    },
  }
}

/** A small observable value container used by stateful controllers (composer, form). */
export class Observable<T> {
  private listeners = new Set<(value: T) => void>()
  constructor(private value: T) {}
  get(): T {
    return this.value
  }
  set(next: T): void {
    if (Object.is(next, this.value)) return
    this.value = next
    for (const l of [...this.listeners]) l(next)
  }
  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  get size(): number {
    return this.listeners.size
  }
}
