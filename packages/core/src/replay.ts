/**
 * Replay (spec §31): Event Log → Reducer → State.
 */

import type { AGXEvent, AGXEventInit } from './events'
import { normalizeEvent } from './events'
import { agentReducer, type Reducer } from './reducer'
import { createInitialState, type AgentState } from './state'
import { Emitter } from './utils/emitter'

export interface ReplayOptions {
  initialState?: AgentState
  reducer?: Reducer
}

function initialFor(events: readonly AGXEvent[], options: ReplayOptions): AgentState {
  if (options.initialState) return options.initialState
  const sessionId = events.find((e) => e.sessionId)?.sessionId ?? 'replay'
  return createInitialState({ sessionId, now: events[0]?.timestamp ?? 0 })
}

/** Reduce an event log into a state. */
export function replayEvents(events: readonly (AGXEvent | AGXEventInit)[], options: ReplayOptions = {}): AgentState {
  const normalized = events.map((e) => normalizeEvent(e as AGXEventInit))
  const reducer = options.reducer ?? agentReducer
  return normalized.reduce(reducer, initialFor(normalized, options))
}

export interface Replayer {
  readonly events: readonly AGXEvent[]
  /** Number of events applied (0 = initial state). */
  readonly position: number
  readonly state: AgentState
  readonly playing: boolean
  step(): AgentState
  back(): AgentState
  seek(position: number): AgentState
  reset(): AgentState
  /** Play in (scaled) real time. Resolves when finished or paused. */
  play(options?: { speed?: number; maxDelay?: number }): Promise<void>
  pause(): void
  subscribe(listener: (state: AgentState, position: number) => void): () => void
}

/**
 * Step-able replayer with checkpointing for fast seeking.
 */
export function createReplayer(events: readonly (AGXEvent | AGXEventInit)[], options: ReplayOptions & { checkpointEvery?: number } = {}): Replayer {
  const list = events.map((e) => normalizeEvent(e as AGXEventInit))
  const reducer = options.reducer ?? agentReducer
  const every = options.checkpointEvery ?? 50
  const initial = initialFor(list, options)
  const checkpoints = new Map<number, AgentState>([[0, initial]])
  const emitter = new Emitter<[AgentState, number]>()

  let position = 0
  let state = initial
  let playing = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let resolvePlay: (() => void) | undefined

  const set = (pos: number, s: AgentState) => {
    position = pos
    state = s
    if (pos % every === 0) checkpoints.set(pos, s)
    emitter.emit(s, pos)
    return s
  }

  const compute = (target: number): AgentState => {
    let base = 0
    for (const k of checkpoints.keys()) if (k <= target && k > base) base = k
    let s = checkpoints.get(base)!
    for (let i = base; i < target; i++) {
      s = reducer(s, list[i]!)
      if ((i + 1) % every === 0) checkpoints.set(i + 1, s)
    }
    return s
  }

  const r: Replayer = {
    get events() {
      return list
    },
    get position() {
      return position
    },
    get state() {
      return state
    },
    get playing() {
      return playing
    },
    step() {
      if (position >= list.length) return state
      return set(position + 1, reducer(state, list[position]!))
    },
    back() {
      return r.seek(position - 1)
    },
    seek(target) {
      const t = Math.max(0, Math.min(list.length, Math.floor(target)))
      if (t === position) return state
      if (t === position + 1) return r.step()
      return set(t, compute(t))
    },
    reset() {
      r.pause()
      return set(0, initial)
    },
    play({ speed = 1, maxDelay = 1000 } = {}) {
      if (playing) return Promise.resolve()
      playing = true
      return new Promise<void>((resolve) => {
        resolvePlay = resolve
        const tick = () => {
          if (!playing) return
          if (position >= list.length) {
            playing = false
            resolvePlay = undefined
            return resolve()
          }
          const prevTs = position > 0 ? list[position - 1]!.timestamp : list[0]!.timestamp
          r.step()
          const nextTs = list[position]?.timestamp ?? prevTs
          const delay = Math.min(maxDelay, Math.max(0, (nextTs - list[position - 1]!.timestamp) / speed))
          timer = setTimeout(tick, delay)
        }
        tick()
      })
    },
    pause() {
      playing = false
      if (timer) clearTimeout(timer)
      resolvePlay?.()
      resolvePlay = undefined
    },
    subscribe(listener) {
      return emitter.on(listener)
    },
  }
  return r
}

/** Serialise an event log (e.g. to attach to a bug report). */
export function serializeEventLog(events: readonly AGXEvent[]): string {
  return JSON.stringify(
    events.map((e) => {
      if (e.type === 'RUN_ERROR' || e.type === 'ERROR') {
        const { cause: _cause, ...error } = e.payload.error
        return { ...e, payload: { ...e.payload, error } }
      }
      return e
    }),
  )
}

export function parseEventLog(json: string): AGXEvent[] {
  const parsed = JSON.parse(json) as unknown
  if (!Array.isArray(parsed)) throw new Error('Event log must be an array')
  return parsed.map((e) => normalizeEvent(e as AGXEventInit))
}
