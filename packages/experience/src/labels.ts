/**
 * User-facing labels. Renderers display these; override per locale with
 * `setExperienceLabels(zhCN)` or a partial object.
 */

export interface ExperienceLabels {
  status: Record<string, string>
  toolStatus: Record<string, string>
  actions: {
    approve: string
    reject: string
    cancel: string
    retry: string
    send: string
    stop: string
    submit: string
    dismiss: string
    copy: string
    reset: string
  }
  composer: { placeholder: string; placeholderRunning: string; placeholderWaiting: string }
  reasoning: { thinking: string; thought: string }
  emptyList: string
  approvalTitle: string
  validation: { required: string; number: string; min: string; max: string; minLength: string; maxLength: string; pattern: string; email: string; url: string; json: string }
}

export const en: ExperienceLabels = {
  status: {
    initializing: 'Initializing',
    connecting: 'Connecting…',
    idle: 'Ready',
    running: 'Working…',
    waiting: 'Waiting for you',
    completed: 'Done',
    error: 'Something went wrong',
    disconnected: 'Disconnected',
  },
  toolStatus: {
    pending: 'Preparing',
    running: 'Running',
    completed: 'Completed',
    error: 'Failed',
    interrupted: 'Needs approval',
    cancelled: 'Cancelled',
  },
  actions: {
    approve: 'Approve',
    reject: 'Reject',
    cancel: 'Cancel',
    retry: 'Retry',
    send: 'Send',
    stop: 'Stop',
    submit: 'Submit',
    dismiss: 'Dismiss',
    copy: 'Copy',
    reset: 'New chat',
  },
  composer: {
    placeholder: 'Message the agent…',
    placeholderRunning: 'The agent is working…',
    placeholderWaiting: 'The agent is waiting for your input above',
  },
  reasoning: { thinking: 'Thinking…', thought: 'Thought for {seconds}s' },
  emptyList: 'Start a conversation',
  approvalTitle: 'The agent requests permission',
  validation: {
    required: 'This field is required',
    number: 'Must be a number',
    min: 'Must be ≥ {min}',
    max: 'Must be ≤ {max}',
    minLength: 'At least {minLength} characters',
    maxLength: 'At most {maxLength} characters',
    pattern: 'Invalid format',
    email: 'Invalid email address',
    url: 'Invalid URL',
    json: 'Invalid JSON',
  },
}

export const zhCN: ExperienceLabels = {
  status: {
    initializing: '初始化中',
    connecting: '连接中…',
    idle: '就绪',
    running: '执行中…',
    waiting: '等待你的操作',
    completed: '已完成',
    error: '出错了',
    disconnected: '已断开',
  },
  toolStatus: {
    pending: '准备中',
    running: '运行中',
    completed: '已完成',
    error: '失败',
    interrupted: '等待确认',
    cancelled: '已取消',
  },
  actions: {
    approve: '允许',
    reject: '拒绝',
    cancel: '取消',
    retry: '重试',
    send: '发送',
    stop: '停止',
    submit: '提交',
    dismiss: '关闭',
    copy: '复制',
    reset: '新对话',
  },
  composer: {
    placeholder: '给 Agent 发消息…',
    placeholderRunning: 'Agent 正在执行…',
    placeholderWaiting: 'Agent 正在等待你在上方确认',
  },
  reasoning: { thinking: '思考中…', thought: '已思考 {seconds} 秒' },
  emptyList: '开始一段对话',
  approvalTitle: 'Agent 请求执行操作',
  validation: {
    required: '必填项',
    number: '必须是数字',
    min: '不能小于 {min}',
    max: '不能大于 {max}',
    minLength: '至少 {minLength} 个字符',
    maxLength: '最多 {maxLength} 个字符',
    pattern: '格式不正确',
    email: '邮箱格式不正确',
    url: 'URL 格式不正确',
    json: 'JSON 格式不正确',
  },
}

let current: ExperienceLabels = en

export function getExperienceLabels(): ExperienceLabels {
  return current
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

export function setExperienceLabels(labels: DeepPartial<ExperienceLabels>): void {
  const merge = (base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...base }
    for (const [k, v] of Object.entries(patch)) {
      out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge((base[k] ?? {}) as Record<string, unknown>, v as Record<string, unknown>) : v
    }
    return out
  }
  current = merge(en as unknown as Record<string, unknown>, labels as Record<string, unknown>) as unknown as ExperienceLabels
}

export function formatLabel(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`))
}

/** "search_web" → "Search web", "getWeather" → "Get weather" */
export function humanize(name: string): string {
  const spaced = name
    .replace(/[_\-.]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
