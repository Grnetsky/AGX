/**
 * Memoised selectors over AgentState.
 *
 * Array selectors return the *same* array reference as long as the
 * underlying collection didn't change — safe for `useSyncExternalStore`,
 * Vue `shallowRef` and any reference-equality based renderer.
 */

import type {
  ActivityState,
  AgentState,
  GenerativeUIState,
  InterruptState,
  MessageState,
  ReasoningContent,
  RunState,
  ToolCallState,
} from './state'

type Coll = 'messages' | 'runs' | 'toolCalls' | 'activities' | 'interrupts' | 'ui'
type Entity<C extends Coll> = AgentState[C][string]

function listSelector<C extends Coll>(coll: C): (state: AgentState) => Entity<C>[] {
  let lastOrder: string[] | undefined
  let lastRecord: Record<string, unknown> | undefined
  let lastResult: Entity<C>[] = []
  const cache = new WeakMap<object, { record: object; result: Entity<C>[] }>()
  return (state) => {
    const order = state.order[coll]
    const record = state[coll] as Record<string, Entity<C>>
    if (order === lastOrder && record === lastRecord) return lastResult
    const cached = cache.get(order)
    if (cached && cached.record === record) {
      lastOrder = order
      lastRecord = record
      lastResult = cached.result
      return cached.result
    }
    const result: Entity<C>[] = []
    for (const id of order) {
      const e = record[id]
      if (e) result.push(e)
    }
    // keep previous array if items are identical (e.g. order array recreated)
    const same = result.length === lastResult.length && result.every((e, i) => e === lastResult[i])
    const out = same ? lastResult : result
    cache.set(order, { record, result: out })
    lastOrder = order
    lastRecord = record
    lastResult = out
    return out
  }
}

export const selectMessages = listSelector('messages') as (state: AgentState) => MessageState[]
export const selectRuns = listSelector('runs') as (state: AgentState) => RunState[]
export const selectToolCalls = listSelector('toolCalls') as (state: AgentState) => ToolCallState[]
export const selectActivities = listSelector('activities') as (state: AgentState) => ActivityState[]
export const selectInterrupts = listSelector('interrupts') as (state: AgentState) => InterruptState[]
export const selectUI = listSelector('ui') as (state: AgentState) => GenerativeUIState[]

/** Creates a memoised filter over another array selector. */
export function createFilteredSelector<T>(
  base: (state: AgentState) => T[],
  predicate: (item: T, state: AgentState) => boolean,
): (state: AgentState) => T[] {
  let lastInput: T[] | undefined
  let lastOutput: T[] = []
  return (state) => {
    const input = base(state)
    if (input === lastInput) return lastOutput
    lastInput = input
    const out = input.filter((i) => predicate(i, state))
    if (out.length === lastOutput.length && out.every((v, i) => v === lastOutput[i])) return lastOutput
    lastOutput = out
    return out
  }
}

export interface VisibleMessageOptions {
  includeTool?: boolean
  includeSystem?: boolean
  includeHidden?: boolean
}

const visibleCache = new Map<string, (state: AgentState) => MessageState[]>()

/** Messages meant for display: hides tool/system messages and hidden ones by default. */
export function selectVisibleMessages(state: AgentState, options: VisibleMessageOptions = {}): MessageState[] {
  const key = `${!!options.includeTool}${!!options.includeSystem}${!!options.includeHidden}`
  let sel = visibleCache.get(key)
  if (!sel) {
    sel = createFilteredSelector(selectMessages, (m) => {
      if (m.role === 'tool' && !options.includeTool) return false
      if (m.role === 'system' && !options.includeSystem) return false
      if (m.metadata?.hidden && !options.includeHidden) return false
      return true
    })
    visibleCache.set(key, sel)
  }
  return sel(state)
}

export const selectPendingInterrupts = createFilteredSelector(selectInterrupts, (i) => i.status === 'pending')
export const selectActiveActivities = createFilteredSelector(selectActivities, (a) => a.status === 'running')

export function selectMessage(state: AgentState, id: string): MessageState | undefined {
  return state.messages[id]
}

export function selectToolCall(state: AgentState, id: string): ToolCallState | undefined {
  return state.toolCalls[id]
}

export function selectActiveRun(state: AgentState): RunState | undefined {
  return state.activeRunId ? state.runs[state.activeRunId] : undefined
}

export function selectLastRun(state: AgentState): RunState | undefined {
  const ids = state.order.runs
  return ids.length ? state.runs[ids[ids.length - 1]!] : undefined
}

export function selectIsRunning(state: AgentState): boolean {
  return state.status === 'running'
}

export function selectIsBusy(state: AgentState): boolean {
  return state.status === 'running' || state.status === 'waiting' || state.status === 'connecting'
}

export function selectLastError(state: AgentState) {
  return state.errors.length ? state.errors[state.errors.length - 1] : undefined
}

export function selectToolCallsForMessage(state: AgentState, messageId: string): ToolCallState[] {
  const m = state.messages[messageId]
  if (!m) return []
  const out: ToolCallState[] = []
  for (const part of m.content) {
    if (part.type === 'tool-call') {
      const tc = state.toolCalls[part.toolCallId]
      if (tc) out.push(tc)
    }
  }
  return out
}

/** Concatenated text of a message. */
export function getMessageText(message: MessageState | undefined): string {
  if (!message) return ''
  let text = ''
  for (const p of message.content) if (p.type === 'text') text += p.text
  return text
}

export function getMessageReasoning(message: MessageState | undefined): ReasoningContent[] {
  if (!message) return []
  return message.content.filter((p): p is ReasoningContent => p.type === 'reasoning')
}

export function selectToolResultMessage(state: AgentState, toolCallId: string): MessageState | undefined {
  for (const id of state.order.messages) {
    const m = state.messages[id]
    if (m && m.role === 'tool' && m.toolCallId === toolCallId) return m
  }
  return undefined
}

export function selectUIForToolCall(state: AgentState, toolCallId: string): GenerativeUIState | undefined {
  for (const id of state.order.ui) {
    const u = state.ui[id]
    if (u && u.toolCallId === toolCallId) return u
  }
  return undefined
}

export function selectUIForInterrupt(state: AgentState, interruptId: string): GenerativeUIState | undefined {
  for (const id of state.order.ui) {
    const u = state.ui[id]
    if (u && u.interruptId === interruptId) return u
  }
  return undefined
}

export function selectInterruptForToolCall(state: AgentState, toolCallId: string): InterruptState | undefined {
  let found: InterruptState | undefined
  for (const id of state.order.interrupts) {
    const i = state.interrupts[id]
    if (i && i.toolCallId === toolCallId) found = i
  }
  return found
}

/* ------------------------------------------------------------------ */
/* Session → Run tree (spec §27)                                      */
/* ------------------------------------------------------------------ */

export interface RunTreeNode {
  run: RunState
  messages: MessageState[]
  toolCalls: ToolCallState[]
  activities: ActivityState[]
  interrupts: InterruptState[]
  children: RunTreeNode[]
}

export interface SessionTree {
  session: AgentState['session']
  runs: RunTreeNode[]
  /** Messages not attached to any run (e.g. pending user input, snapshot history). */
  orphanMessages: MessageState[]
}

export function buildSessionTree(state: AgentState): SessionTree {
  const nodes = new Map<string, RunTreeNode>()
  for (const run of selectRuns(state)) {
    nodes.set(run.id, {
      run,
      messages: run.messageIds.map((id) => state.messages[id]).filter((m): m is MessageState => !!m),
      toolCalls: run.toolCallIds.map((id) => state.toolCalls[id]).filter((t): t is ToolCallState => !!t),
      activities: run.activityIds.map((id) => state.activities[id]).filter((a): a is ActivityState => !!a),
      interrupts: run.interruptIds.map((id) => state.interrupts[id]).filter((i): i is InterruptState => !!i),
      children: [],
    })
  }
  const roots: RunTreeNode[] = []
  for (const node of nodes.values()) {
    const parent = node.run.parentRunId ? nodes.get(node.run.parentRunId) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const attached = new Set<string>()
  for (const n of nodes.values()) for (const m of n.messages) attached.add(m.id)
  return {
    session: state.session,
    runs: roots,
    orphanMessages: selectMessages(state).filter((m) => !attached.has(m.id)),
  }
}
