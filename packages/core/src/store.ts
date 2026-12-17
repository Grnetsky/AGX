/**
 * Minimal framework-agnostic store (spec §20).
 *
 * Not bound to Redux / Zustand. Renderers adapt it to their reactivity system
 * (React `useSyncExternalStore`, Vue `shallowRef`, custom elements...).
 */

import { Emitter } from './utils/emitter'

export type StateListener<S> = (state: S, prevState: S) => void

/**
 * When listeners are notified:
 *  - 'sync': after every state change (deterministic, default)
 *  - 'microtask': coalesced per microtask (great for high-frequency streaming)
 *  - function: custom scheduler, e.g. `cb => requestAnimationFrame(cb)`
 */
export type NotifyScheduler = 'sync' | 'microtask' | ((flush: () => void) => void)

export interface Store<S> {
  getState(): S
  setState(next: S): void
  subscribe(listener: StateListener<S>): () => void
  /** Flush pending notifications immediately (no-op in sync mode). */
  flush(): void
}

export function createStore<S>(initial: S, scheduler: NotifyScheduler = 'sync'): Store<S> {
  let state = initial
  let lastNotified = initial
  let scheduled = false
  const listeners = new Emitter<[S, S]>()

  const flush = () => {
    scheduled = false
    if (Object.is(state, lastNotified)) return
    const prev = lastNotified
    lastNotified = state
    listeners.emit(state, prev)
  }

  const schedule = () => {
    if (scheduler === 'sync') return flush()
    if (scheduled) return
    scheduled = true
    if (scheduler === 'microtask') queueMicrotask(flush)
    else scheduler(flush)
  }

  return {
    getState: () => state,
    setState(next) {
      if (Object.is(next, state)) return
      state = next
      schedule()
    },
    subscribe: (listener) => listeners.on(listener),
    flush,
  }
}

/**
 * Subscribe to a derived slice; the listener only fires when the selected
 * value changes according to `equals`.
 */
export function subscribeSelector<S, T>(
  store: Pick<Store<S>, 'getState' | 'subscribe'>,
  selector: (state: S) => T,
  listener: (value: T, prev: T) => void,
  equals: (a: T, b: T) => boolean = Object.is,
  options: { fireImmediately?: boolean } = {},
): () => void {
  let current = selector(store.getState())
  if (options.fireImmediately) listener(current, current)
  return store.subscribe((state) => {
    const next = selector(state)
    if (equals(next, current)) return
    const prev = current
    current = next
    listener(next, prev)
  })
}
