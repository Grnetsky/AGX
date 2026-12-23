# 11 · 扩展指南

本篇给出常见扩展点的完整示例。示例代码都基于库的公开 API。

## 1. 写一个协议适配器

假设你的后端用 WebSocket，消息格式是自定义的：

```jsonc
// 服务端 → 客户端
{ "kind": "token", "run": "r1", "msg": "m1", "text": "Hel" }
{ "kind": "tool",  "run": "r1", "id": "t1", "name": "search", "args": { "q": "agx" } }
{ "kind": "done",  "run": "r1" }
{ "kind": "fail",  "run": "r1", "error": "rate limited" }
```

```ts
import { BaseAdapter, createAGXError, toAGXError, type AdapterInput, type RunRequest } from '@agx-js/core'

export class MyWsAdapter extends BaseAdapter {
  readonly name = 'my-ws'
  private ws?: WebSocket
  private pending = new Map<string, { resolve(): void; reject(e: unknown): void }>()
  private openMessages = new Set<string>()

  constructor(private url: string) { super() }

  override async connect() {
    this.ws = new WebSocket(this.url)
    await new Promise<void>((ok, fail) => { this.ws!.onopen = () => ok(); this.ws!.onerror = fail })
    this.ws.onmessage = (e) => this.handle(JSON.parse(e.data))
    this.ws.onclose = () => {
      for (const p of this.pending.values()) p.reject(new Error('socket closed'))
      this.pending.clear()
    }
    this.connected = true
  }

  async send(input: AdapterInput) {
    if (input.type === 'cancel') {
      this.ws?.send(JSON.stringify({ kind: 'cancel', run: input.runId }))
      this.pending.get(input.runId!)?.resolve()        // 契约：取消后 send() 的 Promise 要结束
      return
    }
    // 契约 1：send 在该 run 的流结束时 resolve
    return new Promise<void>((resolve, reject) => {
      this.pending.set(input.runId, { resolve, reject })
      this.ws!.send(JSON.stringify({ kind: 'run', run: input.runId, history: this.toHistory(input) }))
    })
  }

  private handle(m: any) {
    // 契约 2：事件带上客户端的 runId（这里服务端原样回传 run 字段）
    const runId = m.run
    switch (m.kind) {
      case 'token':
        if (!this.openMessages.has(m.msg)) {
          this.openMessages.add(m.msg)
          this.emit({ type: 'MESSAGE_STARTED', runId, payload: { messageId: m.msg, role: 'assistant' } })
        }
        this.emit({ type: 'MESSAGE_CONTENT', runId, payload: { messageId: m.msg, delta: m.text } })
        break
      case 'tool':
        this.emit({ type: 'TOOL_CALL_STARTED', runId, payload: { toolCallId: m.id, name: m.name } })
        this.emit({ type: 'TOOL_CALL_END', runId, payload: { toolCallId: m.id, arguments: m.args } })
        break
      case 'done':
        for (const id of this.openMessages) this.emit({ type: 'MESSAGE_END', runId, payload: { messageId: id } })
        this.openMessages.clear()
        this.emit({ type: 'RUN_FINISHED', runId, payload: { runId } })
        this.pending.get(runId)?.resolve(); this.pending.delete(runId)
        break
      case 'fail':
        this.emit({ type: 'RUN_ERROR', runId, payload: { runId,
          error: createAGXError({ code: 'BACKEND', message: m.error, source: 'agent', recoverable: true }) } })
        this.pending.get(runId)?.resolve(); this.pending.delete(runId)
        break
    }
  }

  private toHistory(req: RunRequest) {
    return req.messages.map((m) => ({ role: m.role, text: m.content.map((p) => (p.type === 'text' ? p.text : '')).join('') }))
  }
}
```

要点回顾：

- 只需要把线上格式翻译成 AGX 事件，状态、UI、重试、HITL 全部自动可用；
- 不需要每个 START 都严格成对：reducer 能容忍缺失的 START（见 03 篇第 5 节），但发送完整的事件序列能让状态更精确；
- 如果后端能产生完整的 AG-UI 事件，直接用 `AGUIStreamAdapter({ run: (input, signal) => yourAsyncIterable })` 就够了，不需要自己写适配器。

**测试适配器**：用 `createAgent({ adapter })` 加一个假的 WebSocket，断言 `agent.getState()` 即可。

## 2. 写一个自定义 Experience

例如“本次会话的 token 用量统计”，数据来自 `RUN_FINISHED` 的 usage（存在 `run.metadata.usage`）：

```ts
import { selectRuns } from '@agx-js/core'
import { defineExperience, createExperience } from '@agx-js/experience'

export interface UsageExperience { totalTokens: number; runs: number; perRun: { runId: string; tokens: number }[] }

export const usageExperience = defineExperience({
  name: 'usage',
  // ① 只取依赖。selectRuns 是记忆化的：runs 没变就返回同一个数组
  inputs: (state) => [selectRuns(state)] as const,
  // ② 纯计算
  build: ([runs]): UsageExperience => {
    const perRun = runs.map((r) => {
      const u = (r.metadata?.usage as Array<{ totalTokens?: number }> | undefined) ?? []
      return { runId: r.id, tokens: u.reduce((n, x) => n + (x.totalTokens ?? 0), 0) }
    })
    return { perRun, runs: runs.length, totalTokens: perRun.reduce((n, r) => n + r.tokens, 0) }
  },
})

// 无框架使用
const usage = createExperience(agent, usageExperience, undefined)
usage.subscribe((u) => console.log(u.totalTokens))
```

然后三个渲染器都能直接用：

```tsx
// React
const usage = useExperience(usageExperience, undefined)
// Vue
const usage = useExperience(usageExperience, undefined)   // usage.value
```

```ts
// Web Components
class UsageElement extends AGXElement<UsageExperience> {
  protected createSource(agent) { return createExperience(agent, usageExperience, undefined) }
  protected view(u) { return h('div', { class: 'usage' }, `${u.totalTokens} tokens`) }
}
customElements.define('my-usage', UsageElement)
```

规则：

- `inputs` 中**不要创建新对象或数组**（例如 `state.order.runs.map(...)`），否则每次比较都认为变了，记忆化失效。需要列表时用记忆化的 selector，或者直接返回 `state.runs` 和 `state.order.runs` 这样的原始引用；
- `build` 应该是纯函数；需要动作时用参数里的 `dispatch` 构造 `ExperienceAction`。

## 3. 自定义工具渲染

```tsx
// React：按工具名替换卡片
function SearchCard({ experience: exp }: ToolRendererProps) {
  const results = (exp.result as { results?: { title: string; url: string }[] })?.results ?? []
  return (
    <div className="agx-tool-call" data-status={exp.status}>
      <b>🔎 {(exp.arguments as { query?: string })?.query}</b>
      {exp.isRunning && <span className="agx-spinner" />}
      <ul>{results.map((r) => <li key={r.url}><a href={r.url}>{r.title}</a></li>)}</ul>
      {exp.actions.map((a) => <button key={a.type} onClick={() => a.run()}>{a.label}</button>)}
    </div>
  )
}

<AgentProvider agent={agent} components={{ tools: { search_web: SearchCard } }}>
```

```ts
// Web Components
registerToolRenderer('search_web', (exp) => {
  const el = document.createElement('div')
  el.textContent = `🔎 ${exp.arguments?.query} — ${exp.statusLabel}`
  return el
})
```

自定义组件只拿到 Experience，所以状态、权限判断、按钮行为都和默认组件一致。

## 4. 生成式 UI 组件

Agent 发一个 CUSTOM 事件：

```json
{ "type": "CUSTOM", "name": "agx.ui", "value": { "type": "chart", "props": { "kind": "bar", "data": [3, 5, 2] } } }
```

前端注册 `chart` 组件：

```tsx
function Chart({ experience }: UIRendererProps) {
  const { kind, data } = experience.props as { kind: string; data: number[] }
  return <MyChartLib kind={kind} data={data} onPick={(v) => experience.submit({ picked: v })} />
}
<AgentProvider agent={agent} components={{ ui: { chart: Chart } }}>
```

`experience.submit(value)` 的去向由 UI 的绑定决定（工具结果 / 中断解决 / 新消息），见 04 篇第 7 节。

## 5. 前端工具的几种用法

```ts
// ① 直接执行
agent.registerTool({ name: 'get_selection', handler: () => window.getSelection()?.toString() ?? '' })

// ② 需要审批
agent.registerTool({
  name: 'send_email',
  parameters: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } } },
  requiresApproval: (a) => !a.to.endsWith('@mycompany.com'),     // 只有外部邮箱需要确认
  approvalMessage: (a) => `发送邮件给 ${a.to}？`,
  handler: async (a, { signal }) => fetch('/api/mail', { method: 'POST', body: JSON.stringify(a), signal }).then((r) => r.json()),
})

// ③ 问用户：用表单代替执行，提交的值就是工具结果
agent.registerTool({
  name: 'ask_user',
  render: (a) => ({ type: 'form', schema: a.schema ?? { answer: 'string' }, props: { title: a.question } }),
})

// ④ 带进度
agent.registerTool({
  name: 'index_files',
  handler: async (a, ctx) => {
    for (let i = 0; i < a.files.length; i++) {
      ctx.reportProgress((i + 1) / a.files.length, `Indexing ${a.files[i]}`)
      await index(a.files[i], ctx.signal)
    }
    return { indexed: a.files.length }
  },
})

// ⑤ 只记录，不续跑
agent.registerTool({ name: 'track', followUp: false, handler: (e) => analytics.track(e) })
```

## 6. 自定义中间件

```ts
import { defineMiddleware } from '@agx-js/core'

// 敏感信息脱敏：发出去的命令和收到的文本都处理
export const redact = defineMiddleware({
  name: 'redact',
  onCommand(cmd, next) {
    if (cmd.type === 'MESSAGE_SEND' && typeof cmd.payload.content === 'string') {
      return next({ ...cmd, payload: { ...cmd.payload, content: cmd.payload.content.replace(/\d{11}/g, '***') } })
    }
    return next(cmd)
  },
})

// 把特定 CUSTOM 事件转换成活动
export const progressBridge = defineMiddleware((api) => ({
  name: 'progress-bridge',
  onEvent(e, next) {
    if (e.type === 'CUSTOM' && e.payload.name === 'progress') {
      const v = e.payload.value as { id: string; pct: number }
      api.receive({ type: 'ACTIVITY_UPDATED', payload: { activityId: v.id, activityType: 'progress', progress: v.pct } })
      return                 // 吞掉原始事件
    }
    next(e)
  },
}))

agent.use(redact)
agent.use(progressBridge)    // 返回卸载函数
```

在 `onEvent` 中调用 `api.receive` 是安全的：新事件会进入队列，在当前事件处理完之后才处理（见 04 篇第 2 节）。

## 7. 扩展 reducer：处理自己的事件

```ts
const agent = createAgent({
  adapter,
  reducer: (base) => (state, event) => {
    if (event.type === 'CUSTOM' && event.payload.name === 'set_title') {
      return base(state, { ...event, type: 'SESSION_UPDATED', payload: { title: String(event.payload.value) } } as AGXEvent)
    }
    return base(state, event)
  },
})
```

把自定义事件转换成内置事件再交给原 reducer，可以继续享受 `finalize` 的状态推导。不要在这里做副作用，保持纯函数才能保证回放正确。

## 8. 自定义持久化存储

```ts
// React Native
import AsyncStorage from '@react-native-async-storage/async-storage'
persistenceMiddleware({ storage: AsyncStorage, key: (s) => `chat:${s.session.id}` })

// 只保存最近 50 条消息
persistenceMiddleware({
  storage: localStorage,
  serialize: (s) => {
    const keep = new Set(s.order.messages.slice(-50))
    return { ...s, order: { ...s.order, messages: [...keep] },
             messages: Object.fromEntries(Object.entries(s.messages).filter(([id]) => keep.has(id))) }
  },
})
```

## 9. 国际化

```ts
import { setExperienceLabels, zhCN } from '@agx-js/experience'
setExperienceLabels(zhCN)
setExperienceLabels({ toolStatus: { interrupted: '待审批' }, composer: { placeholder: '问点什么…' } })
```

部分覆盖会深合并到英文默认值上。要支持新语言，提供一个完整的 `ExperienceLabels` 对象即可。

下一篇：[12 · 设计取舍与已知限制](12-design-decisions.md)
