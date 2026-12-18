/**
 * Default React renderers. Every component is a thin view over an
 * Experience model from @agx-js/experience — no agent logic lives here.
 * Class names follow the shared `agx-*` vocabulary styled by @agx-js/theme.
 */

import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from 'react'
import { stringifyResult } from '@agx-js/core'
import {
  fileToAttachment,
  type ActivityExperience,
  type ExperienceAction,
  type FormField,
  type GenerativeUIExperience,
  type InterruptExperience,
  type MessageExperience,
  type MessagePart,
  type ToolExperience,
} from '@agx-js/experience'
import { resolveByName, useAGXComponents } from './context'
import {
  useActivityExperience,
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
  useTicker,
  useToolExperience,
} from './hooks'
import { Markdown } from './markdown'

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(' ')

/* ------------------------------------------------------------------ */
/* primitives                                                         */
/* ------------------------------------------------------------------ */

export function ActionButton({ action, size }: { action: ExperienceAction; size?: 'sm' }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className={cx('agx-button', action.intent !== 'default' && `agx-button--${action.intent}`, size === 'sm' && 'agx-button--sm')}
      data-action={action.type}
      disabled={action.disabled || busy}
      onClick={async () => {
        setBusy(true)
        try {
          await action.run()
        } finally {
          setBusy(false)
        }
      }}
    >
      {action.label}
    </button>
  )
}

export function ActionBar({ actions, className, size }: { actions: ExperienceAction[]; className: string; size?: 'sm' }) {
  if (!actions.length) return null
  return (
    <div className={className}>
      {actions.map((a) => (
        <ActionButton key={a.type} action={a} size={size} />
      ))}
    </div>
  )
}

function formatDuration(ms?: number): string | undefined {
  if (ms === undefined) return undefined
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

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

/* ------------------------------------------------------------------ */
/* status / progress / errors                                         */
/* ------------------------------------------------------------------ */

export function AgentStatus({ className }: { className?: string }) {
  const exp = useAgentExperience()
  return (
    <span className={cx('agx-status', className)} data-status={exp.status} role="status" aria-live="polite">
      <span className="agx-status__dot" />
      {exp.statusLabel}
    </span>
  )
}

export function AgentProgress({ className }: { className?: string }) {
  const p = useProgress()
  if (!p.isActive) return null
  return (
    <div
      className={cx('agx-progress', className)}
      data-indeterminate={p.isIndeterminate}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={p.value !== undefined ? Math.round(p.value * 100) : undefined}
      aria-label={p.label}
    >
      <div className="agx-progress__bar" style={{ width: `${Math.round((p.value ?? 0) * 100)}%` }} />
    </div>
  )
}

export function AgentErrors({ className }: { className?: string }) {
  const exp = useErrorExperience()
  if (!exp.hasErrors) return null
  return (
    <>
      {exp.errors.slice(-3).map((e) => (
        <div key={e.id} className={cx('agx-error', className)} role="alert" data-source={e.source}>
          <span className="agx-error__message">
            <span className="agx-error__code">{e.code}</span>
            {e.message}
          </span>
          <div className="agx-error__actions">
            {e.canRetry && (
              <button type="button" className="agx-button agx-button--sm agx-button--primary" onClick={() => e.retry()}>
                ↻
              </button>
            )}
            <button type="button" className="agx-button agx-button--sm agx-button--ghost" aria-label="dismiss" onClick={() => e.dismiss()}>
              ✕
            </button>
          </div>
        </div>
      ))}
    </>
  )
}
/** Alias matching the experience name. */
export const AgentError = AgentErrors

/* ------------------------------------------------------------------ */
/* reasoning                                                          */
/* ------------------------------------------------------------------ */

export function AgentReasoning({ part }: { part: Extract<MessagePart, { type: 'reasoning' }> }) {
  const [open, setOpen] = useState(part.isStreaming)
  useEffect(() => {
    if (!part.isStreaming) setOpen(false)
  }, [part.isStreaming])
  return (
    <details className="agx-reasoning" open={open} data-streaming={part.isStreaming} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        {part.isStreaming && <span className="agx-spinner" />}
        {part.title ? `${part.label} · ${part.title}` : part.label}
      </summary>
      <div className="agx-reasoning__text">{part.text}</div>
    </details>
  )
}

/* ------------------------------------------------------------------ */
/* tool call                                                          */
/* ------------------------------------------------------------------ */

function ToolStatusIcon({ status }: { status: ToolExperience['status'] }) {
  if (status === 'pending' || status === 'running') return <span className="agx-spinner" />
  const icon = { completed: '✓', error: '!', cancelled: '–', interrupted: '?' }[status] ?? '•'
  return <span aria-hidden>{icon}</span>
}

export interface AGXToolCallProps {
  /** Either a tool call id or a ready experience. */
  toolCallId?: string
  experience?: ToolExperience
  defaultOpen?: boolean
  className?: string
}

/** `<AGXToolCall experience={toolExperience} />` (spec §12). */
export function AGXToolCall(props: AGXToolCallProps) {
  if (props.experience) return <ToolCallView {...props} experience={props.experience} />
  return <ToolCallById {...props} toolCallId={props.toolCallId!} />
}
export const AgentToolCall = AGXToolCall

function ToolCallById(props: AGXToolCallProps & { toolCallId: string }) {
  const exp = useToolExperience(props.toolCallId)
  if (!exp) return null
  return <ToolCallView {...props} experience={exp} />
}

function ToolCallView({ experience: exp, defaultOpen, className }: AGXToolCallProps & { experience: ToolExperience }) {
  const components = useAGXComponents()
  const Custom = resolveByName(components.tools, exp.name)
  const [open, setOpen] = useState(defaultOpen ?? false)
  const now = useTicker(exp.isRunning)
  if (Custom) return <Custom experience={exp} />

  const duration = exp.duration ?? (exp.isRunning ? now - exp.toolCall.startedAt : undefined)
  const expanded = open || exp.canApprove || !!exp.ui
  return (
    <div className={cx('agx-tool-call', className)} data-status={exp.status} data-tool={exp.name}>
      <div className="agx-tool-call__header" onClick={() => setOpen((o) => !o)} role="button" aria-expanded={expanded}>
        <span className="agx-tool-call__icon">
          <ToolStatusIcon status={exp.status} />
        </span>
        <span className="agx-tool-call__title">
          {exp.title}
          <span className="agx-tool-call__name">{exp.name}</span>
        </span>
        {duration !== undefined && exp.status !== 'interrupted' && <span className="agx-tool-call__duration">{formatDuration(duration)}</span>}
        <span className="agx-badge" data-status={exp.status}>
          {exp.statusLabel}
        </span>
      </div>
      {expanded && (
        <div className="agx-tool-call__body">
          {(exp.argumentsText || exp.arguments !== undefined) && (
            <div>
              <div className="agx-tool-call__section-label">Arguments</div>
              <pre className="agx-code agx-tool-call__args">{exp.isStreamingArgs ? exp.argumentsText : prettyJson(exp.arguments ?? exp.argumentsText)}</pre>
            </div>
          )}
          {exp.hasResult && (
            <div>
              <div className="agx-tool-call__section-label">Result</div>
              <pre className="agx-code agx-tool-call__result">{prettyJson(exp.result)}</pre>
            </div>
          )}
          {exp.error && <div className="agx-tool-call__error">{exp.error.message}</div>}
          {exp.ui && <AgentGenerativeUI uiId={exp.ui.id} />}
        </div>
      )}
      {exp.interrupt?.status === 'pending' && exp.interrupt.message && (
        <div className="agx-tool-call__body">
          <div className="agx-interrupt__message">{exp.interrupt.message}</div>
        </div>
      )}
      {exp.actions.length > 0 && (
        <div className="agx-tool-call__body">
          <ActionBar actions={exp.actions} className="agx-tool-call__actions" size="sm" />
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* forms & generative UI                                              */
/* ------------------------------------------------------------------ */

function FieldInput({
  field,
  value,
  error,
  onChange,
  onBlur,
  disabled,
}: {
  field: FormField
  value: unknown
  error?: string
  onChange(v: unknown): void
  onBlur(): void
  disabled?: boolean
}) {
  const id = `agx-field-${field.name}`
  const common = {
    id,
    name: field.name,
    className: 'agx-input',
    disabled: disabled || field.readOnly,
    'aria-invalid': !!error,
    onBlur,
  }
  let input: ReactNode
  switch (field.type) {
    case 'boolean':
      input = <input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
      break
    case 'text':
    case 'json':
      input = (
        <textarea
          {...common}
          placeholder={field.placeholder}
          value={typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value, null, 2)}
          onChange={(e) => onChange(e.target.value)}
        />
      )
      break
    case 'select':
      input = (
        <select {...common} value={value === undefined ? '' : String(value)} onChange={(e) => onChange(e.target.value)}>
          <option value="" disabled>
            {field.placeholder ?? '—'}
          </option>
          {field.options?.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
      )
      break
    case 'multiselect':
      input = (
        <select
          {...common}
          multiple
          value={Array.isArray(value) ? value.map(String) : []}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(Array.from(e.target.selectedOptions).map((o) => o.value))}
        >
          {field.options?.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
      )
      break
    default: {
      const type =
        field.type === 'integer' || field.type === 'number'
          ? 'number'
          : field.type === 'datetime'
            ? 'datetime-local'
            : field.type === 'string'
              ? 'text'
              : field.type
      input = (
        <input
          {...common}
          type={type}
          placeholder={field.placeholder}
          min={field.min}
          max={field.max}
          step={field.step ?? (field.type === 'integer' ? 1 : undefined)}
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => onChange(e.target.value)}
        />
      )
    }
  }
  return (
    <div className="agx-field" data-type={field.type}>
      {field.type === 'boolean' ? (
        <>
          {input}
          <label className="agx-field__label" htmlFor={id}>
            {field.label}
          </label>
        </>
      ) : (
        <>
          <label className="agx-field__label" htmlFor={id}>
            {field.label}
            {field.required && <span className="agx-field__required">*</span>}
          </label>
          {input}
        </>
      )}
      {field.description && <span className="agx-field__description">{field.description}</span>}
      {error && <span className="agx-field__error">{error}</span>}
    </div>
  )
}

export interface AgentFormProps {
  schema: unknown
  initialValues?: unknown
  submitLabel?: string
  cancelLabel?: string
  disabled?: boolean
  onSubmit(value: Record<string, unknown>): void | Promise<void>
  onCancel?(): void
  onChange?(value: Record<string, unknown>): void
  className?: string
}

/** Schema-driven form (shorthand / JSON schema / field list). */
export function AgentForm({ schema, initialValues, submitLabel, cancelLabel, disabled, onSubmit, onCancel, onChange, className }: AgentFormProps) {
  const { fields, values, errors, form } = useForm(schema, { initialValues, onChange })
  const [busy, setBusy] = useState(false)
  const handle = async (e: FormEvent) => {
    e.preventDefault()
    const r = form.submit()
    if (!r.ok) return
    setBusy(true)
    try {
      await onSubmit(r.value)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className={cx('agx-form', className)} onSubmit={handle} noValidate>
      {fields.map((f) => (
        <FieldInput
          key={f.name}
          field={f}
          value={values[f.name]}
          error={errors[f.name]}
          disabled={disabled || busy}
          onChange={(v) => form.setValue(f.name, v)}
          onBlur={() => form.touch(f.name)}
        />
      ))}
      {!disabled && (
        <div className="agx-form__actions">
          {onCancel && (
            <button type="button" className="agx-button" onClick={onCancel} disabled={busy}>
              {cancelLabel ?? 'Cancel'}
            </button>
          )}
          <button type="submit" className="agx-button agx-button--primary" disabled={busy}>
            {submitLabel ?? 'Submit'}
          </button>
        </div>
      )}
    </form>
  )
}

export function AgentGenerativeUI({ uiId, experience }: { uiId?: string; experience?: GenerativeUIExperience }) {
  const fromStore = useGenerativeUI(uiId ?? experience?.id ?? '')
  const exp = experience ?? fromStore
  const components = useAGXComponents()
  if (!exp) return null
  const Custom = resolveByName(components.ui, exp.type)
  if (Custom) return <Custom experience={exp} />
  return (
    <div className="agx-ui" data-type={exp.type} data-status={exp.status}>
      {exp.title && <div className="agx-ui__title">{exp.title}</div>}
      {exp.description && <div className="agx-ui__description">{exp.description}</div>}
      {exp.fields ? (
        <AgentForm
          schema={exp.fields}
          initialValues={exp.value}
          submitLabel={exp.submitLabel}
          disabled={!exp.isActive}
          onSubmit={(v) => exp.submit(v)}
          onCancel={() => exp.cancel()}
        />
      ) : (
        <pre className="agx-code agx-ui__unknown">{prettyJson(exp.props)}</pre>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* interrupts                                                         */
/* ------------------------------------------------------------------ */

export function AgentInterrupt({ interruptId, experience, className }: { interruptId?: string; experience?: InterruptExperience; className?: string }) {
  const fromStore = useInterruptExperience(interruptId ?? experience?.id ?? '')
  const exp = experience ?? fromStore
  if (!exp) return null
  return (
    <div className={cx('agx-interrupt', className)} data-type={exp.type} data-status={exp.status} role="dialog" aria-label={exp.title}>
      <div className="agx-interrupt__title">{exp.title}</div>
      {exp.message && <div className="agx-interrupt__message">{exp.message}</div>}
      {exp.toolCall && (
        <pre className="agx-code">
          {exp.toolCall.name}({stringifyResult(exp.toolCall.arguments ?? exp.toolCall.argumentsText)})
        </pre>
      )}
      {exp.fields && exp.isPending && <AgentForm schema={exp.fields} onSubmit={(v) => exp.submit(v)} />}
      {exp.isPending ? (
        <ActionBar actions={exp.actions} className="agx-interrupt__actions" />
      ) : (
        <div className="agx-interrupt__result">
          {exp.status === 'resolved' ? `✓ ${typeof exp.result === 'string' ? exp.result : stringifyResult(exp.result)}` : exp.status}
        </div>
      )}
    </div>
  )
}
/** Approval card (spec §18): an interrupt rendered as allow/deny. */
export const AgentApproval = AgentInterrupt

/** Renders every pending interrupt not already shown inline with its tool call. */
export function AgentInterrupts({ className }: { className?: string }) {
  const pending = usePendingInterrupts()
  return (
    <>
      {pending
        .filter((i) => !i.toolCall)
        .map((i) => (
          <AgentInterrupt key={i.id} experience={i} className={className} />
        ))}
    </>
  )
}

/* ------------------------------------------------------------------ */
/* activity / task                                                    */
/* ------------------------------------------------------------------ */

export function AgentActivity({ activityId, experience }: { activityId?: string; experience?: ActivityExperience }) {
  const fromStore = useActivityExperience(activityId ?? experience?.id ?? '')
  const exp = experience ?? fromStore
  if (!exp) return null
  return (
    <div className="agx-activity" data-type={exp.type} data-status={exp.status}>
      <div className="agx-activity__header">
        {exp.isActive && <span className="agx-spinner" />}
        <span className="agx-activity__title">{exp.title}</span>
        {exp.progressPercent !== undefined && <span className="agx-badge">{exp.progressPercent}%</span>}
      </div>
      {exp.isActive && (
        <div className="agx-progress" data-indeterminate={exp.progress === undefined}>
          <div className="agx-progress__bar" style={{ width: `${exp.progressPercent ?? 0}%` }} />
        </div>
      )}
      {exp.message && <div className="agx-activity__message">{exp.message}</div>}
      {exp.items.length > 0 && (
        <ul className="agx-activity__items">
          {exp.items.map((it) => (
            <li key={it.id} data-status={it.status}>
              {it.title}
              {it.detail && <span className="agx-activity__item-detail">{it.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function AgentTask({ runId, className }: { runId?: string; className?: string }) {
  const exp = useTaskExperience(runId)
  if (!exp.tasks.length) return null
  return (
    <div className={cx('agx-task', className)}>
      <div className="agx-task__header">
        <span>{exp.current?.title ?? ''}</span>
        <span>
          {exp.completedCount}/{exp.totalCount}
        </span>
      </div>
      <ul className="agx-task__list">
        {exp.tasks.map((t) => (
          <li key={t.id} className="agx-task__item" data-status={t.status}>
            <span className="agx-task__check">{t.status === 'completed' ? '✓' : t.status === 'error' ? '!' : ''}</span>
            <span className="agx-task__title">{t.title}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* messages                                                           */
/* ------------------------------------------------------------------ */

function MessagePartView({ part, streaming }: { part: MessagePart; streaming: boolean }) {
  const components = useAGXComponents()
  switch (part.type) {
    case 'text': {
      const Text = components.Text
      return <div className="agx-message__text">{Text ? <Text text={part.text} streaming={streaming} /> : <Markdown text={part.text} />}</div>
    }
    case 'reasoning':
      return <AgentReasoning part={part} />
    case 'tool-call':
      return <AGXToolCall toolCallId={part.toolCallId} />
    case 'ui':
      return <AgentGenerativeUI uiId={part.uiId} />
    case 'activity':
      return <AgentActivity activityId={part.activityId} />
    case 'image':
      return <img className="agx-message__image" src={part.url} alt={part.alt ?? ''} />
    case 'file':
      return (
        <a className="agx-message__file" href={part.url} target="_blank" rel="noopener noreferrer" download={part.name}>
          📎 {part.name}
        </a>
      )
    case 'data':
      return null
  }
}

export function MessageView({ experience: m, className }: { experience: MessageExperience; className?: string }) {
  return (
    <div className={cx('agx-message', className)} data-role={m.role} data-status={m.status} data-message-id={m.id}>
      <div className="agx-message__body">
        {m.parts.map((p) => (
          <MessagePartView key={p.key} part={p} streaming={m.isStreaming} />
        ))}
        {m.isPendingContent && (
          <span className="agx-typing" aria-label="typing">
            <span />
            <span />
            <span />
          </span>
        )}
      </div>
      {m.isAssistant && <ActionBar actions={m.actions} className="agx-message__actions" size="sm" />}
    </div>
  )
}

export const AgentMessage = memo(function AgentMessage({ messageId, className }: { messageId: string; className?: string }) {
  const exp = useMessageExperience(messageId)
  const components = useAGXComponents()
  if (!exp) return null
  if (components.Message) return <components.Message experience={exp} />
  return <MessageView experience={exp} className={className} />
})

export interface AgentMessageListProps {
  className?: string
  /** Auto scroll to bottom while the user is near the bottom (default true). */
  autoScroll?: boolean
  includeSystem?: boolean
  empty?: ReactNode
  /** Render pending standalone interrupts at the end of the list (default true). */
  showInterrupts?: boolean
}

export function AgentMessageList({ className, autoScroll = true, includeSystem, empty, showInterrupts = true }: AgentMessageListProps) {
  const list = useMessageList({ includeSystem })
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const version = useMessageListVersion()

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !autoScroll || !stick.current) return
    el.scrollTop = el.scrollHeight
  })
  void version

  return (
    <div
      ref={ref}
      className={cx('agx-message-list', className)}
      role="log"
      aria-live="polite"
      aria-busy={list.isRunning}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
      }}
    >
      {list.isEmpty && !list.showTypingIndicator ? <div className="agx-message-list__empty">{empty ?? list.emptyLabel}</div> : null}
      {list.messageIds.map((id) => (
        <AgentMessage key={id} messageId={id} />
      ))}
      {list.showTypingIndicator && (
        <div className="agx-message" data-role="assistant">
          <span className="agx-typing" aria-label="typing">
            <span />
            <span />
            <span />
          </span>
        </div>
      )}
      {showInterrupts && <AgentInterrupts />}
    </div>
  )
}

/** Re-render on every state version so auto-scroll follows streaming content. */
function useMessageListVersion(): number {
  return useAgentState(selectVersion)
}
const selectVersion = (s: { version: number }) => s.version

/* ------------------------------------------------------------------ */
/* composer                                                           */
/* ------------------------------------------------------------------ */

export interface AgentComposerProps {
  className?: string
  placeholder?: string
  /** Show a file attach button (default true). */
  attachments?: boolean
  accept?: string
  autoFocus?: boolean
  allowSendWhileRunning?: boolean
}

export function AgentComposer({ className, placeholder, attachments = true, accept, autoFocus, allowSendWhileRunning }: AgentComposerProps) {
  const c = useComposer({ placeholder, allowSendWhileRunning })
  const fileRef = useRef<HTMLInputElement>(null)
  return (
    <form
      className={cx('agx-composer', className)}
      data-status={c.status}
      onSubmit={(e) => {
        e.preventDefault()
        void c.controller.submit()
      }}
    >
      {c.attachments.length > 0 && (
        <div className="agx-composer__attachments">
          {c.attachments.map((a) => (
            <span key={a.id} className="agx-chip">
              {a.name}
              <button type="button" aria-label={`remove ${a.name}`} onClick={() => c.controller.removeAttachment(a.id)}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        className="agx-composer__input"
        rows={1}
        value={c.value}
        placeholder={c.placeholder}
        autoFocus={autoFocus}
        aria-label={c.placeholder}
        onChange={(e) => c.controller.setValue(e.target.value)}
        onKeyDown={(e) => {
          if (c.controller.handleKeyDown({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
            e.preventDefault()
          }
        }}
      />
      <div className="agx-composer__footer">
        {attachments && (
          <>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={accept}
              hidden
              onChange={async (e) => {
                for (const f of Array.from(e.target.files ?? [])) c.controller.addAttachment(await fileToAttachment(f))
                e.target.value = ''
              }}
            />
            <button type="button" className="agx-button agx-button--ghost agx-button--sm" aria-label="attach" onClick={() => fileRef.current?.click()}>
              📎
            </button>
          </>
        )}
        <span className="agx-composer__spacer" />
        {c.canStop ? (
          <button type="button" className="agx-button agx-button--danger" onClick={() => c.controller.stop()}>
            {c.stopLabel}
          </button>
        ) : (
          <button type="submit" className="agx-button agx-button--primary" disabled={!c.canSubmit}>
            {c.submitLabel}
          </button>
        )}
      </div>
    </form>
  )
}

/* ------------------------------------------------------------------ */
/* full chat                                                          */
/* ------------------------------------------------------------------ */

/** Batteries-included layout: messages + progress + errors + composer. */
export function AgentChat({ className, composer, messageList }: { className?: string; composer?: AgentComposerProps; messageList?: AgentMessageListProps }) {
  return (
    <div className={cx('agx-chat agx-root', className)}>
      <AgentMessageList {...messageList} />
      <div className="agx-chat__footer">
        <AgentProgress />
        <AgentErrors />
        <AgentComposer {...composer} />
      </div>
    </div>
  )
}
