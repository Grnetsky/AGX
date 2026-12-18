import { selectActivities, type ActivityState, type MessageState } from '@agx-js/core'
import { createExperience, defineExperience, type ExperienceSource } from './base'
import { formatLabel, getExperienceLabels, humanize } from './labels'

export interface ActivityItem {
  id: string
  title: string
  status?: string
  detail?: string
}

export interface ActivityExperience {
  id: string
  type: string
  title: string
  status: ActivityState['status']
  isActive: boolean
  /** 0..1 or undefined (indeterminate) */
  progress?: number
  progressPercent?: number
  /** Free text message (content.message / content.text / content.description). */
  message?: string
  /** Common list shapes found in content (items / steps / results / sources / tasks). */
  items: ActivityItem[]
  content: Record<string, unknown>
  duration?: number
  activity: ActivityState
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined
}

export function extractItems(content: Record<string, unknown>): ActivityItem[] {
  const list = (content.items ?? content.steps ?? content.tasks ?? content.todos ?? content.results ?? content.sources) as unknown
  if (!Array.isArray(list)) return []
  return list.map((raw, i) => {
    if (typeof raw === 'string') return { id: String(i), title: raw }
    const o = (raw ?? {}) as Record<string, unknown>
    return {
      id: str(o.id) ?? String(i),
      title: str(o.title) ?? str(o.name) ?? str(o.content) ?? str(o.label) ?? str(o.url) ?? `#${i + 1}`,
      status: str(o.status) ?? (o.done === true || o.completed === true ? 'completed' : undefined),
      detail: str(o.detail) ?? str(o.description) ?? str(o.snippet) ?? str(o.url),
    }
  })
}

export function buildActivityExperience(a: ActivityState): ActivityExperience {
  const c = a.content ?? {}
  const progress = a.progress ?? (typeof c.progress === 'number' ? (c.progress as number) : undefined)
  return {
    id: a.id,
    type: a.type,
    title: a.title ?? str(c.title) ?? humanize(a.type),
    status: a.status,
    isActive: a.status === 'running',
    progress,
    progressPercent: progress !== undefined ? Math.round(Math.max(0, Math.min(1, progress)) * 100) : undefined,
    message: str(c.message) ?? str(c.text) ?? str(c.description) ?? str(c.query),
    items: extractItems(c),
    content: c,
    duration: a.finishedAt !== undefined ? a.finishedAt - a.startedAt : undefined,
    activity: a,
  }
}

export const activityExperience = defineExperience({
  name: 'activity',
  inputs: (state, p: { activityId: string }) => [state.activities[p.activityId]] as const,
  build: ([a]): ActivityExperience | undefined => (a ? buildActivityExperience(a) : undefined),
})

export function createActivityExperience(options: { agent: ExperienceSource; activityId: string }) {
  return createExperience(options.agent, activityExperience, { activityId: options.activityId })
}

export const activityListExperience = defineExperience({
  name: 'activity-list',
  inputs: (state, p: { runId?: string; activeOnly?: boolean; types?: string[] }) =>
    [selectActivities(state), p.runId ? state.runs[p.runId] : undefined] as const,
  build: ([all, run], p): ActivityExperience[] => {
    let list = all
    if (run) list = list.filter((a) => run.activityIds.includes(a.id))
    if (p.activeOnly) list = list.filter((a) => a.status === 'running')
    if (p.types) list = list.filter((a) => p.types!.includes(a.type))
    return list.map(buildActivityExperience)
  },
})

/* ------------------------------------------------------------------ */
/* Reasoning                                                          */
/* ------------------------------------------------------------------ */

export interface ReasoningExperience {
  id: string
  messageId: string
  text: string
  title?: string
  isStreaming: boolean
  durationMs?: number
  label: string
}

export const reasoningExperience = defineExperience({
  name: 'reasoning',
  inputs: (state, p: { messageId: string; reasoningId: string }) => [state.messages[p.messageId]] as const,
  build: ([m]: readonly [MessageState | undefined], p): ReasoningExperience | undefined => {
    const part = m?.content.find((c) => c.type === 'reasoning' && c.id === p.reasoningId)
    if (!m || !part || part.type !== 'reasoning') return undefined
    const L = getExperienceLabels()
    const isStreaming = part.status === 'streaming'
    const durationMs = part.startedAt !== undefined && part.finishedAt !== undefined ? part.finishedAt - part.startedAt : undefined
    return {
      id: part.id,
      messageId: m.id,
      text: part.text,
      title: part.title,
      isStreaming,
      durationMs,
      label: isStreaming ? L.reasoning.thinking : formatLabel(L.reasoning.thought, { seconds: Math.max(1, Math.round((durationMs ?? 0) / 1000)) }),
    }
  },
})
