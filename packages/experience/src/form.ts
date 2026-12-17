/**
 * Form model for Generative UI / input interrupts (spec §17).
 *
 * Accepts several schema dialects and normalises them to FormField[]:
 *   - shorthand:     { name: 'string', age: 'number', bio: 'text?', role: ['admin', 'user'] }
 *   - JSON schema:   { type: 'object', properties: {...}, required: [...] }
 *   - field list:    [{ name: 'email', type: 'email', required: true }]
 *   - wrapped:       { fields: [...] }
 */

import { Observable } from './base'
import { formatLabel, getExperienceLabels, humanize } from './labels'

export type FormFieldType =
  | 'string'
  | 'text'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'select'
  | 'multiselect'
  | 'date'
  | 'datetime'
  | 'email'
  | 'url'
  | 'password'
  | 'json'

export interface FormFieldOption {
  value: string | number | boolean
  label: string
}

export interface FormField {
  name: string
  label: string
  type: FormFieldType
  required: boolean
  description?: string
  placeholder?: string
  default?: unknown
  options?: FormFieldOption[]
  min?: number
  max?: number
  step?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  readOnly?: boolean
}

const SHORTHAND: Record<string, FormFieldType> = {
  string: 'string',
  str: 'string',
  text: 'text',
  textarea: 'text',
  number: 'number',
  float: 'number',
  int: 'integer',
  integer: 'integer',
  boolean: 'boolean',
  bool: 'boolean',
  checkbox: 'boolean',
  date: 'date',
  datetime: 'datetime',
  'date-time': 'datetime',
  email: 'email',
  url: 'url',
  uri: 'url',
  password: 'password',
  json: 'json',
  object: 'json',
  array: 'json',
  select: 'select',
  multiselect: 'multiselect',
}

function toOptions(values: unknown[], labels?: unknown[]): FormFieldOption[] {
  return values.map((v, i) => {
    if (v && typeof v === 'object' && 'value' in (v as object)) {
      const o = v as { value: string | number | boolean; label?: string }
      return { value: o.value, label: o.label ?? String(o.value) }
    }
    const label = labels && typeof labels[i] === 'string' ? (labels[i] as string) : String(v)
    return { value: v as string | number | boolean, label }
  })
}

function fromJsonSchemaProperty(name: string, prop: Record<string, unknown>, required: boolean): FormField {
  const t = prop.type
  const typeName = Array.isArray(t) ? (t.find((x) => x !== 'null') as string) : (t as string | undefined)
  let type: FormFieldType = 'string'
  let options: FormFieldOption[] | undefined
  if (Array.isArray(prop.enum)) {
    type = 'select'
    options = toOptions(prop.enum as unknown[], (prop['x-enumNames'] ?? prop.enumNames) as unknown[] | undefined)
  } else if (Array.isArray(prop.oneOf) && (prop.oneOf as Array<{ const?: unknown }>).every((o) => 'const' in o)) {
    type = 'select'
    options = (prop.oneOf as Array<{ const: string; title?: string }>).map((o) => ({ value: o.const, label: o.title ?? String(o.const) }))
  } else if (typeName === 'array' && prop.items && Array.isArray((prop.items as { enum?: unknown[] }).enum)) {
    type = 'multiselect'
    options = toOptions((prop.items as { enum: unknown[] }).enum)
  } else if (typeName === 'integer') type = 'integer'
  else if (typeName === 'number') type = 'number'
  else if (typeName === 'boolean') type = 'boolean'
  else if (typeName === 'object' || typeName === 'array') type = 'json'
  else if (typeName === 'string') {
    const fmt = prop.format as string | undefined
    if (fmt === 'date') type = 'date'
    else if (fmt === 'date-time') type = 'datetime'
    else if (fmt === 'email') type = 'email'
    else if (fmt === 'uri' || fmt === 'url') type = 'url'
    else if (fmt === 'password') type = 'password'
    else if (fmt === 'textarea' || prop['x-widget'] === 'textarea' || (typeof prop.maxLength === 'number' && prop.maxLength > 200)) type = 'text'
  }
  return {
    name,
    label: (prop.title as string) ?? humanize(name),
    type,
    required,
    description: prop.description as string | undefined,
    placeholder: (prop['x-placeholder'] ?? prop.placeholder ?? (Array.isArray(prop.examples) ? String(prop.examples[0]) : undefined)) as string | undefined,
    default: prop.default,
    options,
    min: (prop.minimum as number | undefined) ?? (prop.exclusiveMinimum as number | undefined),
    max: (prop.maximum as number | undefined) ?? (prop.exclusiveMaximum as number | undefined),
    step: prop.multipleOf as number | undefined,
    minLength: prop.minLength as number | undefined,
    maxLength: prop.maxLength as number | undefined,
    pattern: prop.pattern as string | undefined,
    readOnly: prop.readOnly as boolean | undefined,
  }
}

function fromFieldLike(name: string, spec: Record<string, unknown>): FormField {
  const rawType = String(spec.type ?? 'string').toLowerCase()
  const options = Array.isArray(spec.options) ? toOptions(spec.options as unknown[]) : Array.isArray(spec.enum) ? toOptions(spec.enum as unknown[]) : undefined
  const type: FormFieldType = options && !SHORTHAND[rawType] ? 'select' : SHORTHAND[rawType] ?? (options ? 'select' : 'string')
  return {
    name,
    label: (spec.label as string) ?? (spec.title as string) ?? humanize(name),
    type: options && (type === 'string' || type === 'number') ? 'select' : type,
    required: spec.required !== false && spec.optional !== true,
    description: spec.description as string | undefined,
    placeholder: spec.placeholder as string | undefined,
    default: spec.default,
    options,
    min: spec.min as number | undefined,
    max: spec.max as number | undefined,
    step: spec.step as number | undefined,
    minLength: spec.minLength as number | undefined,
    maxLength: spec.maxLength as number | undefined,
    pattern: spec.pattern as string | undefined,
    readOnly: spec.readOnly as boolean | undefined,
  }
}

export function normalizeFormSchema(schema: unknown): FormField[] {
  if (!schema) return []
  if (Array.isArray(schema)) {
    return schema
      .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as { name?: unknown }).name === 'string')
      .map((f) => fromFieldLike(f.name as string, f))
  }
  if (typeof schema !== 'object') return []
  const s = schema as Record<string, unknown>
  if (Array.isArray(s.fields)) return normalizeFormSchema(s.fields)
  if (s.type === 'object' && s.properties && typeof s.properties === 'object') {
    const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : [])
    return Object.entries(s.properties as Record<string, Record<string, unknown>>).map(([name, prop]) =>
      fromJsonSchemaProperty(name, prop ?? {}, required.has(name)),
    )
  }
  // shorthand map
  return Object.entries(s).map(([name, spec]) => {
    if (typeof spec === 'string') {
      const optional = spec.endsWith('?')
      const key = (optional ? spec.slice(0, -1) : spec).toLowerCase()
      return { name, label: humanize(name), type: SHORTHAND[key] ?? 'string', required: !optional }
    }
    if (Array.isArray(spec)) {
      return { name, label: humanize(name), type: 'select' as const, required: true, options: toOptions(spec) }
    }
    if (spec && typeof spec === 'object') {
      const o = spec as Record<string, unknown>
      if ('properties' in o || (typeof o.type === 'string' && ['integer', 'number', 'boolean', 'array', 'object'].includes(o.type) && !('label' in o))) {
        return fromJsonSchemaProperty(name, o, o.required === true)
      }
      return fromFieldLike(name, o)
    }
    return { name, label: humanize(name), type: 'string' as const, required: true }
  })
}

export function defaultFormValues(fields: FormField[], initial?: unknown): Record<string, unknown> {
  const init = (initial && typeof initial === 'object' ? initial : {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    if (f.name in init) out[f.name] = init[f.name]
    else if (f.default !== undefined) out[f.name] = f.default
    else if (f.type === 'boolean') out[f.name] = false
    else if (f.type === 'multiselect') out[f.name] = []
    else out[f.name] = ''
  }
  return out
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
}

/** Converts raw input values (strings from DOM inputs) into typed values. */
export function coerceFormValues(fields: FormField[], values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const v = values[f.name]
    if (isEmpty(v)) {
      if (f.type === 'boolean') out[f.name] = false
      else if (f.type === 'multiselect') out[f.name] = []
      else if (!f.required) continue
      else out[f.name] = v
      continue
    }
    switch (f.type) {
      case 'number':
      case 'integer': {
        const n = typeof v === 'number' ? v : Number(v)
        out[f.name] = Number.isNaN(n) ? v : f.type === 'integer' ? Math.trunc(n) : n
        break
      }
      case 'boolean':
        out[f.name] = v === true || v === 'true' || v === 'on' || v === 1
        break
      case 'json':
        if (typeof v === 'string') {
          try {
            out[f.name] = JSON.parse(v)
          } catch {
            out[f.name] = v
          }
        } else out[f.name] = v
        break
      case 'select': {
        const opt = f.options?.find((o) => String(o.value) === String(v))
        out[f.name] = opt ? opt.value : v
        break
      }
      default:
        out[f.name] = v
    }
  }
  return out
}

export function validateForm(fields: FormField[], values: Record<string, unknown>): Record<string, string> {
  const L = getExperienceLabels().validation
  const errors: Record<string, string> = {}
  for (const f of fields) {
    const v = values[f.name]
    if (isEmpty(v)) {
      if (f.required && f.type !== 'boolean') errors[f.name] = L.required
      continue
    }
    if (f.type === 'number' || f.type === 'integer') {
      const n = typeof v === 'number' ? v : Number(v)
      if (Number.isNaN(n)) {
        errors[f.name] = L.number
        continue
      }
      if (f.min !== undefined && n < f.min) errors[f.name] = formatLabel(L.min, { min: f.min })
      else if (f.max !== undefined && n > f.max) errors[f.name] = formatLabel(L.max, { max: f.max })
      continue
    }
    if (typeof v === 'string') {
      if (f.minLength !== undefined && v.length < f.minLength) errors[f.name] = formatLabel(L.minLength, { minLength: f.minLength })
      else if (f.maxLength !== undefined && v.length > f.maxLength) errors[f.name] = formatLabel(L.maxLength, { maxLength: f.maxLength })
      else if (f.pattern && !new RegExp(f.pattern).test(v)) errors[f.name] = L.pattern
      else if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) errors[f.name] = L.email
      else if (f.type === 'url' && !/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(v)) errors[f.name] = L.url
      else if (f.type === 'json') {
        try {
          JSON.parse(v)
        } catch {
          errors[f.name] = L.json
        }
      }
    }
  }
  return errors
}

/* ------------------------------------------------------------------ */
/* Stateful controller                                                */
/* ------------------------------------------------------------------ */

export interface FormSnapshot {
  fields: FormField[]
  values: Record<string, unknown>
  errors: Record<string, string>
  touched: Record<string, boolean>
  isValid: boolean
  isDirty: boolean
  submitted: boolean
}

export interface FormController {
  getSnapshot(): FormSnapshot
  subscribe(listener: (snapshot: FormSnapshot) => void): () => void
  setValue(name: string, value: unknown): void
  setValues(values: Record<string, unknown>): void
  touch(name: string): void
  validate(): boolean
  /** Validates; on success returns the coerced values. */
  submit(): { ok: true; value: Record<string, unknown> } | { ok: false; errors: Record<string, string> }
  reset(values?: Record<string, unknown>): void
}

export function createFormController(
  schemaOrFields: unknown,
  options: { initialValues?: unknown; onChange?: (values: Record<string, unknown>) => void } = {},
): FormController {
  const fields =
    Array.isArray(schemaOrFields) && schemaOrFields.every((f) => f && typeof f === 'object' && 'label' in f && 'required' in f)
      ? (schemaOrFields as FormField[])
      : normalizeFormSchema(schemaOrFields)
  const initial = defaultFormValues(fields, options.initialValues)
  const make = (values: Record<string, unknown>, touched: Record<string, boolean>, submitted: boolean): FormSnapshot => {
    const all = validateForm(fields, coerceFormValues(fields, values))
    const errors: Record<string, string> = {}
    for (const [k, v] of Object.entries(all)) if (submitted || touched[k]) errors[k] = v
    return {
      fields,
      values,
      errors,
      touched,
      isValid: Object.keys(all).length === 0,
      isDirty: JSON.stringify(values) !== JSON.stringify(initial),
      submitted,
    }
  }
  const state = new Observable<FormSnapshot>(make(initial, {}, false))
  const update = (values: Record<string, unknown>, touched = state.get().touched, submitted = state.get().submitted) => {
    state.set(make(values, touched, submitted))
  }
  return {
    getSnapshot: () => state.get(),
    subscribe: (l) => state.subscribe(l),
    setValue(name, value) {
      const values = { ...state.get().values, [name]: value }
      update(values, { ...state.get().touched, [name]: true })
      options.onChange?.(values)
    },
    setValues(values) {
      const next = { ...state.get().values, ...values }
      update(next)
      options.onChange?.(next)
    },
    touch(name) {
      if (state.get().touched[name]) return
      update(state.get().values, { ...state.get().touched, [name]: true })
    },
    validate() {
      update(state.get().values, state.get().touched, true)
      return state.get().isValid
    },
    submit() {
      update(state.get().values, state.get().touched, true)
      const snap = state.get()
      if (!snap.isValid) return { ok: false, errors: snap.errors }
      return { ok: true, value: coerceFormValues(fields, snap.values) }
    },
    reset(values) {
      state.set(make(values ? defaultFormValues(fields, values) : initial, {}, false))
    },
  }
}
