import { selectLastRun, type ActivityState, type RunState } from '@agx-js/core'
import { createExperience, defineExperience, type ExperienceSource } from './base'
import { extractItems } from './activity'
import { humanize } from './labels'

export type TaskStatus = 'pending' | 'running' | 'completed' | 'error'

export interface TaskItem {
  id: string
  title: string
  status: TaskStatus
  durationMs?: number
  source: 'step' | 'plan'
}

export interface TaskExperience {
  runId?: string
  runStatus?: RunState['status']
  tasks: TaskItem[]
  current?: TaskItem
  completedCount: number
  totalCount: number
  /** 0..1, undefined if there is nothing to measure */
  progress?: number
  isActive: boolean
}

export interface ProgressExperience {
  isActive: boolean
  isIndeterminate: boolean
  /** 0..1 */
  value?: number
  label?: string
}

const PLAN_TYPES = new Set(['plan', 'tasks', 'todo', 'todos', 'task', 'checklist'])

function normalizeStatus(s: string | undefined): TaskStatus {
  switch ((s ?? '').toLowerCase()) {
    case 'done':
    case 'complete':
    case 'completed':
    case 'success':
    case 'finished':
      return 'completed'
    case 'running':
    case 'in_progress':
    case 'in-progress':
    case 'active':
    case 'working':
      return 'running'
    case 'error':
    case 'failed':
    case 'failure':
      return 'error'
    default:
      return 'pending'
  }
}

export function buildTasks(run: RunState | undefined, activities: ActivityState[]): TaskItem[] {
  const plans = activities.filter((a) => PLAN_TYPES.has(a.type))
  if (plans.length > 0) {
    const latest = plans[plans.length - 1]!
    return extractItems(latest.content).map((i) => ({ id: i.id, title: i.title, status: normalizeStatus(i.status), source: 'plan' as const }))
  }
  if (!run) return []
  return run.steps.map((s, i) => ({
    id: `${s.name}-${i}`,
    title: humanize(s.name),
    status: s.status === 'running' ? 'running' : s.status === 'error' ? 'error' : 'completed',
    durationMs: s.finishedAt !== undefined ? s.finishedAt - s.startedAt : undefined,
    source: 'step' as const,
  }))
}

export const taskExperience = defineExperience({
  name: 'task',
  inputs: (state, p: { runId?: string }) => {
    const run = p.runId ? state.runs[p.runId] : state.activeRunId ? state.runs[state.activeRunId] : selectLastRun(state)
    return [run, state.activities] as const
  },
  build: ([run, activitiesRecord]): TaskExperience => {
    const activities = run ? run.activityIds.map((id) => activitiesRecord[id]).filter((a): a is ActivityState => !!a) : []
    const tasks = buildTasks(run, activities)
    const completed = tasks.filter((t) => t.status === 'completed').length
    return {
      runId: run?.id,
      runStatus: run?.status,
      tasks,
      current: tasks.find((t) => t.status === 'running'),
      completedCount: completed,
      totalCount: tasks.length,
      progress: tasks.length ? completed / tasks.length : undefined,
      isActive: run?.status === 'running',
    }
  },
})

export function createTaskExperience(options: { agent: ExperienceSource; runId?: string }) {
  return createExperience(options.agent, taskExperience, { runId: options.runId })
}

export const progressExperience = defineExperience({
  name: 'progress',
  inputs: (state) => [state.activeRunId ? state.runs[state.activeRunId] : undefined, state.activities, state.status] as const,
  build: ([run, activitiesRecord, status]): ProgressExperience => {
    const isActive = status === 'running'
    if (!run || !isActive) return { isActive: false, isIndeterminate: false }
    const activities = run.activityIds.map((id) => activitiesRecord[id]).filter((a): a is ActivityState => !!a)
    const measured = [...activities].reverse().find((a) => a.status === 'running' && a.progress !== undefined)
    if (measured) {
      return { isActive, isIndeterminate: false, value: measured.progress, label: measured.title ?? humanize(measured.type) }
    }
    const tasks = buildTasks(run, activities)
    if (tasks.length) {
      const done = tasks.filter((t) => t.status === 'completed').length
      const cur = tasks.find((t) => t.status === 'running')
      return { isActive, isIndeterminate: false, value: done / tasks.length, label: cur?.title }
    }
    return { isActive, isIndeterminate: true }
  },
})

export function createProgressExperience(options: { agent: ExperienceSource }) {
  return createExperience(options.agent, progressExperience, undefined)
}
