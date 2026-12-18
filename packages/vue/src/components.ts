/**
 * Default Vue renderers — same experiences, same `agx-*` markup as @agx-js/react.
 * Written with render functions so no SFC compiler is required.
 */

import {
  computed,
  defineComponent,
  Fragment,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onUpdated,
  ref,
  watch,
  type PropType,
  type VNode,
  type VNodeChild,
} from 'vue'
import { stringifyResult, type Agent } from '@agx-js/core'
import {
  fileToAttachment,
  parseMarkdown,
  type ActivityExperience,
  type ExperienceAction,
  type FormField,
  type GenerativeUIExperience,
  type InterruptExperience,
  type MdBlock,
  type MdInline,
  type MessageExperience,
  type MessagePart,
  type ToolExperience,
} from '@agx-js/experience'
import {
  provideAgent,
  resolveByName,
  useActivityExperience,
  useAGXContext,
  useAgentExperience,
  useAgentState,
  useComposer,
  useErrorExperience,
  useForm,
  useGenerativeUI,
  useInterruptExperience,
  useMessageExperience,
  useMessageList,
  usePendingInterrupts,
  useProgress,
  useTaskExperience,
  useToolExperience,
  type AGXVueComponents,
} from './composables'

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(' ')

function prettyJson(value: unknown): string {
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      return value
    }
  }
  try {
    return JSON.stringify(value, null, 2) ?? ''
  } catch {
    return String(value)
  }
}

function formatDuration(ms?: number): string | undefined {
  if (ms === undefined) return undefined
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

/* ------------------------------------------------------------------ */
/* provider                                                           */
/* ------------------------------------------------------------------ */

export const AgentProvider = defineComponent({
  name: 'AgentProvider',
  props: {
    agent: { type: Object as PropType<Agent>, required: true },
    components: { type: Object as PropType<AGXVueComponents>, default: () => ({}) },
  },
  setup(props, { slots }) {
    provideAgent(props.agent, props.components)
    return () => slots.default?.()
  },
})

/* ------------------------------------------------------------------ */
/* markdown                                                           */
/* ------------------------------------------------------------------ */

function inline(nodes: MdInline[]): VNodeChild[] {
  return nodes.map((n) => {
    switch (n.type) {
      case 'text':
        return n.text
      case 'code':
        return h('code', n.text)
      case 'strong':
        return h('strong', inline(n.children))
      case 'em':
        return h('em', inline(n.children))
      case 'del':
        return h('del', inline(n.children))
      case 'link':
        return h('a', { href: n.href, target: '_blank', rel: 'noopener noreferrer' }, inline(n.children))
      case 'br':
        return h('br')
    }
  })
}

function blocks(list: MdBlock[]): VNode[] {
  return list.map((b) => {
    switch (b.type) {
      case 'paragraph':
        return h('p', inline(b.children))
      case 'heading':
        return h(`h${b.level}`, inline(b.children))
      case 'code':
        return h('pre', { 'data-lang': b.lang, 'data-open': b.open || undefined }, [h('code', b.text)])
      case 'list':
        return h(b.ordered ? 'ol' : 'ul', b.ordered ? { start: b.start } : {}, b.items.map((it) => h('li', blocks(it))))
      case 'blockquote':
        return h('blockquote', blocks(b.children))
      case 'hr':
        return h('hr')
    }
  })
}

export const Markdown = defineComponent({
  name: 'AgxMarkdown',
  props: { text: { type: String, required: true } },
  setup(props) {
    const ast = computed(() => parseMarkdown(props.text))
    return () => h(Fragment, blocks(ast.value))
  },
})

/* ------------------------------------------------------------------ */
/* primitives                                                         */
/* ------------------------------------------------------------------ */

export const ActionButton = defineComponent({
  name: 'AgxActionButton',
  props: { action: { type: Object as PropType<ExperienceAction>, required: true }, size: String },
  setup(props) {
    const busy = ref(false)
    return () =>
      h(
        'button',
        {
          type: 'button',
          class: cx('agx-button', props.action.intent !== 'default' && `agx-button--${props.action.intent}`, props.size === 'sm' && 'agx-button--sm'),
          'data-action': props.action.type,
          disabled: props.action.disabled || busy.value,
          onClick: async () => {
            busy.value = true
            try {
              await props.action.run()
            } finally {
              busy.value = false
            }
          },
        },
        props.action.label,
      )
  },
})

function actionBar(actions: ExperienceAction[], className: string, size?: 'sm'): VNode | null {
  if (!actions.length) return null
  return h('div', { class: className }, actions.map((a) => h(ActionButton, { key: a.type, action: a, size })))
}

const typing = () => h('span', { class: 'agx-typing', 'aria-label': 'typing' }, [h('span'), h('span'), h('span')])

/* ------------------------------------------------------------------ */
/* status / progress / errors                                         */
/* ------------------------------------------------------------------ */

export const AgentStatus = defineComponent({
  name: 'AgentStatus',
  setup() {
    const exp = useAgentExperience()
    return () =>
      h('span', { class: 'agx-status', 'data-status': exp.value.status, role: 'status', 'aria-live': 'polite' }, [
        h('span', { class: 'agx-status__dot' }),
        exp.value.statusLabel,
      ])
  },
})

export const AgentProgress = defineComponent({
  name: 'AgentProgress',
  setup() {
    const p = useProgress()
    return () =>
      p.value.isActive
        ? h('div', { class: 'agx-progress', 'data-indeterminate': String(p.value.isIndeterminate), role: 'progressbar', 'aria-label': p.value.label }, [
            h('div', { class: 'agx-progress__bar', style: { width: `${Math.round((p.value.value ?? 0) * 100)}%` } }),
          ])
        : null
  },
})

export const AgentErrors = defineComponent({
  name: 'AgentErrors',
  setup() {
    const exp = useErrorExperience()
    return () =>
      exp.value.hasErrors
        ? h(
            Fragment,
            exp.value.errors.slice(-3).map((e) =>
              h('div', { key: e.id, class: 'agx-error', role: 'alert', 'data-source': e.source }, [
                h('span', { class: 'agx-error__message' }, [h('span', { class: 'agx-error__code' }, e.code), e.message]),
                h('div', { class: 'agx-error__actions' }, [
                  e.canRetry ? h('button', { type: 'button', class: 'agx-button agx-button--sm agx-button--primary', onClick: () => e.retry() }, '↻') : null,
                  h('button', { type: 'button', class: 'agx-button agx-button--sm agx-button--ghost', 'aria-label': 'dismiss', onClick: () => e.dismiss() }, '✕'),
                ]),
              ]),
            ),
          )
        : null
  },
})
export const AgentError = AgentErrors

/* ------------------------------------------------------------------ */
/* reasoning                                                          */
/* ------------------------------------------------------------------ */

export const AgentReasoning = defineComponent({
  name: 'AgentReasoning',
  props: { part: { type: Object as PropType<Extract<MessagePart, { type: 'reasoning' }>>, required: true } },
  setup(props) {
    const open = ref(props.part.isStreaming)
    watch(
      () => props.part.isStreaming,
      (s) => {
        if (!s) open.value = false
      },
    )
    return () =>
      h(
        'details',
        {
          class: 'agx-reasoning',
          open: open.value,
          'data-streaming': String(props.part.isStreaming),
          onToggle: (e: Event) => (open.value = (e.target as HTMLDetailsElement).open),
        },
        [
          h('summary', [
            props.part.isStreaming ? h('span', { class: 'agx-spinner' }) : null,
            props.part.title ? `${props.part.label} · ${props.part.title}` : props.part.label,
          ]),
          h('div', { class: 'agx-reasoning__text' }, props.part.text),
        ],
      )
  },
})

/* ------------------------------------------------------------------ */
/* forms & generative UI                                              */
/* ------------------------------------------------------------------ */

function fieldInput(field: FormField, value: unknown, error: string | undefined, disabled: boolean, set: (v: unknown) => void, touch: () => void): VNode {
  const id = `agx-field-${field.name}`
  const common = {
    id,
    name: field.name,
    class: 'agx-input',
    disabled: disabled || field.readOnly,
    'aria-invalid': String(!!error),
    onBlur: touch,
  }
  let input: VNode
  switch (field.type) {
    case 'boolean':
      input = h('input', { ...common, type: 'checkbox', checked: value === true, onChange: (e: Event) => set((e.target as HTMLInputElement).checked) })
      break
    case 'text':
    case 'json':
      input = h('textarea', {
        ...common,
        placeholder: field.placeholder,
        value: typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value, null, 2),
        onInput: (e: Event) => set((e.target as HTMLTextAreaElement).value),
      })
      break
    case 'select':
    case 'multiselect': {
      const multiple = field.type === 'multiselect'
      const selected = multiple ? (Array.isArray(value) ? value.map(String) : []) : [value === undefined ? '' : String(value)]
      input = h(
        'select',
        {
          ...common,
          multiple,
          onChange: (e: Event) => {
            const el = e.target as HTMLSelectElement
            set(multiple ? Array.from(el.selectedOptions).map((o) => o.value) : el.value)
          },
        },
        [
          multiple ? null : h('option', { value: '', disabled: true, selected: selected[0] === '' }, field.placeholder ?? '—'),
          ...(field.options ?? []).map((o) => h('option', { value: String(o.value), selected: selected.includes(String(o.value)) }, o.label)),
        ],
      )
      break
    }
    default: {
      const type =
        field.type === 'integer' || field.type === 'number' ? 'number' : field.type === 'datetime' ? 'datetime-local' : field.type === 'string' ? 'text' : field.type
      input = h('input', {
        ...common,
        type,
        placeholder: field.placeholder,
        min: field.min,
        max: field.max,
        step: field.step ?? (field.type === 'integer' ? 1 : undefined),
        value: value === undefined || value === null ? '' : String(value),
        onInput: (e: Event) => set((e.target as HTMLInputElement).value),
      })
    }
  }
  const label = h('label', { class: 'agx-field__label', for: id }, [field.label, field.required && field.type !== 'boolean' ? h('span', { class: 'agx-field__required' }, '*') : null])
  return h('div', { class: 'agx-field', 'data-type': field.type }, [
    ...(field.type === 'boolean' ? [input, label] : [label, input]),
    field.description ? h('span', { class: 'agx-field__description' }, field.description) : null,
    error ? h('span', { class: 'agx-field__error' }, error) : null,
  ])
}

export const AgentForm = defineComponent({
  name: 'AgentForm',
  props: {
    schema: { type: null as unknown as PropType<unknown>, required: true },
    initialValues: { type: null as unknown as PropType<unknown>, required: false as const },
    submitLabel: String,
    cancelLabel: String,
    disabled: Boolean,
    cancellable: { type: Boolean, default: false },
  },
  emits: ['submit', 'cancel', 'change'],
  setup(props, { emit }) {
    const { state, form } = useForm(props.schema, { initialValues: props.initialValues, onChange: (v) => emit('change', v) })
    const busy = ref(false)
    return () =>
      h(
        'form',
        {
          class: 'agx-form',
          novalidate: true,
          onSubmit: async (e: Event) => {
            e.preventDefault()
            const r = form.submit()
            if (!r.ok) return
            busy.value = true
            try {
              emit('submit', r.value)
            } finally {
              busy.value = false
            }
          },
        },
        [
          ...state.value.fields.map((f) =>
            fieldInput(f, state.value.values[f.name], state.value.errors[f.name], props.disabled || busy.value, (v) => form.setValue(f.name, v), () => form.touch(f.name)),
          ),
          props.disabled
            ? null
            : h('div', { class: 'agx-form__actions' }, [
                props.cancellable ? h('button', { type: 'button', class: 'agx-button', onClick: () => emit('cancel') }, props.cancelLabel ?? 'Cancel') : null,
                h('button', { type: 'submit', class: 'agx-button agx-button--primary', disabled: busy.value }, props.submitLabel ?? 'Submit'),
              ]),
        ],
      )
  },
})

export const AgentGenerativeUI = defineComponent({
  name: 'AgentGenerativeUI',
  props: { uiId: String, experience: Object as PropType<GenerativeUIExperience> },
  setup(props) {
    const ctx = useAGXContext()
    const fromStore = useGenerativeUI(() => props.uiId ?? props.experience?.id ?? '')
    return () => {
      const exp = props.experience ?? fromStore.value
      if (!exp) return null
      const Custom = resolveByName(ctx.components.ui, exp.type)
      if (Custom) return h(Custom, { experience: exp })
      return h('div', { class: 'agx-ui', 'data-type': exp.type, 'data-status': exp.status }, [
        exp.title ? h('div', { class: 'agx-ui__title' }, exp.title) : null,
        exp.description ? h('div', { class: 'agx-ui__description' }, exp.description) : null,
        exp.fields
          ? h(AgentForm, {
              key: `${exp.id}-${exp.status}`,
              schema: exp.fields,
              initialValues: exp.value,
              submitLabel: exp.submitLabel,
              disabled: !exp.isActive,
              cancellable: true,
              onSubmit: (v: unknown) => exp.submit(v),
              onCancel: () => exp.cancel(),
            })
          : h('pre', { class: 'agx-code agx-ui__unknown' }, prettyJson(exp.props)),
      ])
    }
  },
})

/* ------------------------------------------------------------------ */
/* tool call                                                          */
/* ------------------------------------------------------------------ */

function toolIcon(status: ToolExperience['status']): VNodeChild {
  if (status === 'pending' || status === 'running') return h('span', { class: 'agx-spinner' })
  return ({ completed: '✓', error: '!', cancelled: '–', interrupted: '?' } as Record<string, string>)[status] ?? '•'
}

export const AGXToolCall = defineComponent({
  name: 'AGXToolCall',
  props: {
    toolCallId: String,
    experience: Object as PropType<ToolExperience>,
    defaultOpen: Boolean,
  },
  setup(props) {
    const ctx = useAGXContext()
    const fromStore = useToolExperience(() => props.toolCallId ?? props.experience?.id ?? '')
    const open = ref(props.defaultOpen)
    const now = ref(Date.now())
    let timer: ReturnType<typeof setInterval> | undefined
    onMounted(() => (timer = setInterval(() => (now.value = Date.now()), 1000)))
    onBeforeUnmount(() => timer && clearInterval(timer))
    return () => {
      const exp = props.experience ?? fromStore.value
      if (!exp) return null
      const Custom = resolveByName(ctx.components.tools, exp.name)
      if (Custom) return h(Custom, { experience: exp })
      const duration = exp.duration ?? (exp.isRunning ? Math.max(0, now.value - exp.toolCall.startedAt) : undefined)
      const expanded = open.value || exp.canApprove || !!exp.ui
      return h('div', { class: 'agx-tool-call', 'data-status': exp.status, 'data-tool': exp.name }, [
        h('div', { class: 'agx-tool-call__header', role: 'button', 'aria-expanded': String(expanded), onClick: () => (open.value = !open.value) }, [
          h('span', { class: 'agx-tool-call__icon' }, [toolIcon(exp.status)]),
          h('span', { class: 'agx-tool-call__title' }, [exp.title, h('span', { class: 'agx-tool-call__name' }, exp.name)]),
          duration !== undefined && exp.status !== 'interrupted' ? h('span', { class: 'agx-tool-call__duration' }, formatDuration(duration)) : null,
          h('span', { class: 'agx-badge', 'data-status': exp.status }, exp.statusLabel),
        ]),
        expanded
          ? h('div', { class: 'agx-tool-call__body' }, [
              exp.argumentsText || exp.arguments !== undefined
                ? h('div', [
                    h('div', { class: 'agx-tool-call__section-label' }, 'Arguments'),
                    h('pre', { class: 'agx-code agx-tool-call__args' }, exp.isStreamingArgs ? exp.argumentsText : prettyJson(exp.arguments ?? exp.argumentsText)),
                  ])
                : null,
              exp.hasResult
                ? h('div', [h('div', { class: 'agx-tool-call__section-label' }, 'Result'), h('pre', { class: 'agx-code agx-tool-call__result' }, prettyJson(exp.result))])
                : null,
              exp.error ? h('div', { class: 'agx-tool-call__error' }, exp.error.message) : null,
              exp.ui ? h(AgentGenerativeUI, { uiId: exp.ui.id }) : null,
            ])
          : null,
        exp.interrupt?.status === 'pending' && exp.interrupt.message
          ? h('div', { class: 'agx-tool-call__body' }, [h('div', { class: 'agx-interrupt__message' }, exp.interrupt.message)])
          : null,
        exp.actions.length ? h('div', { class: 'agx-tool-call__body' }, [actionBar(exp.actions, 'agx-tool-call__actions', 'sm')]) : null,
      ])
    }
  },
})
export const AgentToolCall = AGXToolCall

/* ------------------------------------------------------------------ */
/* interrupts                                                         */
/* ------------------------------------------------------------------ */

export const AgentInterrupt = defineComponent({
  name: 'AgentInterrupt',
  props: { interruptId: String, experience: Object as PropType<InterruptExperience> },
  setup(props) {
    const fromStore = useInterruptExperience(() => props.interruptId ?? props.experience?.id ?? '')
    return () => {
      const exp = props.experience ?? fromStore.value
      if (!exp) return null
      return h('div', { class: 'agx-interrupt', 'data-type': exp.type, 'data-status': exp.status, role: 'dialog', 'aria-label': exp.title }, [
        h('div', { class: 'agx-interrupt__title' }, exp.title),
        exp.message ? h('div', { class: 'agx-interrupt__message' }, exp.message) : null,
        exp.toolCall ? h('pre', { class: 'agx-code' }, `${exp.toolCall.name}(${stringifyResult(exp.toolCall.arguments ?? exp.toolCall.argumentsText)})`) : null,
        exp.fields && exp.isPending ? h(AgentForm, { schema: exp.fields, onSubmit: (v: unknown) => exp.submit(v) }) : null,
        exp.isPending
          ? actionBar(exp.actions, 'agx-interrupt__actions')
          : h('div', { class: 'agx-interrupt__result' }, exp.status === 'resolved' ? `✓ ${typeof exp.result === 'string' ? exp.result : stringifyResult(exp.result)}` : exp.status),
      ])
    }
  },
})
export const AgentApproval = AgentInterrupt

export const AgentInterrupts = defineComponent({
  name: 'AgentInterrupts',
  setup() {
    const pending = usePendingInterrupts()
    return () => h(Fragment, pending.value.filter((i) => !i.toolCall).map((i) => h(AgentInterrupt, { key: i.id, experience: i })))
  },
})

/* ------------------------------------------------------------------ */
/* activity / task                                                    */
/* ------------------------------------------------------------------ */

export const AgentActivity = defineComponent({
  name: 'AgentActivity',
  props: { activityId: String, experience: Object as PropType<ActivityExperience> },
  setup(props) {
    const fromStore = useActivityExperience(() => props.activityId ?? props.experience?.id ?? '')
    return () => {
      const exp = props.experience ?? fromStore.value
      if (!exp) return null
      return h('div', { class: 'agx-activity', 'data-type': exp.type, 'data-status': exp.status }, [
        h('div', { class: 'agx-activity__header' }, [
          exp.isActive ? h('span', { class: 'agx-spinner' }) : null,
          h('span', { class: 'agx-activity__title' }, exp.title),
          exp.progressPercent !== undefined ? h('span', { class: 'agx-badge' }, `${exp.progressPercent}%`) : null,
        ]),
        exp.isActive
          ? h('div', { class: 'agx-progress', 'data-indeterminate': String(exp.progress === undefined) }, [
              h('div', { class: 'agx-progress__bar', style: { width: `${exp.progressPercent ?? 0}%` } }),
            ])
          : null,
        exp.message ? h('div', { class: 'agx-activity__message' }, exp.message) : null,
        exp.items.length
          ? h(
              'ul',
              { class: 'agx-activity__items' },
              exp.items.map((it) => h('li', { key: it.id, 'data-status': it.status }, [it.title, it.detail ? h('span', { class: 'agx-activity__item-detail' }, it.detail) : null])),
            )
          : null,
      ])
    }
  },
})

export const AgentTask = defineComponent({
  name: 'AgentTask',
  props: { runId: String },
  setup(props) {
    const exp = useTaskExperience(() => props.runId)
    return () => {
      const t = exp.value
      if (!t.tasks.length) return null
      return h('div', { class: 'agx-task' }, [
        h('div', { class: 'agx-task__header' }, [h('span', t.current?.title ?? ''), h('span', `${t.completedCount}/${t.totalCount}`)]),
        h(
          'ul',
          { class: 'agx-task__list' },
          t.tasks.map((task) =>
            h('li', { key: task.id, class: 'agx-task__item', 'data-status': task.status }, [
              h('span', { class: 'agx-task__check' }, task.status === 'completed' ? '✓' : task.status === 'error' ? '!' : ''),
              h('span', { class: 'agx-task__title' }, task.title),
            ]),
          ),
        ),
      ])
    }
  },
})

/* ------------------------------------------------------------------ */
/* messages                                                           */
/* ------------------------------------------------------------------ */

function renderPart(part: MessagePart, streaming: boolean, components: AGXVueComponents): VNodeChild {
  switch (part.type) {
    case 'text':
      return h('div', { key: part.key, class: 'agx-message__text' }, [
        components.Text ? h(components.Text, { text: part.text, streaming }) : h(Markdown, { text: part.text }),
      ])
    case 'reasoning':
      return h(AgentReasoning, { key: part.key, part })
    case 'tool-call':
      return h(AGXToolCall, { key: part.key, toolCallId: part.toolCallId })
    case 'ui':
      return h(AgentGenerativeUI, { key: part.key, uiId: part.uiId })
    case 'activity':
      return h(AgentActivity, { key: part.key, activityId: part.activityId })
    case 'image':
      return h('img', { key: part.key, class: 'agx-message__image', src: part.url, alt: part.alt ?? '' })
    case 'file':
      return h('a', { key: part.key, class: 'agx-message__file', href: part.url, target: '_blank', rel: 'noopener noreferrer', download: part.name }, `📎 ${part.name}`)
    case 'data':
      return null
  }
}

export const MessageView = defineComponent({
  name: 'AgxMessageView',
  props: { experience: { type: Object as PropType<MessageExperience>, required: true } },
  setup(props) {
    const ctx = useAGXContext()
    return () => {
      const m = props.experience
      return h('div', { class: 'agx-message', 'data-role': m.role, 'data-status': m.status, 'data-message-id': m.id }, [
        h('div', { class: 'agx-message__body' }, [...m.parts.map((p) => renderPart(p, m.isStreaming, ctx.components)), m.isPendingContent ? typing() : null]),
        m.isAssistant ? actionBar(m.actions, 'agx-message__actions', 'sm') : null,
      ])
    }
  },
})

export const AgentMessage = defineComponent({
  name: 'AgentMessage',
  props: { messageId: { type: String, required: true } },
  setup(props) {
    const ctx = useAGXContext()
    const exp = useMessageExperience(() => props.messageId)
    return () => {
      if (!exp.value) return null
      if (ctx.components.Message) return h(ctx.components.Message, { experience: exp.value })
      return h(MessageView, { experience: exp.value })
    }
  },
})

export const AgentMessageList = defineComponent({
  name: 'AgentMessageList',
  props: {
    autoScroll: { type: Boolean, default: true },
    includeSystem: Boolean,
    empty: String,
    showInterrupts: { type: Boolean, default: true },
  },
  setup(props) {
    const list = useMessageList({ includeSystem: props.includeSystem })
    const version = useAgentState((s) => s.version)
    const el = ref<HTMLElement>()
    let stick = true
    const scroll = () => {
      if (!props.autoScroll || !stick || !el.value) return
      el.value.scrollTop = el.value.scrollHeight
    }
    watch(version, () => nextTick(scroll))
    onUpdated(scroll)
    return () => {
      const l = list.value
      return h(
        'div',
        {
          ref: el,
          class: 'agx-message-list',
          role: 'log',
          'aria-live': 'polite',
          'aria-busy': String(l.isRunning),
          onScroll: (e: Event) => {
            const t = e.currentTarget as HTMLElement
            stick = t.scrollHeight - t.scrollTop - t.clientHeight < 48
          },
        },
        [
          l.isEmpty && !l.showTypingIndicator ? h('div', { class: 'agx-message-list__empty' }, props.empty ?? l.emptyLabel) : null,
          ...l.messageIds.map((id) => h(AgentMessage, { key: id, messageId: id })),
          l.showTypingIndicator ? h('div', { class: 'agx-message', 'data-role': 'assistant' }, [typing()]) : null,
          props.showInterrupts ? h(AgentInterrupts) : null,
        ],
      )
    }
  },
})

/* ------------------------------------------------------------------ */
/* composer                                                           */
/* ------------------------------------------------------------------ */

export const AgentComposer = defineComponent({
  name: 'AgentComposer',
  props: {
    placeholder: String,
    attachments: { type: Boolean, default: true },
    accept: String,
    autofocus: Boolean,
    allowSendWhileRunning: Boolean,
  },
  setup(props) {
    const { state, controller } = useComposer({ placeholder: props.placeholder, allowSendWhileRunning: props.allowSendWhileRunning })
    const file = ref<HTMLInputElement>()
    return () => {
      const c = state.value
      return h(
        'form',
        {
          class: 'agx-composer',
          'data-status': c.status,
          onSubmit: (e: Event) => {
            e.preventDefault()
            void controller.submit()
          },
        },
        [
          c.attachments.length
            ? h(
                'div',
                { class: 'agx-composer__attachments' },
                c.attachments.map((a) =>
                  h('span', { key: a.id, class: 'agx-chip' }, [
                    a.name,
                    h('button', { type: 'button', 'aria-label': `remove ${a.name}`, onClick: () => controller.removeAttachment(a.id) }, '×'),
                  ]),
                ),
              )
            : null,
          h('textarea', {
            class: 'agx-composer__input',
            rows: 1,
            value: c.value,
            placeholder: c.placeholder,
            autofocus: props.autofocus,
            'aria-label': c.placeholder,
            onInput: (e: Event) => controller.setValue((e.target as HTMLTextAreaElement).value),
            onKeydown: (e: KeyboardEvent) => {
              if (controller.handleKeyDown({ key: e.key, shiftKey: e.shiftKey, isComposing: e.isComposing, keyCode: e.keyCode })) e.preventDefault()
            },
          }),
          h('div', { class: 'agx-composer__footer' }, [
            props.attachments
              ? [
                  h('input', {
                    ref: file,
                    type: 'file',
                    multiple: true,
                    accept: props.accept,
                    hidden: true,
                    onChange: async (e: Event) => {
                      const input = e.target as HTMLInputElement
                      for (const f of Array.from(input.files ?? [])) controller.addAttachment(await fileToAttachment(f))
                      input.value = ''
                    },
                  }),
                  h('button', { type: 'button', class: 'agx-button agx-button--ghost agx-button--sm', 'aria-label': 'attach', onClick: () => file.value?.click() }, '📎'),
                ]
              : null,
            h('span', { class: 'agx-composer__spacer' }),
            c.canStop
              ? h('button', { type: 'button', class: 'agx-button agx-button--danger', onClick: () => controller.stop() }, c.stopLabel)
              : h('button', { type: 'submit', class: 'agx-button agx-button--primary', disabled: !c.canSubmit }, c.submitLabel),
          ]),
        ],
      )
    }
  },
})

/* ------------------------------------------------------------------ */
/* chat                                                               */
/* ------------------------------------------------------------------ */

export const AgentChat = defineComponent({
  name: 'AgentChat',
  setup() {
    return () =>
      h('div', { class: 'agx-chat agx-root' }, [
        h(AgentMessageList),
        h('div', { class: 'agx-chat__footer' }, [h(AgentProgress), h(AgentErrors), h(AgentComposer)]),
      ])
  },
})
