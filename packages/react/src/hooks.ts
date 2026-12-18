import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  selectActivities,
  selectMessages,
  selectPendingInterrupts,
  selectRuns,
  selectToolCalls,
  selectVisibleMessages,
  type AgentState,
  type AGXCommand,
  type ClientTool,
  type VisibleMessageOptions,
} from '@agx-js/core'
import {
  activityExperience,
  activityListExperience,
  agentExperience,
  createComposer,
  createExperience,
  createFormController,
  errorExperience,
  generativeUIExperience,
  interruptExperience,
  messageExperience,
  messageListExperience,
  pendingInterruptsExperience,
  progressExperience,
  reasoningExperience,
  taskExperience,
  toolCallListExperience,
  toolExperience,
  type ComposerOptions,
  type ExperienceDefinition,
  type FormSnapshot,
} from '@agx-js/experience'
import { useAgent } from './context'

/* ------------------------------------------------------------------ */
/* State selection                                                    */
/* ------------------------------------------------------------------ */

/**
 * Subscribe to a slice of AgentState. Re-renders only when the selected value
 * changes according to `equals` (default Object.is). Inline selectors that
 * build new objects are safe when paired with an `equals` such as shallowEqual.
 */
export function useAgentState<T>(selector: (state: AgentState) => T, equals: (a: T, b: T) => boolean = Object.is): T {
  const agent = useAgent()
  const cache = useRef<{ agent: unknown; sel: unknown; state: AgentState; value: T } | null>(null)
  const selectorRef = useRef(selector)
  const equalsRef = useRef(equals)
  selectorRef.current = selector
  equalsRef.current = equals

  const getSnapshot = useCallback(() => {
    const state = agent.getState()
    const c = cache.current
    if (c && c.agent === agent && c.sel === selectorRef.current && c.state === state) return c.value
    const next = selectorRef.current(state)
    if (c && c.agent === agent && equalsRef.current(c.value, next)) {
      cache.current = { agent, sel: selectorRef.current, state, value: c.value }
      return c.value
    }
    cache.current = { agent, sel: selectorRef.current, state, value: next }
    return next
  }, [agent])

  const subscribe = useCallback((onChange: () => void) => agent.subscribe(onChange), [agent])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useAgentStatus() {
  return useAgentState((s) => s.status)
}

export function useConnectionStatus() {
  return useAgentState((s) => s.connection)
}

/** Ordered messages (all roles). */
export function useAgentMessages() {
  return useAgentState(selectMessages)
}
/** Alias for {@link useAgentMessages} (spec §34). */
export const useMessages = useAgentMessages

export function useVisibleMessages(options: VisibleMessageOptions = {}) {
  const { includeTool, includeSystem, includeHidden } = options
  return useAgentState(useCallback((s: AgentState) => selectVisibleMessages(s, { includeTool, includeSystem, includeHidden }), [includeTool, includeSystem, includeHidden]))
}

export function useMessage(messageId: string) {
  return useAgentState((s) => s.messages[messageId])
}

export function useToolCalls() {
  return useAgentState(selectToolCalls)
}

export function useToolCall(toolCallId: string) {
  return useAgentState((s) => s.toolCalls[toolCallId])
}

export function useRuns() {
  return useAgentState(selectRuns)
}

export function useActivities() {
  return useAgentState(selectActivities)
}

export function useInterrupts() {
  return useAgentState(selectPendingInterrupts)
}

export function useSession() {
  return useAgentState((s) => s.session)
}

export function useAgentErrors() {
  return useAgentState((s) => s.errors)
}

/** Shared agent state (AG-UI STATE_SNAPSHOT/DELTA) with a setter that syncs back. */
export function useSharedState<T = unknown>(): [T, (next: T | ((prev: T) => T)) => void] {
  const agent = useAgent()
  const value = useAgentState((s) => s.sharedState as T)
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      const resolved = typeof next === 'function' ? (next as (p: T) => T)(agent.getState().sharedState as T) : next
      void agent.dispatch({ type: 'STATE_UPDATE', state: resolved })
    },
    [agent],
  )
  return [value, set]
}

export function useDispatch(): (command: AGXCommand) => Promise<void> {
  const agent = useAgent()
  return useCallback((c: AGXCommand) => agent.dispatch(c), [agent])
}

/* ------------------------------------------------------------------ */
/* Experiences                                                        */
/* ------------------------------------------------------------------ */

/** Generic binding: any ExperienceDefinition → live React value. */
export function useExperience<P, T, I extends readonly unknown[]>(def: ExperienceDefinition<P, T, I>, params: P): T {
  const agent = useAgent()
  const key = JSON.stringify(params ?? null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const store = useMemo(() => createExperience(agent, def, params), [agent, def, key])
  useEffect(() => () => store.destroy(), [store])
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}

export const useToolExperience = (toolCallId: string) => useExperience(toolExperience, { toolCallId })
export const useToolCallList = (runId?: string) => useExperience(toolCallListExperience, { runId })
export const useMessageExperience = (messageId: string) => useExperience(messageExperience, { messageId })
export const useMessageList = (options: VisibleMessageOptions = {}) => useExperience(messageListExperience, options)
export const useInterruptExperience = (interruptId: string) => useExperience(interruptExperience, { interruptId })
export const usePendingInterrupts = () => useExperience(pendingInterruptsExperience, undefined)
export const useActivityExperience = (activityId: string) => useExperience(activityExperience, { activityId })
export const useActivityList = (options: { runId?: string; activeOnly?: boolean; types?: string[] } = {}) =>
  useExperience(activityListExperience, options)
export const useReasoning = (messageId: string, reasoningId: string) => useExperience(reasoningExperience, { messageId, reasoningId })
export const useTaskExperience = (runId?: string) => useExperience(taskExperience, { runId })
export const useProgress = () => useExperience(progressExperience, undefined)
export const useAgentExperience = () => useExperience(agentExperience, undefined)
export const useErrorExperience = () => useExperience(errorExperience, undefined)
export const useGenerativeUI = (uiId: string) => useExperience(generativeUIExperience, { uiId })

/* ------------------------------------------------------------------ */
/* Controllers                                                        */
/* ------------------------------------------------------------------ */

export function useComposer(options: Omit<ComposerOptions, 'agent'> = {}) {
  const agent = useAgent()
  const optsRef = useRef(options)
  optsRef.current = options
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const controller = useMemo(() => createComposer({ ...optsRef.current, agent }), [agent])
  useEffect(() => () => controller.destroy(), [controller])
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  return { ...snapshot, controller }
}

export function useForm(schema: unknown, options: { initialValues?: unknown; onChange?: (v: Record<string, unknown>) => void } = {}) {
  const key = JSON.stringify(schema ?? null)
  const optsRef = useRef(options)
  optsRef.current = options
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const form = useMemo(() => createFormController(schema, { initialValues: optsRef.current.initialValues, onChange: (v) => optsRef.current.onChange?.(v) }), [key])
  const snapshot: FormSnapshot = useSyncExternalStore(form.subscribe, form.getSnapshot, form.getSnapshot)
  return { ...snapshot, form }
}

/* ------------------------------------------------------------------ */
/* Registration                                                       */
/* ------------------------------------------------------------------ */

/**
 * Register a client-side tool for as long as the component is mounted.
 * The latest handler is always used (no need to memoise).
 */
export function useAgentTool<Args = any, Result = unknown>(tool: ClientTool<Args, Result>): void {
  const agent = useAgent()
  const ref = useRef(tool)
  ref.current = tool
  const { name, description } = tool
  const paramsKey = JSON.stringify(tool.parameters ?? null)
  useEffect(() => {
    const t = ref.current
    return agent.registerTool({
      ...t,
      handler: t.handler ? (args: Args, ctx) => ref.current.handler!(args, ctx) : undefined,
    } as ClientTool)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent, name, description, paramsKey, !!tool.handler, !!tool.render])
}

/** Expose app context to the agent while mounted (sent with every run). */
export function useAgentContext(description: string, value: unknown): void {
  const agent = useAgent()
  const serialized = typeof value === 'string' ? value : JSON.stringify(value)
  useEffect(() => agent.addContext({ description, value: serialized }), [agent, description, serialized])
}

/** Re-render every `ms` while `active` (live durations). */
export function useTicker(active: boolean, ms = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [active, ms])
  return now
}
