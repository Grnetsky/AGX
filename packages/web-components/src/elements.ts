/**
 * AGX custom elements (spec §16): usable from React, Vue, Svelte, Angular,
 * plain HTML or low-code platforms.
 *
 *   <agx-provider>            set `.agent` on it (or call setDefaultAgent)
 *     <agx-chat></agx-chat>
 *   </agx-provider>
 *
 * Elements render into light DOM with the shared `agx-*` classes, so the
 * same @agx-js/theme stylesheet styles them.
 */

import { stringifyResult, type Agent } from '@agx-js/core'
import {
  activityExperience,
  agentExperience,
  createComposer,
  createExperience,
  createFormController,
  errorExperience,
  fileToAttachment,
  generativeUIExperience,
  interruptExperience,
  messageExperience,
  messageListExperience,
  parseMarkdown,
  pendingInterruptsExperience,
  progressExperience,
  taskExperience,
  toolExperience,
  type ActivityExperience,
  type AgentExperience,
  type ComposerController,
  type ComposerSnapshot,
  type ErrorExperience,
  type ExperienceAction,
  type FormController,
  type FormField,
  type FormSnapshot,
  type GenerativeUIExperience,
  type InterruptExperience,
  type MdBlock,
  type MdInline,
  type MessageExperience,
  type MessageListExperience,
  type MessagePart,
  type ProgressExperience,
  type TaskExperience,
  type ToolExperience,
} from '@agx-js/experience'
import { h, patchHost, type VChild, type VElement } from './vdom'

/* ------------------------------------------------------------------ */
/* agent resolution                                                   */
/* ------------------------------------------------------------------ */

let defaultAgent: Agent | undefined

/** Agent used by elements outside any <agx-provider>. */
export function setDefaultAgent(agent: Agent | undefined): void {
  defaultAgent = agent
  if (typeof document !== 'undefined') refreshAll(document)
}

function refreshAll(root: ParentNode): void {
  root.querySelectorAll('*').forEach((el) => {
    if (el instanceof AGXElement) el.refresh()
  })
}

interface Source<S> {
  getSnapshot(): S
  subscribe(listener: (v: S) => void): () => void
  destroy?(): void
}

/* ------------------------------------------------------------------ */
/* base element                                                       */
/* ------------------------------------------------------------------ */

export abstract class AGXElement<S = unknown> extends HTMLElement {
  private _agent?: Agent
  private boundAgent?: Agent
  private source?: Source<S>
  private unsubscribe?: () => void
  private prevRoot: VElement | null = null
  private scheduled = false
  /** Host class applied in addition to the view's root props. */
  protected readonly hostClass: string = ''

  get agent(): Agent | undefined {
    if (this._agent) return this._agent
    const provider = this.closest('agx-provider') as AGXProvider | null
    return provider?.agent ?? defaultAgent
  }

  set agent(agent: Agent | undefined) {
    this._agent = agent
    this.refresh()
  }

  connectedCallback(): void {
    this.refresh()
  }

  disconnectedCallback(): void {
    this.teardown()
  }

  attributeChangedCallback(): void {
    if (this.isConnected) this.refresh(true)
  }

  /** Re-resolve the agent / source and render. */
  refresh(force = false): void {
    if (!this.isConnected) return
    const agent = this.agent
    if (!agent) {
      this.teardown()
      return
    }
    if (agent !== this.boundAgent || force || !this.source) {
      this.teardown()
      this.boundAgent = agent
      this.source = this.createSource(agent)
      this.unsubscribe = this.source.subscribe(() => this.requestRender())
    }
    this.renderNow()
  }

  protected teardown(): void {
    this.unsubscribe?.()
    this.source?.destroy?.()
    this.unsubscribe = undefined
    this.source = undefined
    this.boundAgent = undefined
  }

  protected requestRender(): void {
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.renderNow()
    })
  }

  protected renderNow(): void {
    if (!this.source || !this.boundAgent) return
    const root = this.view(this.source.getSnapshot(), this.boundAgent)
    if (root && this.hostClass) {
      root.props = { ...root.props, class: [this.hostClass, root.props.class].filter(Boolean).join(' ') }
    }
    patchHost(this, root, this.prevRoot)
    this.prevRoot = root
    this.afterRender()
  }

  protected afterRender(): void {}

  protected abstract createSource(agent: Agent): Source<S>
  protected abstract view(snapshot: S, agent: Agent): VElement | null
}

/* ------------------------------------------------------------------ */
/* shared view helpers                                                */
/* ------------------------------------------------------------------ */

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

function actionButton(a: ExperienceAction, size?: 'sm'): VElement {
  return h(
    'button',
    {
      key: a.type,
      type: 'button',
      class: cx('agx-button', a.intent !== 'default' && `agx-button--${a.intent}`, size === 'sm' && 'agx-button--sm'),
      'data-action': a.type,
      disabled: a.disabled,
      onClick: () => void a.run(),
    },
    a.label,
  )
}

function actionBar(actions: ExperienceAction[], className: string, size?: 'sm'): VElement | null {
  return actions.length ? h('div', { class: className }, actions.map((a) => actionButton(a, size))) : null
}

const typing = () => h('span', { class: 'agx-typing', 'aria-label': 'typing' }, h('span'), h('span'), h('span'))

function mdInline(nodes: MdInline[]): VChild[] {
  return nodes.map((n) => {
    switch (n.type) {
      case 'text':
        return n.text
      case 'code':
        return h('code', null, n.text)
      case 'strong':
        return h('strong', null, mdInline(n.children))
      case 'em':
        return h('em', null, mdInline(n.children))
      case 'del':
        return h('del', null, mdInline(n.children))
      case 'link':
        return h('a', { href: n.href, target: '_blank', rel: 'noopener noreferrer' }, mdInline(n.children))
      case 'br':
        return h('br')
    }
  })
}

export function mdBlocks(blocks: MdBlock[]): VElement[] {
  return blocks.map((b) => {
    switch (b.type) {
      case 'paragraph':
        return h('p', null, mdInline(b.children))
      case 'heading':
        return h(`h${b.level}`, null, mdInline(b.children))
      case 'code':
        return h('pre', { 'data-lang': b.lang, 'data-open': b.open || undefined }, h('code', null, b.text))
      case 'list':
        return h(b.ordered ? 'ol' : 'ul', b.ordered ? { start: b.start } : null, b.items.map((it) => h('li', null, mdBlocks(it))))
      case 'blockquote':
        return h('blockquote', null, mdBlocks(b.children))
      case 'hr':
        return h('hr')
    }
  })
}

/* ------------------------------------------------------------------ */
/* <agx-provider>                                                     */
/* ------------------------------------------------------------------ */

export class AGXProvider extends HTMLElement {
  private _agent?: Agent
  get agent(): Agent | undefined {
    return this._agent
  }
  set agent(agent: Agent | undefined) {
    this._agent = agent
    refreshAll(this)
  }
  connectedCallback(): void {
    if (!this.style.display) this.style.display = 'contents'
  }
}

/* ------------------------------------------------------------------ */
/* status / progress / errors                                         */
/* ------------------------------------------------------------------ */

export class AGXStatusElement extends AGXElement<AgentExperience> {
  protected createSource(agent: Agent) {
    return createExperience(agent, agentExperience, undefined)
  }
  protected view(exp: AgentExperience) {
    return h('div', { class: 'agx-status', 'data-status': exp.status, role: 'status' }, h('span', { class: 'agx-status__dot' }), exp.statusLabel)
  }
}

export class AGXProgressElement extends AGXElement<ProgressExperience> {
  protected createSource(agent: Agent) {
    return createExperience(agent, progressExperience, undefined)
  }
  protected view(p: ProgressExperience) {
    if (!p.isActive) return h('div', { hidden: true })
    return h(
      'div',
      { class: 'agx-progress', 'data-indeterminate': String(p.isIndeterminate), role: 'progressbar', hidden: false, style: { display: 'block' } },
      h('div', { class: 'agx-progress__bar', style: { width: `${Math.round((p.value ?? 0) * 100)}%` } }),
    )
  }
}

export class AGXErrorsElement extends AGXElement<ErrorExperience> {
  protected createSource(agent: Agent) {
    return createExperience(agent, errorExperience, undefined)
  }
  protected view(exp: ErrorExperience) {
    return h(
      'div',
      { style: { display: exp.hasErrors ? 'flex' : 'none', flexDirection: 'column', gap: '6px' } },
      exp.errors.slice(-3).map((e) =>
        h(
          'div',
          { key: e.id, class: 'agx-error', role: 'alert', 'data-source': e.source },
          h('span', { class: 'agx-error__message' }, h('span', { class: 'agx-error__code' }, e.code), e.message),
          h(
            'div',
            { class: 'agx-error__actions' },
            e.canRetry ? h('button', { type: 'button', class: 'agx-button agx-button--sm agx-button--primary', onClick: () => void e.retry() }, '↻') : null,
            h('button', { type: 'button', class: 'agx-button agx-button--sm agx-button--ghost', 'aria-label': 'dismiss', onClick: () => void e.dismiss() }, '✕'),
          ),
        ),
      ),
    )
  }
}

/* ------------------------------------------------------------------ */
/* <agx-markdown text="...">                                          */
/* ------------------------------------------------------------------ */

export class AGXMarkdownElement extends HTMLElement {
  static observedAttributes = ['text']
  private _text = ''
  private prev: VElement | null = null
  get text(): string {
    return this._text
  }
  set text(v: string) {
    this._text = v
    this.render()
  }
  attributeChangedCallback(_n: string, _o: string, v: string): void {
    this.text = v ?? ''
  }
  connectedCallback(): void {
    this.render()
  }
  private render(): void {
    const root = h('div', null, mdBlocks(parseMarkdown(this._text)))
    patchHost(this, root, this.prev)
    this.prev = root
  }
}

/* ------------------------------------------------------------------ */
/* <agx-form>                                                         */
/* ------------------------------------------------------------------ */

function fieldView(field: FormField, snap: FormSnapshot, form: FormController, disabled: boolean): VElement {
  const id = `agx-field-${field.name}-${Math.abs(hash(field.label))}`
  const value = snap.values[field.name]
  const error = snap.errors[field.name]
  const common = {
    id,
    name: field.name,
    class: 'agx-input',
    disabled: disabled || field.readOnly,
    'aria-invalid': String(!!error),
    onBlur: () => form.touch(field.name),
  }
  let input: VElement
  switch (field.type) {
    case 'boolean':
      input = h('input', { ...common, type: 'checkbox', checked: value === true, onChange: (e: Event) => form.setValue(field.name, (e.target as HTMLInputElement).checked) })
      break
    case 'text':
    case 'json':
      input = h('textarea', {
        ...common,
        placeholder: field.placeholder,
        value: typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value, null, 2),
        onInput: (e: Event) => form.setValue(field.name, (e.target as HTMLTextAreaElement).value),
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
            form.setValue(field.name, multiple ? Array.from(el.selectedOptions).map((o) => o.value) : el.value)
          },
        },
        multiple ? null : h('option', { value: '', disabled: true, selected: selected[0] === '' }, field.placeholder ?? '—'),
        (field.options ?? []).map((o) => h('option', { value: String(o.value), selected: selected.includes(String(o.value)) }, o.label)),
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
        onInput: (e: Event) => form.setValue(field.name, (e.target as HTMLInputElement).value),
      })
    }
  }
  const label = h('label', { class: 'agx-field__label', for: id }, field.label, field.required && field.type !== 'boolean' ? h('span', { class: 'agx-field__required' }, '*') : null)
  return h(
    'div',
    { key: field.name, class: 'agx-field', 'data-type': field.type },
    field.type === 'boolean' ? [input, label] : [label, input],
    field.description ? h('span', { class: 'agx-field__description' }, field.description) : null,
    error ? h('span', { class: 'agx-field__error' }, error) : null,
  )
}

function hash(s: string): number {
  let x = 0
  for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0
  return x
}

/**
 * `<agx-form>`: schema-driven form. Set `.schema` (and optionally
 * `.initialValues`); listen for `agx-submit` / `agx-cancel` events.
 */
export class AGXFormElement extends HTMLElement {
  private _schema: unknown
  private _initial: unknown
  private controller?: FormController
  private unsub?: () => void
  private prev: VElement | null = null
  submitLabel = 'Submit'
  cancelLabel = 'Cancel'
  cancellable = false
  disabled = false

  get schema(): unknown {
    return this._schema
  }
  set schema(v: unknown) {
    if (this.controller && JSON.stringify(v) === JSON.stringify(this._schema)) return
    this._schema = v
    this.setup()
  }
  get initialValues(): unknown {
    return this._initial
  }
  set initialValues(v: unknown) {
    if (this.controller && JSON.stringify(v) === JSON.stringify(this._initial)) return
    this._initial = v
    this.setup()
  }
  get form(): FormController | undefined {
    return this.controller
  }
  connectedCallback(): void {
    if (!this.controller) this.setup()
    else this.render()
  }
  disconnectedCallback(): void {
    // keep controller (element may be moved)
  }
  private setup(): void {
    this.unsub?.()
    this.controller = createFormController(this._schema, { initialValues: this._initial })
    this.unsub = this.controller.subscribe(() => this.render())
    this.render()
  }
  render(): void {
    const form = this.controller
    if (!form || !this.isConnected) return
    const snap = form.getSnapshot()
    const root = h(
      'div',
      {
        class: 'agx-form',
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
            e.preventDefault()
            this.submit()
          }
        },
      },
      snap.fields.map((f) => fieldView(f, snap, form, this.disabled)),
      this.disabled
        ? null
        : h(
            'div',
            { class: 'agx-form__actions' },
            this.cancellable
              ? h('button', { type: 'button', class: 'agx-button', onClick: () => this.dispatchEvent(new CustomEvent('agx-cancel', { bubbles: true, composed: true })) }, this.cancelLabel)
              : null,
            h('button', { type: 'button', class: 'agx-button agx-button--primary', 'data-action': 'submit', onClick: () => this.submit() }, this.submitLabel),
          ),
    )
    patchHost(this, root, this.prev)
    this.prev = root
  }
  submit(): boolean {
    const r = this.controller?.submit()
    if (!r || !r.ok) return false
    this.dispatchEvent(new CustomEvent('agx-submit', { detail: r.value, bubbles: true, composed: true }))
    return true
  }
}

/* ------------------------------------------------------------------ */
/* <agx-ui ui-id>                                                     */
/* ------------------------------------------------------------------ */

const uiRenderers = new Map<string, (exp: GenerativeUIExperience) => HTMLElement>()

/** Register a custom element factory for a generative UI type. */
export function registerUIRenderer(type: string, factory: (exp: GenerativeUIExperience) => HTMLElement): () => void {
  uiRenderers.set(type, factory)
  return () => uiRenderers.delete(type)
}

const toolRenderers = new Map<string, (exp: ToolExperience) => HTMLElement>()

/** Register a custom element factory for a tool name. */
export function registerToolRenderer(name: string, factory: (exp: ToolExperience) => HTMLElement): () => void {
  toolRenderers.set(name, factory)
  return () => toolRenderers.delete(name)
}

function mountCustom(host: HTMLElement, el: HTMLElement): void {
  if (host.firstChild !== el || host.childNodes.length !== 1) host.replaceChildren(el)
}

export class AGXUIElement extends AGXElement<GenerativeUIExperience | undefined> {
  static observedAttributes = ['ui-id']
  protected createSource(agent: Agent) {
    return createExperience(agent, generativeUIExperience, { uiId: this.getAttribute('ui-id') ?? '' })
  }
  protected view(exp: GenerativeUIExperience | undefined) {
    if (!exp) return null
    const factory = uiRenderers.get(exp.type)
    if (factory) {
      mountCustom(this, factory(exp))
      return null
    }
    return h(
      'div',
      { class: 'agx-ui', 'data-type': exp.type, 'data-status': exp.status },
      exp.title ? h('div', { class: 'agx-ui__title' }, exp.title) : null,
      exp.description ? h('div', { class: 'agx-ui__description' }, exp.description) : null,
      exp.fields
        ? h('agx-form', {
            key: `${exp.id}-${exp.status}`,
            '.cancellable': true,
            '.disabled': !exp.isActive,
            '.submitLabel': exp.submitLabel ?? 'Submit',
            '.initialValues': exp.value,
            '.schema': exp.fields,
            'onAgx-submit': (e: CustomEvent) => {
              e.stopPropagation()
              void exp.submit(e.detail)
            },
            'onAgx-cancel': (e: Event) => {
              e.stopPropagation()
              void exp.cancel()
            },
          })
        : h('pre', { class: 'agx-code agx-ui__unknown' }, prettyJson(exp.props)),
    )
  }
}

/* ------------------------------------------------------------------ */
/* <agx-tool-call tool-call-id>                                       */
/* ------------------------------------------------------------------ */

export class AGXToolCallElement extends AGXElement<ToolExperience | undefined> {
  static observedAttributes = ['tool-call-id', 'default-open']
  private open = false
  private timer?: ReturnType<typeof setInterval>
  private _experience?: ToolExperience

  /** Render a given experience instead of looking one up (spec §16). */
  get experience(): ToolExperience | undefined {
    return this._experience
  }
  set experience(exp: ToolExperience | undefined) {
    this._experience = exp
    this.refresh(true)
  }

  override connectedCallback(): void {
    this.open = this.hasAttribute('default-open')
    super.connectedCallback()
    this.timer = setInterval(() => {
      const exp = this._experience
      if (exp?.isRunning || this.querySelector('.agx-tool-call[data-status="running"]')) this.requestRender()
    }, 1000)
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback()
    if (this.timer) clearInterval(this.timer)
  }
  protected createSource(agent: Agent): Source<ToolExperience | undefined> {
    if (this._experience) {
      const exp = this._experience
      return { getSnapshot: () => exp, subscribe: () => () => {} }
    }
    return createExperience(agent, toolExperience, { toolCallId: this.getAttribute('tool-call-id') ?? '' })
  }
  protected view(exp: ToolExperience | undefined) {
    if (!exp) return null
    const factory = toolRenderers.get(exp.name)
    if (factory) {
      mountCustom(this, factory(exp))
      return null
    }
    const icon =
      exp.status === 'pending' || exp.status === 'running'
        ? h('span', { class: 'agx-spinner' })
        : ({ completed: '✓', error: '!', cancelled: '–', interrupted: '?' } as Record<string, string>)[exp.status] ?? '•'
    const duration = exp.duration ?? (exp.isRunning ? Math.max(0, Date.now() - exp.toolCall.startedAt) : undefined)
    const expanded = this.open || exp.canApprove || !!exp.ui
    return h(
      'div',
      { class: 'agx-tool-call', 'data-status': exp.status, 'data-tool': exp.name, style: { display: 'block' } },
      h(
        'div',
        {
          class: 'agx-tool-call__header',
          role: 'button',
          'aria-expanded': String(expanded),
          onClick: () => {
            this.open = !this.open
            this.requestRender()
          },
        },
        h('span', { class: 'agx-tool-call__icon' }, icon),
        h('span', { class: 'agx-tool-call__title' }, exp.title, h('span', { class: 'agx-tool-call__name' }, exp.name)),
        duration !== undefined && exp.status !== 'interrupted' ? h('span', { class: 'agx-tool-call__duration' }, formatDuration(duration)) : null,
        h('span', { class: 'agx-badge', 'data-status': exp.status }, exp.statusLabel),
      ),
      expanded
        ? h(
            'div',
            { class: 'agx-tool-call__body' },
            exp.argumentsText || exp.arguments !== undefined
              ? h(
                  'div',
                  null,
                  h('div', { class: 'agx-tool-call__section-label' }, 'Arguments'),
                  h('pre', { class: 'agx-code agx-tool-call__args' }, exp.isStreamingArgs ? exp.argumentsText : prettyJson(exp.arguments ?? exp.argumentsText)),
                )
              : null,
            exp.hasResult
              ? h('div', null, h('div', { class: 'agx-tool-call__section-label' }, 'Result'), h('pre', { class: 'agx-code agx-tool-call__result' }, prettyJson(exp.result)))
              : null,
            exp.error ? h('div', { class: 'agx-tool-call__error' }, exp.error.message) : null,
            exp.ui ? h('agx-ui', { 'ui-id': exp.ui.id, key: exp.ui.id }) : null,
          )
        : null,
      exp.interrupt?.status === 'pending' && exp.interrupt.message
        ? h('div', { class: 'agx-tool-call__body' }, h('div', { class: 'agx-interrupt__message' }, exp.interrupt.message))
        : null,
      exp.actions.length ? h('div', { class: 'agx-tool-call__body' }, actionBar(exp.actions, 'agx-tool-call__actions', 'sm')) : null,
    )
  }
}

/* ------------------------------------------------------------------ */
/* interrupts                                                         */
/* ------------------------------------------------------------------ */

function interruptView(exp: InterruptExperience): VElement {
  return h(
    'div',
    { key: exp.id, class: 'agx-interrupt', 'data-type': exp.type, 'data-status': exp.status, role: 'dialog', 'aria-label': exp.title },
    h('div', { class: 'agx-interrupt__title' }, exp.title),
    exp.message ? h('div', { class: 'agx-interrupt__message' }, exp.message) : null,
    exp.toolCall ? h('pre', { class: 'agx-code' }, `${exp.toolCall.name}(${stringifyResult(exp.toolCall.arguments ?? exp.toolCall.argumentsText)})`) : null,
    exp.fields && exp.isPending
      ? h('agx-form', {
          '.schema': exp.fields,
          'onAgx-submit': (e: CustomEvent) => {
            e.stopPropagation()
            void exp.submit(e.detail)
          },
        })
      : null,
    exp.isPending
      ? actionBar(exp.actions, 'agx-interrupt__actions')
      : h('div', { class: 'agx-interrupt__result' }, exp.status === 'resolved' ? `✓ ${typeof exp.result === 'string' ? exp.result : stringifyResult(exp.result)}` : exp.status),
  )
}

export class AGXInterruptElement extends AGXElement<InterruptExperience | undefined> {
  static observedAttributes = ['interrupt-id']
  protected createSource(agent: Agent) {
    return createExperience(agent, interruptExperience, { interruptId: this.getAttribute('interrupt-id') ?? '' })
  }
  protected view(exp: InterruptExperience | undefined) {
    if (!exp) return null
    const v = interruptView(exp)
    return h('div', null, v)
  }
}

export class AGXInterruptsElement extends AGXElement<InterruptExperience[]> {
  protected createSource(agent: Agent) {
    return createExperience(agent, pendingInterruptsExperience, undefined)
  }
  protected view(list: InterruptExperience[]) {
    return h('div', { style: { display: 'contents' } }, list.filter((i) => !i.toolCall).map(interruptView))
  }
}

/* ------------------------------------------------------------------ */
/* activity / task                                                    */
/* ------------------------------------------------------------------ */

export class AGXActivityElement extends AGXElement<ActivityExperience | undefined> {
  static observedAttributes = ['activity-id']
  protected createSource(agent: Agent) {
    return createExperience(agent, activityExperience, { activityId: this.getAttribute('activity-id') ?? '' })
  }
  protected view(exp: ActivityExperience | undefined) {
    if (!exp) return null
    return h(
      'div',
      { class: 'agx-activity', 'data-type': exp.type, 'data-status': exp.status },
      h(
        'div',
        { class: 'agx-activity__header' },
        exp.isActive ? h('span', { class: 'agx-spinner' }) : null,
        h('span', { class: 'agx-activity__title' }, exp.title),
        exp.progressPercent !== undefined ? h('span', { class: 'agx-badge' }, `${exp.progressPercent}%`) : null,
      ),
      exp.isActive
        ? h('div', { class: 'agx-progress', 'data-indeterminate': String(exp.progress === undefined) }, h('div', { class: 'agx-progress__bar', style: { width: `${exp.progressPercent ?? 0}%` } }))
        : null,
      exp.message ? h('div', { class: 'agx-activity__message' }, exp.message) : null,
      exp.items.length
        ? h(
            'ul',
            { class: 'agx-activity__items' },
            exp.items.map((it) => h('li', { key: it.id, 'data-status': it.status }, it.title, it.detail ? h('span', { class: 'agx-activity__item-detail' }, it.detail) : null)),
          )
        : null,
    )
  }
}

export class AGXTaskElement extends AGXElement<TaskExperience> {
  static observedAttributes = ['run-id']
  protected createSource(agent: Agent) {
    return createExperience(agent, taskExperience, { runId: this.getAttribute('run-id') ?? undefined })
  }
  protected view(t: TaskExperience) {
    if (!t.tasks.length) return h('div', { hidden: true })
    return h(
      'div',
      { class: 'agx-task', hidden: false },
      h('div', { class: 'agx-task__header' }, h('span', null, t.current?.title ?? ''), h('span', null, `${t.completedCount}/${t.totalCount}`)),
      h(
        'ul',
        { class: 'agx-task__list' },
        t.tasks.map((task) =>
          h(
            'li',
            { key: task.id, class: 'agx-task__item', 'data-status': task.status },
            h('span', { class: 'agx-task__check' }, task.status === 'completed' ? '✓' : task.status === 'error' ? '!' : ''),
            h('span', { class: 'agx-task__title' }, task.title),
          ),
        ),
      ),
    )
  }
}

/* ------------------------------------------------------------------ */
/* messages                                                           */
/* ------------------------------------------------------------------ */

function partView(part: MessagePart): VChild {
  switch (part.type) {
    case 'text':
      return h('div', { key: part.key, class: 'agx-message__text' }, mdBlocks(parseMarkdown(part.text)))
    case 'reasoning':
      return h(
        'details',
        { key: part.key, class: 'agx-reasoning', 'data-streaming': String(part.isStreaming), open: part.isStreaming },
        h('summary', null, part.isStreaming ? h('span', { class: 'agx-spinner' }) : null, part.title ? `${part.label} · ${part.title}` : part.label),
        h('div', { class: 'agx-reasoning__text' }, part.text),
      )
    case 'tool-call':
      return h('agx-tool-call', { key: part.key, 'tool-call-id': part.toolCallId })
    case 'ui':
      return h('agx-ui', { key: part.key, 'ui-id': part.uiId })
    case 'activity':
      return h('agx-activity', { key: part.key, 'activity-id': part.activityId })
    case 'image':
      return h('img', { key: part.key, class: 'agx-message__image', src: part.url, alt: part.alt ?? '' })
    case 'file':
      return h('a', { key: part.key, class: 'agx-message__file', href: part.url, target: '_blank', rel: 'noopener noreferrer', download: part.name }, `📎 ${part.name}`)
    case 'data':
      return null
  }
}

export class AGXMessageElement extends AGXElement<MessageExperience | undefined> {
  static observedAttributes = ['message-id']
  protected override readonly hostClass = 'agx-message'
  protected createSource(agent: Agent) {
    return createExperience(agent, messageExperience, { messageId: this.getAttribute('message-id') ?? '' })
  }
  protected view(m: MessageExperience | undefined) {
    if (!m) return null
    return h(
      'div',
      { 'data-role': m.role, 'data-status': m.status, 'data-message-id': m.id },
      h('div', { class: 'agx-message__body' }, m.parts.map(partView), m.isPendingContent ? typing() : null),
      m.isAssistant ? actionBar(m.actions, 'agx-message__actions', 'sm') : null,
    )
  }
}

export class AGXMessageListElement extends AGXElement<MessageListExperience> {
  protected override readonly hostClass = 'agx-message-list'
  private stick = true
  private observer?: MutationObserver

  override connectedCallback(): void {
    super.connectedCallback()
    this.addEventListener('scroll', this.onScroll)
    if (typeof MutationObserver !== 'undefined') {
      this.observer = new MutationObserver(() => this.scrollToEnd())
      this.observer.observe(this, { childList: true, subtree: true, characterData: true })
    }
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback()
    this.removeEventListener('scroll', this.onScroll)
    this.observer?.disconnect()
  }
  private onScroll = () => {
    this.stick = this.scrollHeight - this.scrollTop - this.clientHeight < 48
  }
  private scrollToEnd(): void {
    if (this.stick && !this.hasAttribute('no-autoscroll')) this.scrollTop = this.scrollHeight
  }
  protected createSource(agent: Agent) {
    return createExperience(agent, messageListExperience, { includeSystem: this.hasAttribute('include-system') })
  }
  protected view(l: MessageListExperience) {
    return h(
      'div',
      { role: 'log', 'aria-live': 'polite', 'aria-busy': String(l.isRunning), style: { display: 'flex' } },
      l.isEmpty && !l.showTypingIndicator ? h('div', { key: '__empty', class: 'agx-message-list__empty' }, this.getAttribute('empty-text') ?? l.emptyLabel) : null,
      l.messageIds.map((id) => h('agx-message', { key: id, 'message-id': id })),
      l.showTypingIndicator ? h('div', { key: '__typing', class: 'agx-message', 'data-role': 'assistant' }, typing()) : null,
      this.hasAttribute('no-interrupts') ? null : h('agx-interrupts', { key: '__interrupts' }),
    )
  }
  protected override afterRender(): void {
    this.scrollToEnd()
  }
}

/* ------------------------------------------------------------------ */
/* <agx-composer>                                                     */
/* ------------------------------------------------------------------ */

export class AGXComposerElement extends AGXElement<ComposerSnapshot> {
  static observedAttributes = ['placeholder', 'allow-send-while-running']
  protected override readonly hostClass = 'agx-composer'
  private controller?: ComposerController
  private fileInput?: HTMLInputElement

  /** The underlying framework-agnostic controller. */
  get composer(): ComposerController | undefined {
    return this.controller
  }

  protected createSource(agent: Agent): Source<ComposerSnapshot> {
    this.controller?.destroy()
    const controller = createComposer({
      agent,
      placeholder: this.getAttribute('placeholder') ?? undefined,
      allowSendWhileRunning: this.hasAttribute('allow-send-while-running'),
    })
    this.controller = controller
    return { getSnapshot: controller.getSnapshot, subscribe: controller.subscribe, destroy: controller.destroy }
  }

  protected view(c: ComposerSnapshot) {
    const ctl = this.controller!
    return h(
      'div',
      { 'data-status': c.status, style: { display: 'flex' } },
      c.attachments.length
        ? h(
            'div',
            { key: 'att', class: 'agx-composer__attachments' },
            c.attachments.map((a) =>
              h('span', { key: a.id, class: 'agx-chip' }, a.name, h('button', { type: 'button', 'aria-label': `remove ${a.name}`, onClick: () => ctl.removeAttachment(a.id) }, '×')),
            ),
          )
        : null,
      h('textarea', {
        key: 'input',
        class: 'agx-composer__input',
        rows: 1,
        value: c.value,
        placeholder: c.placeholder,
        'aria-label': c.placeholder,
        onInput: (e: Event) => ctl.setValue((e.target as HTMLTextAreaElement).value),
        onKeydown: (e: KeyboardEvent) => {
          if (ctl.handleKeyDown({ key: e.key, shiftKey: e.shiftKey, isComposing: e.isComposing, keyCode: e.keyCode })) e.preventDefault()
        },
      }),
      h(
        'div',
        { key: 'footer', class: 'agx-composer__footer' },
        this.hasAttribute('no-attachments')
          ? null
          : [
              h('input', {
                key: 'file',
                type: 'file',
                multiple: true,
                hidden: true,
                accept: this.getAttribute('accept') ?? undefined,
                ref: (el: HTMLInputElement) => (this.fileInput = el),
                onChange: async (e: Event) => {
                  const input = e.target as HTMLInputElement
                  for (const f of Array.from(input.files ?? [])) ctl.addAttachment(await fileToAttachment(f))
                  input.value = ''
                },
              }),
              h('button', { key: 'attach', type: 'button', class: 'agx-button agx-button--ghost agx-button--sm', 'aria-label': 'attach', onClick: () => this.fileInput?.click() }, '📎'),
            ],
        h('span', { key: 'sp', class: 'agx-composer__spacer' }),
        c.canStop
          ? h('button', { key: 'stop', type: 'button', class: 'agx-button agx-button--danger', 'data-action': 'stop', onClick: () => void ctl.stop() }, c.stopLabel)
          : h('button', { key: 'send', type: 'button', class: 'agx-button agx-button--primary', 'data-action': 'send', disabled: !c.canSubmit, onClick: () => void ctl.submit() }, c.submitLabel),
      ),
    )
  }
}

/* ------------------------------------------------------------------ */
/* <agx-chat>                                                         */
/* ------------------------------------------------------------------ */

export class AGXChatElement extends HTMLElement {
  connectedCallback(): void {
    if (this.childElementCount) return
    this.classList.add('agx-chat', 'agx-root')
    if (!this.style.display) this.style.display = 'flex'
    const list = document.createElement('agx-message-list')
    const footer = document.createElement('div')
    footer.className = 'agx-chat__footer'
    footer.append(document.createElement('agx-progress'), document.createElement('agx-errors'), document.createElement('agx-composer'))
    this.append(list, footer)
  }
}

/* ------------------------------------------------------------------ */
/* registration                                                       */
/* ------------------------------------------------------------------ */

export const AGX_ELEMENTS: Record<string, CustomElementConstructor> = {
  'agx-provider': AGXProvider,
  'agx-chat': AGXChatElement,
  'agx-message-list': AGXMessageListElement,
  'agx-message': AGXMessageElement,
  'agx-composer': AGXComposerElement,
  'agx-tool-call': AGXToolCallElement,
  'agx-interrupt': AGXInterruptElement,
  'agx-interrupts': AGXInterruptsElement,
  'agx-ui': AGXUIElement,
  'agx-form': AGXFormElement,
  'agx-activity': AGXActivityElement,
  'agx-task': AGXTaskElement,
  'agx-progress': AGXProgressElement,
  'agx-errors': AGXErrorsElement,
  'agx-status': AGXStatusElement,
  'agx-markdown': AGXMarkdownElement,
}

/**
 * Register every AGX element (idempotent). Pass a prefix to avoid clashes:
 * `defineAGXElements({ prefix: 'my' })` → <my-message-list>.
 */
export function defineAGXElements(options: { prefix?: string; registry?: CustomElementRegistry } = {}): void {
  const registry = options.registry ?? (typeof customElements !== 'undefined' ? customElements : undefined)
  if (!registry) return
  for (const [tag, ctor] of Object.entries(AGX_ELEMENTS)) {
    const name = options.prefix ? tag.replace(/^agx-/, `${options.prefix}-`) : tag
    if (!registry.get(name)) registry.define(name, options.prefix ? class extends (ctor as typeof HTMLElement) {} : ctor)
  }
}
