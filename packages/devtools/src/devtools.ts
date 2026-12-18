/**
 * Devtools core: records events + commands with state snapshots, supports
 * time travel, export/import of sessions and the Redux DevTools extension.
 */

import {
  createPatch,
  createReplayer,
  Emitter,
  parseEventLog,
  serializeEventLog,
  type Agent,
  type AGXCommand,
  type AGXEvent,
  type AgentState,
  type JsonPatchOperation,
  type Replayer,
} from '@agx-js/core'

export interface RecordedEvent {
  index: number
  event: AGXEvent
  state: AgentState
  prevState: AgentState
  /** Wall-clock processing time of the reducer step is not observable; we store arrival time. */
  receivedAt: number
}

export interface RecordedCommand {
  command: AGXCommand
  at: number
  afterEventIndex: number
}

export interface DevtoolsOptions {
  /** Max events kept (default 5000). */
  limit?: number
  /** Connect to the Redux DevTools browser extension when present (default true). */
  reduxDevtools?: boolean
  name?: string
}

export interface AGXDevtools {
  readonly agent: Agent
  readonly events: readonly RecordedEvent[]
  readonly commands: readonly RecordedCommand[]
  subscribe(listener: () => void): () => void
  /** State diff produced by an event, as JSON patch. */
  diff(index: number): JsonPatchOperation[]
  /** Replayer over the recorded events (time travel without touching the live agent). */
  replayer(): Replayer
  /** Push a recorded state into the live agent (time travel on the real UI). */
  jumpTo(index: number): void
  clear(): void
  exportSession(): string
  importSession(json: string): Replayer
  destroy(): void
}

interface ReduxDevtoolsConnection {
  init(state: unknown): void
  send(action: unknown, state: unknown): void
  subscribe(listener: (message: { type: string; payload?: { type: string }; state?: string }) => void): (() => void) | void
  unsubscribe?(): void
}

export function createDevtools(agent: Agent, options: DevtoolsOptions = {}): AGXDevtools {
  const limit = options.limit ?? 5000
  let events: RecordedEvent[] = []
  let commands: RecordedCommand[] = []
  let index = 0
  const emitter = new Emitter<[]>()
  let prev = agent.getState()

  const unsubEvent = agent.onEvent((event, state) => {
    events.push({ index: index++, event, state, prevState: prev, receivedAt: Date.now() })
    prev = state
    if (events.length > limit) events = events.slice(events.length - limit)
    emitter.emit()
    redux?.send({ type: event.type, payload: event.payload, runId: event.runId, source: event.source }, state)
  })
  const unsubCommand = agent.onCommand((command) => {
    commands.push({ command, at: Date.now(), afterEventIndex: index - 1 })
    if (commands.length > limit) commands = commands.slice(commands.length - limit)
    emitter.emit()
    redux?.send({ type: `⇢ ${command.type}`, command }, agent.getState())
  })

  let redux: ReduxDevtoolsConnection | undefined
  let reduxUnsub: (() => void) | void
  if (options.reduxDevtools !== false) {
    const ext = (globalThis as { __REDUX_DEVTOOLS_EXTENSION__?: { connect(o: { name: string }): ReduxDevtoolsConnection } }).__REDUX_DEVTOOLS_EXTENSION__
    if (ext) {
      redux = ext.connect({ name: options.name ?? `AGX ${agent.getState().session.id}` })
      redux.init(agent.getState())
      reduxUnsub = redux.subscribe((msg) => {
        if (msg.type === 'DISPATCH' && (msg.payload?.type === 'JUMP_TO_STATE' || msg.payload?.type === 'JUMP_TO_ACTION') && msg.state) {
          agent.restore(JSON.parse(msg.state) as AgentState)
        }
      })
    }
  }

  const devtools: AGXDevtools = {
    agent,
    get events() {
      return events
    },
    get commands() {
      return commands
    },
    subscribe: (l) => emitter.on(l),
    diff(i) {
      const r = events.find((e) => e.index === i)
      if (!r) return []
      const strip = (s: AgentState) => ({ ...s, version: 0, session: { ...s.session, updatedAt: 0 } })
      return createPatch(strip(r.prevState), strip(r.state))
    },
    replayer() {
      return createReplayer(events.map((e) => e.event), { initialState: events[0]?.prevState })
    },
    jumpTo(i) {
      const r = events.find((e) => e.index === i)
      if (r) agent.restore(r.state)
    },
    clear() {
      events = []
      commands = []
      prev = agent.getState()
      emitter.emit()
    },
    exportSession() {
      return JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        initialState: events[0]?.prevState,
        events: JSON.parse(serializeEventLog(events.map((e) => e.event))) as unknown,
        commands: commands.map((c) => c.command),
      })
    },
    importSession(json) {
      const data = JSON.parse(json) as { initialState?: AgentState; events: unknown }
      const evs = parseEventLog(JSON.stringify(data.events))
      return createReplayer(evs, { initialState: data.initialState })
    },
    destroy() {
      unsubEvent()
      unsubCommand()
      if (typeof reduxUnsub === 'function') reduxUnsub()
      redux?.unsubscribe?.()
      emitter.clear()
    },
  }
  return devtools
}
