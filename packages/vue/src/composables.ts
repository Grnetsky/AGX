import {
  computed,
  inject,
  onScopeDispose,
  provide,
  shallowRef,
  toValue,
  watch,
  type App,
  type Component,
  type InjectionKey,
  type MaybeRefOrGetter,
  type Ref,
  type ShallowRef,
} from 'vue'
import {
  selectActivities,
  selectMessages,
  selectPendingInterrupts,
  selectRuns,
  selectToolCalls,
  selectVisibleMessages,
  type Agent,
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
  taskExperience,
  toolCallListExperience,
  toolExperience,
  type ComposerOptions,
  type ComposerSnapshot,
  type ExperienceDefinition,
  type FormSnapshot,
} from '@agx-js/experience'

export interface AGXVueComponents {
  tools?: Record<string, Component>
  ui?: Record<string, Component>
  Message?: Component
  Text?: Component
}

export interface AGXVueContext {
  agent: Agent
  components: AGXVueComponents
}

export const AGX_KEY: InjectionKey<AGXVueContext> = Symbol('agx')

export function provideAgent(agent: Agent, components: AGXVueComponents = {}): void {
  provide(AGX_KEY, { agent, components })
}

/** App-level plugin: `app.use(AGXPlugin, { agent })`. */
export const AGXPlugin = {
  install(app: App, options: { agent: Agent; components?: AGXVueComponents }) {
    app.provide(AGX_KEY, { agent: options.agent, components: options.components ?? {} })
  },
}

export function useAGXContext(): AGXVueContext {
  const ctx = inject(AGX_KEY, null)
  if (!ctx) throw new Error('AGX: use inside <AgentProvider :agent="agent"> or install AGXPlugin')
  return ctx
}

export function useAgent(): Agent {
  return useAGXContext().agent
}

export function resolveByName<C>(map: Record<string, C> | undefined, name: string): C | undefined {
  if (!map) return undefined
  if (map[name]) return map[name]
  for (const [k, v] of Object.entries(map)) if (k.endsWith('*') && name.startsWith(k.slice(0, -1))) return v
  return map['*']
}

/* ------------------------------------------------------------------ */
/* state                                                              */
/* ------------------------------------------------------------------ */

/** Reactive slice of AgentState (shallow ref, replaced only when the value changes). */
export function useAgentState<T>(selector: (state: AgentState) => T, equals: (a: T, b: T) => boolean = Object.is): Readonly<ShallowRef<T>> {
  const agent = useAgent()
  const ref = shallowRef(selector(agent.getState()))
  const unsubscribe = agent.subscribe((state) => {
    const next = selector(state)
    if (!equals(ref.value, next)) ref.value = next
  })
  onScopeDispose(unsubscribe)
  return ref
}

export const useAgentStatus = () => useAgentState((s) => s.status)
export const useConnectionStatus = () => useAgentState((s) => s.connection)
export const useAgentMessages = () => useAgentState(selectMessages)
export const useMessages = useAgentMessages
export const useVisibleMessages = (options: VisibleMessageOptions = {}) => useAgentState((s) => selectVisibleMessages(s, options))
export const useToolCalls = () => useAgentState(selectToolCalls)
export const useRuns = () => useAgentState(selectRuns)
export const useActivities = () => useAgentState(selectActivities)
export const useInterrupts = () => useAgentState(selectPendingInterrupts)
export const useSession = () => useAgentState((s) => s.session)
export const useAgentErrors = () => useAgentState((s) => s.errors)

export function useSharedState<T = unknown>(): Ref<T> {
  const agent = useAgent()
  const raw = useAgentState((s) => s.sharedState as T)
  return computed({
    get: () => raw.value,
    set: (v: T) => void agent.dispatch({ type: 'STATE_UPDATE', state: v }),
  })
}

export function useDispatch(): (command: AGXCommand) => Promise<void> {
  const agent = useAgent()
  return (c) => agent.dispatch(c)
}

/* ------------------------------------------------------------------ */
/* experiences                                                        */
/* ------------------------------------------------------------------ */

/**
 * Bind any experience definition. `params` may be a ref or getter: the
 * experience is re-created when it changes.
 */
export function useExperience<P, T, I extends readonly unknown[]>(
  def: ExperienceDefinition<P, T, I>,
  params: MaybeRefOrGetter<P>,
): Readonly<ShallowRef<T>> {
  const agent = useAgent()
  const out = shallowRef<T>(undefined as T)
  let stop: (() => void) | undefined
  watch(
    () => JSON.stringify(toValue(params) ?? null),
    () => {
      stop?.()
      const store = createExperience(agent, def, toValue(params))
      out.value = store.getSnapshot()
      const unsub = store.subscribe((v) => (out.value = v))
      stop = () => {
        unsub()
        store.destroy()
      }
    },
    { immediate: true },
  )
  onScopeDispose(() => stop?.())
  return out
}

export const useToolExperience = (toolCallId: MaybeRefOrGetter<string>) => useExperience(toolExperience, () => ({ toolCallId: toValue(toolCallId) }))
export const useToolCallList = (runId?: MaybeRefOrGetter<string | undefined>) => useExperience(toolCallListExperience, () => ({ runId: toValue(runId) }))
export const useMessageExperience = (messageId: MaybeRefOrGetter<string>) => useExperience(messageExperience, () => ({ messageId: toValue(messageId) }))
export const useMessageList = (options: VisibleMessageOptions = {}) => useExperience(messageListExperience, options)
export const useInterruptExperience = (interruptId: MaybeRefOrGetter<string>) =>
  useExperience(interruptExperience, () => ({ interruptId: toValue(interruptId) }))
export const usePendingInterrupts = () => useExperience(pendingInterruptsExperience, undefined)
export const useActivityExperience = (activityId: MaybeRefOrGetter<string>) => useExperience(activityExperience, () => ({ activityId: toValue(activityId) }))
export const useActivityList = (options: { runId?: string; activeOnly?: boolean; types?: string[] } = {}) => useExperience(activityListExperience, options)
export const useTaskExperience = (runId?: MaybeRefOrGetter<string | undefined>) => useExperience(taskExperience, () => ({ runId: toValue(runId) }))
export const useProgress = () => useExperience(progressExperience, undefined)
export const useAgentExperience = () => useExperience(agentExperience, undefined)
export const useErrorExperience = () => useExperience(errorExperience, undefined)
export const useGenerativeUI = (uiId: MaybeRefOrGetter<string>) => useExperience(generativeUIExperience, () => ({ uiId: toValue(uiId) }))

/* ------------------------------------------------------------------ */
/* controllers                                                        */
/* ------------------------------------------------------------------ */

export function useComposer(options: Omit<ComposerOptions, 'agent'> = {}) {
  const agent = useAgent()
  const controller = createComposer({ ...options, agent })
  const state = shallowRef<ComposerSnapshot>(controller.getSnapshot())
  const unsub = controller.subscribe((s) => (state.value = s))
  onScopeDispose(() => {
    unsub()
    controller.destroy()
  })
  return { state, controller }
}

export function useForm(schema: unknown, options: { initialValues?: unknown; onChange?: (v: Record<string, unknown>) => void } = {}) {
  const form = createFormController(schema, options)
  const state = shallowRef<FormSnapshot>(form.getSnapshot())
  const unsub = form.subscribe((s) => (state.value = s))
  onScopeDispose(unsub)
  return { state, form }
}

/** Register a client tool for the lifetime of the component. */
export function useAgentTool<Args = any, Result = unknown>(tool: ClientTool<Args, Result>): void {
  const agent = useAgent()
  onScopeDispose(agent.registerTool(tool as ClientTool))
}

/** Provide app context to the agent while mounted. */
export function useAgentContext(description: string, value: MaybeRefOrGetter<unknown>): void {
  const agent = useAgent()
  let remove: (() => void) | undefined
  watch(
    () => {
      const v = toValue(value)
      return typeof v === 'string' ? v : JSON.stringify(v)
    },
    (serialized) => {
      remove?.()
      remove = agent.addContext({ description, value: serialized })
    },
    { immediate: true },
  )
  onScopeDispose(() => remove?.())
}
