# @agx-js/protocol-agui

> AG-UI 1.x 协议适配器：把任意 AG-UI 后端接入 AGX。

## 1. 概述

`@agx-js/protocol-agui` 负责 AGX 与 [AG-UI](https://docs.ag-ui.com) 协议之间的双向转换：

- **请求方向**：把 AGX 的 `RunRequest`（会话历史、工具调用、共享状态、前端工具、中断恢复）序列化成 AG-UI 的 `RunAgentInput`；
- **响应方向**：把服务端推送的 AG-UI 事件流（SSE / NDJSON / JSON / 任意异步迭代器 / Observable）翻译成 AGX 标准事件，交给 `@agx-js/core` 的 reducer。

UI 层从此不再接触 AG-UI 原始事件，换后端协议时只需换适配器。

**在架构中的位置**

```
Protocol (@agx-js/protocol-agui)  →  State (@agx-js/core)  →  Experience (@agx-js/experience)  →  Renderer (react / vue / web-components)
```

**适用场景**

| 你的后端 | 推荐用法 |
|---|---|
| 标准 AG-UI HTTP 端点（POST + SSE），如 LangGraph、CrewAI、Mastra、自建服务 | `AGUIAdapter` |
| WebSocket、Web Worker、浏览器内运行的 Agent、测试桩 | `AGUIStreamAdapter` |
| 已经在用 `@ag-ui/client` 的 `HttpAgent` 等 | `AGUIClientAdapter` |
| 特殊传输且想完全掌控（例如需要自定义 `connect()` 语义） | 继承 `AGUIBaseAdapter` |

**依赖**：唯一运行时依赖是 `@agx-js/core`。AG-UI 的线上类型在本包内本地声明（宽松、允许未知字段），**不依赖** `@ag-ui/core` / `@ag-ui/client`。HTTP 传输只需要全局 `fetch`、`ReadableStream`、`TextDecoder`（浏览器、Node 18+、Deno、Bun、边缘运行时均可）。

实现细节见 [技术文档 06 · AG-UI 协议适配](../technical/06-protocol-agui.md)。

## 2. 安装

```bash
pnpm add @agx-js/core @agx-js/protocol-agui
# 或
npm install @agx-js/core @agx-js/protocol-agui
```

包同时提供 ESM 与 CJS 构建，并带类型声明，`sideEffects: false`。

## 3. 快速开始

### 3.1 前端

```ts
import { createAgent, getMessageText, selectMessages } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

const agent = createAgent({
  adapter: new AGUIAdapter({ url: 'http://localhost:8787/api/agui' }),
})

agent.subscribe((state) => {
  for (const m of selectMessages(state)) console.log(m.role, getMessageText(m))
})

// 自动连接 → POST RunAgentInput → 消费 SSE → 更新状态；流结束时 resolve
await agent.sendMessage('你好')
console.log(agent.getState().status) // 'completed'
```

在 React / Vue / Web Components 中只需把同一个 `agent` 交给对应渲染器，见 [react.md](./react.md)、[vue.md](./vue.md)、[web-components.md](./web-components.md)。

### 3.2 最小服务端（Node，零依赖）

AG-UI HTTP 传输的服务端契约很简单：接收 `POST` 的 JSON `RunAgentInput`，返回 `text/event-stream`，每个事件一行 `data: <JSON>\n\n`。

```js
// server.mjs — node server.mjs
import { createServer } from 'node:http'

createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization')
  if (req.method === 'OPTIONS') return res.writeHead(204).end()
  if (req.method !== 'POST') return res.writeHead(404).end()

  let body = ''
  for await (const chunk of req) body += chunk
  const { threadId, runId, messages } = JSON.parse(body) // RunAgentInput

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)

  const last = messages.at(-1)
  const text = `你说的是：${typeof last?.content === 'string' ? last.content : '(非文本)'}`

  send({ type: 'RUN_STARTED', threadId, runId })
  send({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' })
  for (const ch of text) send({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ch })
  send({ type: 'TEXT_MESSAGE_END', messageId: 'm1' })
  send({ type: 'RUN_FINISHED', threadId, runId })
  res.end()
}).listen(8787)
```

> 消息 id 在整个会话中必须唯一，真实服务端请用 `crypto.randomUUID()` 之类生成，这里为简洁写死了 `m1`。

仓库里有一个更完整的演示服务端：`node examples/server/server.mjs`（`POST /api/agui`、`GET /health`），演示了推理、步骤、活动、工具调用、审批中断、生成式 UI、前端工具与错误，Agent 逻辑在 `examples/shared/demo-agent.mjs`。

## 4. 核心概念

### 4.1 一次 run 的数据流

```
agent.sendMessage()
   │  RunRequest（AGX）
   ▼
buildRunAgentInput()  ──►  transformInput?()  ──►  stream(input, signal)   // 传输：HTTP / 迭代器 / Observable
                                                       │ AG-UI 事件
                                                       ▼
                                  onRawEvent?() ──► AGUITranslator.translate() ──► AGX 事件 ──► reducer
```

- 每个 run 创建一个新的 `AGUITranslator`（翻译有状态：chunk 展开、runId 映射、未关闭的推理块）。
- 流正常结束或抛错时都会调用 `translator.finish()`，补发未关闭 chunk 的 END 事件。
- 传输抛出的异常会继续抛给 `@agx-js/core`，后者把 run 标记为 `RUN_ERROR`。
- 流结束时 run 若仍是 `running`（服务端没发 `RUN_FINISHED`），core 会自动补一个 `RUN_FINISHED`。

### 4.2 RunAgentInput：AGX 发给服务端什么

```jsonc
{
  "threadId": "…",            // 会话 threadId（createAgent({ threadId })，默认等于 sessionId）
  "runId": "run_…",           // 客户端生成的 run id
  "parentRunId": "run_…",     // 续跑（前端工具结果、中断恢复、重试）时指向上一个 run
  "protocolVersion": "1.0",
  "state": {},                // 共享状态 state.sharedState，未设置时为 {}
  "messages": [ /* AG-UI 消息，见下表 */ ],
  "tools": [ { "name": "get_weather", "description": "…", "parameters": { /* JSON Schema */ } } ],
  "context": [ { "description": "…", "value": "…" } ],
  "forwardedProps": { /* 见 4.6 */ },
  "resume": [ { "interruptId": "…", "status": "resolved", "payload": "approve" } ]
}
```

消息转换（`toAGUIMessages`）：

| AGX 消息 | AG-UI 消息 |
|---|---|
| user，仅文本 / data | `{ role: 'user', content: string }`；`data` 分片只在**没有文本分片**时以 JSON 字符串发送 |
| user，含图片 / 文件 | `content` 为分片数组：`data:` URL 图片拆成 `{ source: { type: 'data', mimeType, value } }`，其它为 `{ type: 'url' }`；文件转为 `document` 分片，`metadata: { name, size }` |
| assistant | 文本拼接为 `content`；`tool-call` 分片 → `toolCalls: [{ id, type: 'function', function: { name, arguments } }]`；既无文本也无工具调用（如只有推理）则**跳过** |
| tool | `{ role: 'tool', toolCallId, content, error? }`（对应工具调用状态为 `error` 时带 `error`） |
| system | `{ role: 'system', content }` |

**合成 tool 消息**：前端工具（`origin: 'client'`）以 `error` / `cancelled` 结束且没有 tool 消息时，会在该 assistant 消息后插入 `{ id: '<toolCallId>_synthetic', role: 'tool', content: '{"error":…,"status":…}' }`，因为大多数 LLM API 要求每个工具调用都有结果。

### 4.3 SSE 与其它响应格式

`AGUIAdapter` 按响应的 `Content-Type` 自动选择解析方式：

| Content-Type | 处理方式 |
|---|---|
| 含 `application/json`，或响应没有 body | 非流式：读取 JSON，接受事件数组或 `{ events: [...] }` |
| 含 `ndjson` 或 `jsonl` | 每行一个 JSON 事件 |
| 其它（通常是 `text/event-stream`） | SSE：跳过空 `data` 和 `[DONE]`；JSON 缺少 `type` 时用 SSE 的 `event:` 名（非 `message`）补上 |

某个事件 JSON 解析失败或缺少 `type` 时，不会中断 run，而是发出一条 `ERROR` 事件（`code: 'PARSE_ERROR'`，`source: 'protocol'`，`recoverable: false`），然后继续处理后续事件。

### 4.4 threadId 与 runId

- `threadId` 取自 `agent.getState().session.threadId`，原样发送。
- `runId` 由客户端生成。AGX 契约要求事件的 `runId` 等于客户端 run id，而 AG-UI 服务端可能返回自己的 id。翻译器规则：**看到的第一个服务端 runId 映射为客户端 runId**，之后出现的其它 runId（嵌套 run）保持原样。
- 所有翻译后的事件都带上 `runId`（客户端 id）、`source: 'agent'` 和 `timestamp`（优先使用 AG-UI 事件自带的 `timestamp`）。
- `RUN_ERROR` 总是归属于客户端 run id。

### 4.5 工具调用与结果

| 场景 | 流程 |
|---|---|
| **服务端工具** | 服务端发 `TOOL_CALL_START/ARGS/END`，执行后发 `TOOL_CALL_RESULT`（`content` 字符串或分片，翻译为文本）。 |
| **前端工具** | `createAgent({ tools })` 注册的工具定义随 `input.tools` 发送。服务端发出 `TOOL_CALL_*` 后结束本次 run；core 识别出工具名属于前端工具（`origin: 'client'`），在浏览器执行 handler，产生 tool 消息，再自动发起新 run（`parentRunId` 指向上一个 run），新 run 的 `messages` 末尾是 `role: 'tool'` 的结果消息。 |

`AGUIBaseAdapter.capabilities.toolCancel` 为 `false`：取消服务端工具调用时，core 会取消整个 run。

### 4.6 中断（Human-in-the-loop）

服务端有两种方式请求中断，都被翻译成 `INTERRUPT_REQUESTED`（`origin: 'agent'`），run 状态随之进入 `waiting`：

1. **AG-UI 1.x 标准**：`RUN_FINISHED` 带 `outcome: { type: 'interrupt', interrupts: [AGUIInterrupt, …] }`。
2. **CUSTOM 事件**：事件名在 `interruptEventNames` 中（默认 `on_interrupt`、`interrupt`、`agx.interrupt`，兼容 LangGraph）。原始 `CUSTOM` 事件同时保留。

中断类型由 `reason` 推断（`interruptTypeFromReason`）：含 `approv|confirm|permission|consent` → `approval`；`form` → `form`；`choice|select|option` → `choice`；`input|question|clarif|human` 或带 `responseSchema` → `input`；否则使用 `reason` 原值（为空时 `approval`）。

用户处理中断（`commands.resolveInterrupt(id, result)`，或对关联工具调用 `TOOL_APPROVE` / `TOOL_REJECT`）后，core 发起新 run，`RunRequest.resume` 按 `resumeStrategy` 编码：

| `resumeStrategy` | 编码 | 适用后端 |
|---|---|---|
| `'agui'` | `resume: [{ interruptId, status, payload: result }]`，`status` 默认 `'resolved'` | AG-UI 1.x 标准 |
| `'langgraph'` | `forwardedProps.command = { resume: result }` | LangGraph AG-UI 集成 |
| `'both'`（默认） | 两者都发 | 不确定时最兼容 |

> `TOOL_APPROVE` 的结果是字符串 `'approve'`；`TOOL_REJECT` 是 `'reject'`，带原因时为 `{ action: 'reject', reason }`。

### 4.7 生成式 UI

名字在 `uiEventNames` 中的 `CUSTOM` 事件（默认 `agx.ui`、`generative_ui`、`render_ui`、`ui`）额外翻译成 `UI_RENDER`。`value` 可以是对象或 JSON 字符串：`type`（或 `component` / `name`）为组件类型，`props`（或 `data`）为属性，另有 `id`、`schema`、`value`、`messageId`。无法识别类型时只保留 `CUSTOM`。

## 5. API 参考

`src/index.ts` 重新导出 `types`、`translator`、`serializer`、`sse`、`adapter` 五个模块的全部公开成员。

### 5.1 适配器一览

| 导出 | `name` | 传输 | `capabilities` |
|---|---|---|---|
| `AGUIAdapter` | `'agui-http'` | HTTP POST + SSE / NDJSON / JSON | `{ streaming: true, resume: true, toolCancel: false }` |
| `AGUIStreamAdapter` | `'agui-stream'` | 任意 `AsyncIterable` | 同上 |
| `AGUIClientAdapter` | `'agui-client'` | `@ag-ui/client` 风格的 Observable | 同上 |
| `AGUIBaseAdapter`（抽象） | 由子类定义 | 子类实现 `stream()` | 同上 |

四者都实现 `@agx-js/core` 的 `AgentProtocolAdapter`（继承 `BaseAdapter`）：`connect()`、`disconnect()`、`send(input)`、`subscribe(listener)`、只读 `isConnected`。通常你只需把实例传给 `createAgent({ adapter })`，无需直接调用这些方法。

### 5.2 `AGUIBaseAdapterOptions`（公共选项）

三个适配器都接受以下选项：

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `customEvents` | `CustomEventMapper` | — | 自定义 `CUSTOM` 事件映射，优先级最高，见 5.7 |
| `interruptEventNames` | `string[]` | `['on_interrupt', 'interrupt', 'agx.interrupt']` | 视为中断的 `CUSTOM` 事件名（**替换**默认列表） |
| `uiEventNames` | `string[]` | `['agx.ui', 'generative_ui', 'render_ui', 'ui']` | 视为生成式 UI 的 `CUSTOM` 事件名（**替换**默认列表） |
| `resumeStrategy` | `'agui' \| 'langgraph' \| 'both'` | `'both'` | 中断恢复的编码方式，见 4.6 |
| `forwardedProps` | `Record<string, unknown>` | — | 合并进每次请求的 `forwardedProps`（优先级最低，见 5.8） |
| `transformInput` | `(input: RunAgentInput, request: RunRequest) => RunAgentInput \| Promise<RunAgentInput>` | — | 发送前最后修改请求体 |
| `onRawEvent` | `(event: AGUIBaseEvent) => void` | — | 翻译前观察每个原始 AG-UI 事件（调试、埋点） |

```ts
import { AGUIAdapter } from '@agx-js/protocol-agui'

const adapter = new AGUIAdapter({
  url: '/api/agui',
  resumeStrategy: 'agui',
  forwardedProps: { model: 'gpt-4o' },
  transformInput: (input) => ({ ...input, context: [...input.context, { description: 'locale', value: 'zh-CN' }] }),
  onRawEvent: (e) => console.debug('[agui]', e.type, e),
})
```

**运行行为（所有适配器共享）**

- `send({ type: 'run', … })`：执行一个 run，流结束时 resolve；传输异常时 reject（core 会转成 `RUN_ERROR`）。
- `send({ type: 'cancel', runId })`：中止该 run 的 `AbortSignal`；不带 `runId` 时中止所有进行中的 run。`toolCallId` 被忽略（`toolCancel: false`）。
- 中止后，下一个事件到来时循环立即退出；已收到但未处理的事件被丢弃。
- `disconnect()`：中止所有进行中的 run，`isConnected` 置为 `false`。

### 5.3 `AGUIAdapter`

标准 AG-UI HTTP 传输：`POST` JSON，读取流式响应。

```ts
new AGUIAdapter(options: AGUIAdapterOptions)
```

`AGUIAdapterOptions` 继承 `AGUIBaseAdapterOptions`，另有：

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `url` | `string` | **必填** | AG-UI 端点。缺失时构造函数抛出 ``Error('AGUIAdapter: `url` is required')`` |
| `headers` | `HeadersInput` | `{}` | 额外请求头。可以是对象，或返回对象的（异步）函数——**每次请求（包括每次重试和健康检查）都重新调用**，适合会过期的 token |
| `fetch` | `typeof fetch` | `globalThis.fetch` | 自定义 fetch（SSR、测试、鉴权封装）。两者都没有时，在请求时抛出 `AGUIAdapter: no fetch implementation available` |
| `credentials` | `RequestCredentials` | `undefined` | 传给 fetch 的 `credentials`（如 `'include'` 携带 Cookie） |
| `requestInit` | `Omit<RequestInit, 'body' \| 'method' \| 'signal' \| 'headers'>` | — | 其它 fetch 选项（`mode`、`cache`、`keepalive`…）。注意：其中的 `credentials` 会被上面的 `credentials` 选项覆盖，请使用顶层选项 |
| `retry` | `{ attempts?: number; delay?: number; backoff?: number }` | `attempts: 1`、`delay: 500`、`backoff: 2` | 在**流开始之前**重试失败的请求，见下 |
| `healthCheckUrl` | `string` | — | 设置后 `connect()` 会 `GET` 该地址，非 2xx 则连接失败 |
| `timeout` | `number`（ms） | 不限 | 每次尝试等待**响应头**的最长时间；不限制流的总时长 |

`HeadersInput` 类型：

```ts
type HeadersInput = Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>)
```

**请求**

- `POST url`，请求头 `Content-Type: application/json`、`Accept: text/event-stream`，再合并 `headers`（可覆盖这两项）。
- body 为 `JSON.stringify(RunAgentInput)`。

**重试与超时**

- `attempts` 是总尝试次数（最少 1，默认 1 即不重试）。第 n 次重试前等待 `delay * backoff^(n-1)` 毫秒，等待期间可被取消。
- 可重试：网络错误（fetch 抛错）、超时、HTTP 5xx、HTTP 429。
- 不可重试：其它非 2xx（如 400/401/403/404），立即失败。
- 一旦拿到 2xx 响应就不再重试（避免重复执行 Agent）。

**错误**（以 `AGXException` 抛出，core 将其 `error` 写入 run）

| 情况 | `code` | `source` | `recoverable` |
|---|---|---|---|
| HTTP 非 2xx | `'HTTP_ERROR'`，消息形如 `HTTP 503 Service Unavailable: <body 前 300 字符>`，`cause: { status, body }` | `'network'` | 5xx / 429 为 `true`，其它为 `false` |
| 等待响应头超时 | `'TIMEOUT'`（`Request timed out`） | `'network'` | `true` |
| 网络错误 | `'NETWORK_ERROR'` | `'network'` | `true` |
| 健康检查非 2xx | `'HTTP_ERROR'`（`Health check failed: HTTP <status>`） | `'network'` | `true` |
| 某个事件无法解析 | `'PARSE_ERROR'`（作为 `ERROR` 事件，不中断 run） | `'protocol'` | `false` |

重试耗尽时抛出最后一次的错误。`recoverable` 决定 UI 是否显示“重试”按钮。

**连接**

HTTP 是无连接的：不设置 `healthCheckUrl` 时 `connect()` 立即成功。`createAgent` 默认 `autoConnect: true`，首次发送消息时自动连接。

```ts
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

const agent = createAgent({
  adapter: new AGUIAdapter({
    url: 'http://localhost:8787/api/agui',
    healthCheckUrl: 'http://localhost:8787/health',
    retry: { attempts: 3, delay: 300, backoff: 2 }, // 立即 → 300ms → 600ms
    timeout: 15_000,
  }),
})
```

### 5.4 `AGUIStreamAdapter`

把任何产出 AG-UI 事件的异步迭代器接入 AGX：WebSocket、Worker、浏览器内运行的 Agent、测试。

```ts
new AGUIStreamAdapter(options: AGUIStreamAdapterOptions)
```

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `run` | `(input: RunAgentInput, signal: AbortSignal) => AsyncIterable<AGUIBaseEvent> \| Promise<AsyncIterable<AGUIBaseEvent>>` | **必填** | 产出一次 run 的事件。迭代结束即 run 结束；抛错即 run 失败 |
| `connect` | `() => Promise<void>` | — | `adapter.connect()` 时调用，抛错则连接失败 |
| `disconnect` | `() => Promise<void>` | — | `adapter.disconnect()` 时在中止所有 run **之后**调用 |
| ……公共选项 | | | 见 5.2 |

`signal` 在取消时 abort。适配器只在两个事件之间检查 `signal`，因此 `run` 应自行响应 `signal`（停止生产、关闭底层资源），否则在下一个事件到来前不会退出。

```ts
import { createAgent } from '@agx-js/core'
import { AGUIStreamAdapter } from '@agx-js/protocol-agui'

const agent = createAgent({
  adapter: new AGUIStreamAdapter({
    async *run(input) {
      yield { type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId }
      yield { type: 'TEXT_MESSAGE_CHUNK', messageId: crypto.randomUUID(), delta: '来自本地迭代器' }
      yield { type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId }
    },
  }),
})
await agent.sendMessage('hi')
```

仓库的 playground 就用它在浏览器里直接运行与 Node 服务端相同的演示 Agent：`new AGUIStreamAdapter({ run: (input, signal) => runDemoAgent(input, signal) })`。

### 5.5 `AGUIClientAdapter`

桥接任何“`run(input)` 返回 Observable”的客户端，例如 `@ag-ui/client` 的 `HttpAgent`。

```ts
new AGUIClientAdapter(client: AGUIClientLike, options?: AGUIBaseAdapterOptions)

interface AGUIClientLike {
  run(input: RunAgentInput): ObservableLike<AGUIBaseEvent>
  abortRun?(): void
}
// ObservableLike（未导出）：subscribe({ next, error, complete }) → { unsubscribe() }
```

- AGX 构造的 `RunAgentInput` 直接传给 `client.run()`；客户端自身的消息 / 状态管理（如 `HttpAgent.runAgent()` 的记账）**不参与**，AGX 是唯一状态源。
- 取消时调用 `client.abortRun?.()` 并取消订阅。
- Observable 的 `error` 会让 run 失败；`complete` 结束 run。

### 5.6 `AGUIBaseAdapter`（抽象类）

上面三个适配器的公共基类：负责序列化、翻译、取消。自定义传输时继承它，只需实现 `name` 与 `stream()`。

```ts
abstract class AGUIBaseAdapter extends BaseAdapter {
  readonly capabilities: AdapterCapabilities // { streaming: true, resume: true, toolCancel: false }
  protected readonly controllers: Map<string, AbortController> // runId → controller
  protected readonly baseOptions: AGUIBaseAdapterOptions
  constructor(baseOptions?: AGUIBaseAdapterOptions)

  protected abstract stream(input: RunAgentInput, signal: AbortSignal): AsyncIterable<AGUIBaseEvent>
  send(input: AdapterInput): Promise<void>
  protected run(request: RunRequest): Promise<void>
  protected emitAll(events: AGXEventInit[]): void
  /** 发出非致命的 PARSE_ERROR 错误事件 */
  protected protocolError(message: string, cause?: unknown): void
  disconnect(): Promise<void>
}
```

```ts
import { AGUIBaseAdapter, type AGUIBaseEvent, type RunAgentInput } from '@agx-js/protocol-agui'

/** 示例：服务端返回一个 JSON 数组，每项是 AG-UI 事件，但要求用 PUT。 */
class PutJsonAdapter extends AGUIBaseAdapter {
  readonly name = 'agui-put-json'
  constructor(private readonly url: string) {
    super({ resumeStrategy: 'agui' })
  }
  protected async *stream(input: RunAgentInput, signal: AbortSignal): AsyncIterable<AGUIBaseEvent> {
    const res = await fetch(this.url, { method: 'PUT', body: JSON.stringify(input), signal })
    const events = (await res.json()) as unknown[]
    for (const e of events) {
      if (e && typeof e === 'object' && 'type' in e) yield e as AGUIBaseEvent
      else this.protocolError('Malformed AG-UI event', e)
    }
  }
}
```

### 5.7 翻译器 `AGUITranslator`

AG-UI 事件 → AGX 事件。**有状态，一个 run 一个实例**。适配器内部自动创建；你在测试、回放或自定义管道中可以直接使用。

```ts
new AGUITranslator(options?: TranslatorOptions)

translator.translate(event: AGUIBaseEvent): AGXEventInit[]  // 一个输入可能产生 0..n 个输出
translator.finish(): AGXEventInit[]                         // 流结束时调用，关闭未关闭的 chunk
translator.runId: string | undefined                        // getter
```

| `TranslatorOptions` | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `runId` | `string` | — | 客户端 run id，输出事件归属于它（见 4.4）。不设置时使用服务端 runId |
| `customEvents` | `CustomEventMapper` | — | 自定义 `CUSTOM` 映射 |
| `interruptEventNames` | `string[]` | `['on_interrupt', 'interrupt', 'agx.interrupt']` | 中断事件名 |
| `uiEventNames` | `string[]` | `['agx.ui', 'generative_ui', 'render_ui', 'ui']` | 生成式 UI 事件名 |
| `now` | `() => number` | `Date.now` | 时钟（事件无 `timestamp` 时使用，便于测试） |

```ts
type CustomEventMapper = (name: string, value: unknown, event: AGUIBaseEvent) => AGXEventInit[] | null | undefined
```

`customEvents` 返回数组时**直接使用该数组**（返回 `[]` 可丢弃事件）；返回 `null` / `undefined` 时回落到内置映射。

**完整映射表**（与 `translator.ts` 一致）

| AG-UI 事件 | AGX 事件 | 说明 |
|---|---|---|
| `RUN_STARTED` | `RUN_STARTED` | `payload: { runId, threadId, parentRunId, input }`，runId 经映射 |
| `RUN_FINISHED` | [`REASONING_END`…] + [`INTERRUPT_REQUESTED`…] + `RUN_FINISHED` | 先关闭所有未关闭的推理块；`outcome.type === 'interrupt'` 时每个中断一个 `INTERRUPT_REQUESTED`（`interruptFromAGUI`）；`payload: { runId, result, usage }` |
| `RUN_FINISHED`（`outcome.type === 'cancelled'`） | [`REASONING_END`…] + `RUN_CANCELLED` | 不再发 `RUN_FINISHED` |
| `RUN_ERROR` | [`REASONING_END`…] + `RUN_ERROR` | `error`: `code` 取事件的 `code`（默认 `'AGENT_ERROR'`），`message`（默认 `'Agent run failed'`），`source: 'agent'`，`recoverable: true`，`cause` 为原事件 |
| `STEP_STARTED` / `STEP_FINISHED` | `STEP_STARTED` / `STEP_FINISHED` | `stepName` → `name`（默认 `'step'`） |
| `TEXT_MESSAGE_START` | `MESSAGE_STARTED` | `role` 默认 `assistant`，`developer` → `system` |
| `TEXT_MESSAGE_CONTENT` | `MESSAGE_CONTENT` | `delta` |
| `TEXT_MESSAGE_END` | `MESSAGE_END` | |
| `TEXT_MESSAGE_CHUNK` | 展开为 `MESSAGE_STARTED` / `MESSAGE_CONTENT` / `MESSAGE_END` | 见下方“chunk 展开” |
| `REASONING_START` | — | 忽略 |
| `REASONING_MESSAGE_START` | `REASONING_STARTED` | `messageId` → `reasoningId` |
| `REASONING_MESSAGE_CONTENT` | `REASONING_CONTENT` | |
| `REASONING_MESSAGE_END` | `REASONING_END` | |
| `REASONING_MESSAGE_CHUNK` | 展开为 `REASONING_STARTED` / `REASONING_CONTENT` / `REASONING_END` | |
| `REASONING_END` | 每个未关闭推理块一个 `REASONING_END` | |
| `REASONING_ENCRYPTED_VALUE` | `RAW` | `payload: { event, source: 'agui' }` |
| `THINKING_START`（旧版） | `REASONING_STARTED` | 生成 `thinking_…` id，`title` 透传 |
| `THINKING_TEXT_MESSAGE_START` | `REASONING_STARTED` 或 — | 仅在没有打开的 thinking 块时开启一个 |
| `THINKING_TEXT_MESSAGE_CONTENT` | `REASONING_CONTENT` | 没有打开的 thinking 块时忽略 |
| `THINKING_TEXT_MESSAGE_END` | — | 忽略 |
| `THINKING_END` | `REASONING_END` | |
| `TOOL_CALL_START` | `TOOL_CALL_STARTED` | `toolCallName` → `name`，`parentMessageId` → `messageId` |
| `TOOL_CALL_ARGS` | `TOOL_CALL_ARGS` | `delta`（JSON 片段，core 增量解析） |
| `TOOL_CALL_END` | `TOOL_CALL_END` | |
| `TOOL_CALL_CHUNK` | 展开为 `TOOL_CALL_STARTED` / `TOOL_CALL_ARGS` / `TOOL_CALL_END` | `name` 默认 `'tool'`；既无 `toolCallId` 又无打开的 chunk 时丢弃 |
| `TOOL_CALL_RESULT` | `TOOL_CALL_RESULT` | `content`（字符串或分片）用 `partsToText` 转成文本 `result`；`messageId` 透传 |
| `STATE_SNAPSHOT` | `STATE_SNAPSHOT` | `snapshot` → `state` |
| `STATE_DELTA` | `STATE_DELTA` | `delta`（JSON Patch）→ `patch` |
| `MESSAGES_SNAPSHOT` | `MESSAGES_SNAPSHOT` + [`ACTIVITY_STARTED`…] | 见 `messagesFromAGUI`：`activity` 消息变成活动，`reasoning` 消息变成推理分片 |
| `ACTIVITY_SNAPSHOT` | 首次 `ACTIVITY_STARTED`，之后 `ACTIVITY_UPDATED`（`replace: true`） | `messageId` → `activityId`；`content.title` / `content.progress` 提取为 `title` / `progress`；已知活动且 `replace === false` 时忽略；`content.status` 为 `completed`/`done` 追加 `ACTIVITY_END(completed)`，`error`/`failed` 追加 `ACTIVITY_END(error)` |
| `ACTIVITY_DELTA` | [`ACTIVITY_STARTED`] + `ACTIVITY_UPDATED`（`patch`） | 未知活动先补 `ACTIVITY_STARTED`（空 content） |
| `SUBAGENT_STARTED` | `ACTIVITY_STARTED` | `activityId: 'subagent_<subagentRunId>'`，`activityType: 'subagent'`，`title: name`，`content: { description, parentToolCallId, subagentRunId }` |
| `SUBAGENT_FINISHED` | `ACTIVITY_UPDATED` + `ACTIVITY_END(completed)` | `content: { result, outcome }`（`outcome` 默认 `'success'`） |
| `SUBAGENT_ERROR` | `ACTIVITY_UPDATED` + `ACTIVITY_END(error)` | `content: { error: message, code }` |
| `CUSTOM` | `customEvents` 结果；否则 `CUSTOM`，名字命中时再追加 `INTERRUPT_REQUESTED` 或 `UI_RENDER` | 见 4.6、4.7 |
| `RAW` | `RAW` | `payload: { event: e.event, source: e.source }` |
| 其它未知类型 | `RAW` | `payload: { event, source: 'agui:unknown' }` |

**chunk 展开**：收到 `*_CHUNK` 时，若 id 与当前打开的不同则先关闭旧的；没有打开的则补发 START；`delta` 非空时发 CONTENT/ARGS。收到**任何其它类型**的事件前，先关闭所有打开的 chunk（同类 chunk 除外）；`finish()` 关闭剩余的。

```ts
import { AGUITranslator, type AGUIBaseEvent } from '@agx-js/protocol-agui'

const t = new AGUITranslator({ runId: 'local-run', now: () => 0 })
const input: AGUIBaseEvent[] = [
  { type: 'TEXT_MESSAGE_CHUNK', messageId: 'm1', delta: 'Hel' },
  { type: 'TEXT_MESSAGE_CHUNK', delta: 'lo' },
  { type: 'TOOL_CALL_CHUNK', toolCallId: 't1', toolCallName: 'search', delta: '{"q":"agx"}' },
]
const out = [...input.flatMap((e) => t.translate(e)), ...t.finish()]
console.log(out.map((e) => e.type))
// MESSAGE_STARTED, MESSAGE_CONTENT, MESSAGE_CONTENT, MESSAGE_END,
// TOOL_CALL_STARTED, TOOL_CALL_ARGS, TOOL_CALL_END
```

#### 翻译辅助函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `partsToText` | `(content: string \| AGUIContentPart[] \| undefined) => string` | 只拼接 text 分片 |
| `aguiPartsToContent` | `(content: string \| AGUIContentPart[] \| undefined) => MessageContent[]` | AG-UI 分片 → AGX 内容：`text` → text；`image` → `{ type: 'image', url }`（`data` 源转为 `data:` URL）；`audio`/`video`/`document` → `{ type: 'file', name, url \| data, mimeType }`（`name` 取 `metadata.name`，否则为分片类型） |
| `interruptTypeFromReason` | `(reason: string \| undefined, hasSchema: boolean) => string` | 由 reason 推断中断类型，规则见 4.6 |
| `interruptFromAGUI` | `(i: AGUIInterrupt) => InterruptInit` | `message` 默认用 `reason`；`metadata.title` / `metadata.actions` → `title` / `actions`；`responseSchema` → `schema`；`payload` 为原中断对象；`origin: 'agent'` |
| `interruptFromCustomValue` | `(value: unknown) => InterruptInit` | 宽松解析 CUSTOM 中断，见下 |
| `uiFromCustomValue` | `(value: unknown) => UIInit \| undefined` | 解析生成式 UI 负载，见 4.7 |
| `messagesFromAGUI` | `(messages: AGUIMessage[]) => { messages: MessageInit[]; activities: AGXEventInit[] }` | AG-UI 消息快照 → AGX 消息 + 活动事件 |

`interruptFromCustomValue` 的解析规则：

- 字符串值先尝试按 JSON 解析；解析后仍是字符串 → `{ type: 'input', message: 该字符串 }`；
- LangGraph 的 `{ value: … }` / `{ value: [ … ] }` 包装：取（第一项）`value` 与外层合并；
- `message` 依次取 `message` / `question` / `prompt` / `description`；
- `type`：有 `type` 用 `type`；有 `reason` 用 `interruptTypeFromReason`；否则有 `question` / `prompt` / `schema` → `input`，都没有 → `approval`；
- `id` 缺省时自动生成；`schema` 取 `schema` 或 `responseSchema`；`toolCallId` 取 `toolCallId` 或 `tool_call_id`；`payload` 为原始 `value`。

### 5.8 序列化器

```ts
buildRunAgentInput(request: RunRequest, options?: SerializeOptions): RunAgentInput
toAGUIMessages(messages: MessageState[], toolCalls: Record<string, ToolCallState>): AGUIMessage[]
```

| `SerializeOptions` | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `resumeStrategy` | `ResumeStrategy` | `'both'` | 见 4.6 |
| `forwardedProps` | `Record<string, unknown>` | — | 合并进 `forwardedProps` |
| `includeProtocolVersion` | `boolean` | `true` | 是否附带 `protocolVersion: '1.0'` |

`forwardedProps` 的合并顺序（后者覆盖前者）：`options.forwardedProps` → `request.forwardedProps`（`createAgent({ forwardedProps })` / `agent.setForwardedProps()`）→ `{ input: request.input }`（`RUN_START` 命令的 `input`）→ `command: { resume }`（`resumeStrategy` 为 `langgraph` / `both` 且在恢复中断时）。全部为空时不包含该字段。

其它字段：`state` 缺省为 `{}`；`tools[].description` 缺省为 `''`，`parameters` 有值才发送；`parentRunId` 有值才发送；`resume[].payload` 是用户给出的 `result`（中断自带的 `ResumeRequest.payload` 不发送）。

```ts
import { createInitialState, type RunRequest } from '@agx-js/core'
import { buildRunAgentInput } from '@agx-js/protocol-agui'

const request: RunRequest = {
  type: 'run',
  runId: 'r1',
  threadId: 't1',
  messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }], status: 'completed', createdAt: 0, updatedAt: 0 }],
  toolCalls: {},
  state: { count: 1 },
  tools: [{ name: 'get_weather', description: '查询天气', parameters: { type: 'object' } }],
  context: [],
  resume: { interruptId: 'i1', result: 'approve' },
  snapshot: createInitialState({ sessionId: 's1' }),
}

const input = buildRunAgentInput(request, { resumeStrategy: 'agui', includeProtocolVersion: false })
// input.messages → [{ id: 'u1', role: 'user', content: 'hi' }]
// input.resume   → [{ interruptId: 'i1', status: 'resolved', payload: 'approve' }]
// input.forwardedProps → undefined（'agui' 策略不写 command）
```

### 5.9 SSE / NDJSON 工具

```ts
interface SSEMessage { event: string; data: string; id?: string; retry?: number }

class SSEParser {
  push(chunk: string): SSEMessage[]  // 喂入已解码文本，返回已完成的消息
  end(): SSEMessage[]                 // 流结束时冲刷（派发末尾没有空行的消息）
}

readSSE(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<SSEMessage>
readNDJSON(stream: ReadableStream<Uint8Array>): AsyncGenerator<string>
```

- `SSEParser` 按 WHATWG 规范实现：支持 `\n` / `\r` / `\r\n`（含跨 chunk 的 CRLF）、注释行（`:` 开头）、多行 `data` 用 `\n` 拼接、`event` 缺省为 `'message'`、没有 `data` 的块不派发。`id` 在后续消息中保持，`retry` 只附在当前消息上。
- `readSSE` 用 `TextDecoder` 流式解码；`signal` abort 时取消 reader。
- `readNDJSON` 逐行产出**非空字符串**（不做 JSON 解析）；不支持 `signal`。

```ts
import { readSSE } from '@agx-js/protocol-agui'

const res = await fetch('/api/agui', { method: 'POST', body: '{}' })
for await (const msg of readSSE(res.body!)) {
  if (msg.data && msg.data !== '[DONE]') console.log(msg.event, JSON.parse(msg.data))
}
```

算法细节见 [技术文档 10 · 算法 §3 SSE 解析器](../technical/10-algorithms.md#3-sse-解析器)。

### 5.10 `observableToAsyncIterable`

```ts
observableToAsyncIterable<T>(obs: ObservableLike<T>, signal?: AbortSignal, onAbort?: () => void): AsyncIterable<T>
```

把 Observable 转成异步迭代器（`AGUIClientAdapter` 内部使用）。`next` 的值进入队列缓冲；`error` 在队列取空后抛出；`complete` 结束迭代；`signal` abort 时先调用 `onAbort`，再取消订阅并结束；提前 `break` 会取消订阅。

### 5.11 类型与常量

| 导出 | 说明 |
|---|---|
| `AGUIBaseEvent` | `{ type: string; timestamp?: number; rawEvent?: unknown; metadata?: Record<string, unknown>; subagentRunId?: string; [key: string]: unknown }` —— 宽松事件类型 |
| `AGUIEventType` | 所有已知事件名的常量对象（含 1.x 事件与旧版 `THINKING_*`） |
| `AGUIEventTypeName` | `AGUIEventType` 值的联合类型 |
| `AGUI_PROTOCOL_VERSION` | `'1.0'` |
| `RunAgentInput` | 请求体，字段见 4.2 |
| `AGUIMessage` | `developer`/`system`、`assistant`（`toolCalls?`）、`user`（`content: string \| AGUIContentPart[]`）、`tool`（`toolCallId`, `error?`）、`activity`（`activityType`, `content`）、`reasoning` |
| `AGUIRole` | `'developer' \| 'system' \| 'assistant' \| 'user' \| 'tool' \| 'activity' \| 'reasoning'` |
| `AGUIContentPart` | `{ type: 'text'; text }` 或 `{ type: 'image' \| 'audio' \| 'video' \| 'document'; source: AGUIPartSource; metadata? }` |
| `AGUIPartSource` | `{ type: 'data'; value; mimeType }` / `{ type: 'url'; value; mimeType? }` / `{ type: 'file'; value; provider?; mimeType? }` |
| `AGUIToolCall` | `{ id; type: 'function'; function: { name; arguments: string } }` |
| `AGUITool` | `{ name; description; parameters? }` |
| `AGUIContext` | `{ description; value }` |
| `AGUIResumeEntry` | `{ interruptId; status: 'resolved' \| 'cancelled'; payload? }` |
| `AGUIInterrupt` | `{ id; reason; message?; toolCallId?; responseSchema?; expiresAt?; metadata? }` |
| `ResumeStrategy` | `'agui' \| 'langgraph' \| 'both'` |
| `SerializeOptions`、`TranslatorOptions`、`CustomEventMapper`、`HeadersInput`、`AGUIBaseAdapterOptions`、`AGUIAdapterOptions`、`AGUIStreamAdapterOptions`、`AGUIClientLike`、`SSEMessage` | 见上文对应小节 |

## 6. 场景示例

### 6.1 鉴权：动态 token、Cookie 与附加字段

```ts
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

async function getAccessToken(): Promise<string> {
  // 例如从 OAuth SDK 获取，过期时自动刷新
  return localStorage.getItem('token') ?? ''
}

const agent = createAgent({
  threadId: 'thread-42', // 让服务端把多次对话归到同一个线程
  adapter: new AGUIAdapter({
    url: '/api/agui',
    // 函数形式：每次请求 / 每次重试都会重新取 token
    headers: async () => ({ Authorization: `Bearer ${await getAccessToken()}` }),
    credentials: 'include', // 同时携带 Cookie
    transformInput: (input, request) => ({
      ...input,
      forwardedProps: { ...input.forwardedProps, tenantId: 'acme', sessionId: request.snapshot.session.id },
    }),
  }),
})
```

401/403 不会重试，错误 `recoverable: false`；可以监听后跳转登录：

```ts
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

const agent = createAgent({ adapter: new AGUIAdapter({ url: '/api/agui' }) })
agent.onError((error) => {
  const status = (error.cause as { status?: number } | undefined)?.status
  if (error.code === 'HTTP_ERROR' && status === 401) location.assign('/login')
})
```

### 6.2 自定义传输：WebSocket

用 `AGUIStreamAdapter` 把 WebSocket 消息转成异步迭代器。约定：客户端发送 `{ type: 'run', input }` / `{ type: 'cancel', runId }`，服务端为每个事件发送 `{ runId, event }`，run 以 `RUN_FINISHED` 或 `RUN_ERROR` 结束。

```ts
import { createAgent } from '@agx-js/core'
import { AGUIStreamAdapter, type AGUIBaseEvent, type RunAgentInput } from '@agx-js/protocol-agui'

let ws: WebSocket | undefined
const listeners = new Map<string, (event: AGUIBaseEvent) => void>()

function open(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(url)
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('WebSocket connection failed'))
    ws.onmessage = (msg) => {
      const { runId, event } = JSON.parse(String(msg.data)) as { runId: string; event: AGUIBaseEvent }
      listeners.get(runId)?.(event)
    }
  })
}

async function* runOverWebSocket(input: RunAgentInput, signal: AbortSignal): AsyncGenerator<AGUIBaseEvent> {
  const queue: AGUIBaseEvent[] = []
  let wake: (() => void) | undefined
  let done = false
  listeners.set(input.runId, (event) => {
    queue.push(event)
    if (event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR') done = true
    wake?.()
  })
  const onAbort = () => {
    ws?.send(JSON.stringify({ type: 'cancel', runId: input.runId }))
    done = true
    wake?.()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  ws!.send(JSON.stringify({ type: 'run', input }))
  try {
    for (;;) {
      while (queue.length) yield queue.shift()!
      if (done) return
      await new Promise<void>((r) => (wake = r))
      wake = undefined
    }
  } finally {
    listeners.delete(input.runId)
    signal.removeEventListener('abort', onAbort)
  }
}

export const agent = createAgent({
  adapter: new AGUIStreamAdapter({
    connect: () => open('wss://example.com/agui'),
    disconnect: async () => ws?.close(),
    run: runOverWebSocket,
  }),
})
```

### 6.3 复用 `@ag-ui/client`

```ts
import { HttpAgent } from '@ag-ui/client'
import { createAgent } from '@agx-js/core'
import { AGUIClientAdapter, type AGUIClientLike } from '@agx-js/protocol-agui'

const httpAgent = new HttpAgent({ url: '/api/agui', headers: { Authorization: 'Bearer …' } })

const agent = createAgent({
  // HttpAgent 的 run(input) 返回 Observable<BaseEvent>，结构上满足 AGUIClientLike。
  // 若你使用的 @ag-ui/client 版本类型不完全兼容，可显式断言：
  adapter: new AGUIClientAdapter(httpAgent as unknown as AGUIClientLike, { resumeStrategy: 'agui' }),
})
```

本包不依赖 `@ag-ui/client`，需要自行安装。

### 6.4 编写 Node 服务端：服务端必须发出哪些事件

一个覆盖常见能力的零依赖服务端。`runAgent` 是一个异步生成器，按 AG-UI 1.x 产出事件；HTTP 层只负责写 SSE 和处理断开。

```js
// agui-server.mjs
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((p) => p.text ?? '').join(''))

async function* streamText(text) {
  const messageId = randomUUID()
  yield { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' }
  for (const ch of text) {
    yield { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: ch }
    await sleep(15)
  }
  yield { type: 'TEXT_MESSAGE_END', messageId }
  return messageId
}

/** @param {import('@agx-js/protocol-agui').RunAgentInput} input */
async function* runAgent(input) {
  const { threadId, runId } = input
  const last = input.messages.at(-1)

  yield { type: 'RUN_STARTED', threadId, runId } // 必须：第一个事件
  yield { type: 'STATE_SNAPSHOT', snapshot: { turns: input.messages.filter((m) => m.role === 'user').length } }

  // ① 中断恢复：AG-UI 标准 resume，或 LangGraph 风格 forwardedProps.command.resume
  const resume = input.resume?.[0]?.payload ?? input.forwardedProps?.command?.resume
  if (resume !== undefined) {
    // 给被中断的工具调用补上结果，前端工具卡片随之变为完成
    const call = [...input.messages].reverse().find((m) => m.role === 'assistant' && m.toolCalls?.length)?.toolCalls?.[0]
    if (call) {
      yield { type: 'TOOL_CALL_RESULT', toolCallId: call.id, messageId: randomUUID(), content: JSON.stringify({ ok: resume === 'approve' }) }
    }
    yield* streamText(resume === 'approve' ? '已执行删除。' : '已取消。')
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  // ② 前端工具执行完毕后的续跑：最后一条是 tool 消息
  if (last?.role === 'tool') {
    yield* streamText(`工具返回：${textOf(last)}`)
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  const prompt = textOf(last)

  // ③ 调用前端工具：只发出调用，不发结果；AGX 在浏览器执行后自动续跑
  if (/天气/.test(prompt) && input.tools.some((t) => t.name === 'get_weather')) {
    const toolCallId = randomUUID()
    yield { type: 'TOOL_CALL_START', toolCallId, toolCallName: 'get_weather' }
    yield { type: 'TOOL_CALL_ARGS', toolCallId, delta: JSON.stringify({ city: '上海' }) }
    yield { type: 'TOOL_CALL_END', toolCallId }
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  // ④ 需要人工审批：工具调用 + RUN_FINISHED(outcome: interrupt)
  if (/删除/.test(prompt)) {
    const messageId = yield* streamText('这是危险操作，需要你确认。')
    const toolCallId = randomUUID()
    yield { type: 'TOOL_CALL_START', toolCallId, toolCallName: 'delete_file', parentMessageId: messageId }
    yield { type: 'TOOL_CALL_ARGS', toolCallId, delta: '{"path":"/a.txt"}' }
    yield { type: 'TOOL_CALL_END', toolCallId }
    yield {
      type: 'RUN_FINISHED',
      threadId,
      runId,
      outcome: {
        type: 'interrupt',
        interrupts: [{ id: randomUUID(), reason: 'tool_approval', message: '确定删除 /a.txt？', toolCallId, metadata: { actions: ['reject', 'approve'] } }],
      },
    }
    return
  }

  // ⑤ 默认：步骤 + 推理 + 服务端工具 + 文本
  yield { type: 'STEP_STARTED', stepName: 'search' }
  const toolCallId = randomUUID()
  yield { type: 'TOOL_CALL_START', toolCallId, toolCallName: 'search' }
  yield { type: 'TOOL_CALL_ARGS', toolCallId, delta: JSON.stringify({ q: prompt }) }
  yield { type: 'TOOL_CALL_END', toolCallId }
  yield { type: 'TOOL_CALL_RESULT', toolCallId, messageId: randomUUID(), content: JSON.stringify({ hits: 3 }) }
  yield { type: 'STEP_FINISHED', stepName: 'search' }
  const reasoningId = randomUUID()
  yield { type: 'REASONING_MESSAGE_START', messageId: reasoningId, role: 'reasoning' }
  yield { type: 'REASONING_MESSAGE_CONTENT', messageId: reasoningId, delta: '整理搜索结果…' }
  yield { type: 'REASONING_MESSAGE_END', messageId: reasoningId }
  yield* streamText('找到 3 条结果。')
  yield { type: 'RUN_FINISHED', threadId, runId, result: { hits: 3 } } // 必须：最后一个事件
}

createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization')
  if (req.method === 'OPTIONS') return res.writeHead(204).end()
  if (req.method === 'GET' && req.url === '/health') return res.writeHead(200).end('ok')
  if (req.method !== 'POST' || req.url !== '/api/agui') return res.writeHead(404).end()

  let input
  try {
    let body = ''
    for await (const chunk of req) body += chunk
    input = JSON.parse(body)
  } catch {
    return res.writeHead(400).end('invalid RunAgentInput') // 4xx：客户端不会重试
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // 关闭 Nginx 缓冲
  })
  let closed = false
  res.on('close', () => (closed = true)) // 客户端取消 run 时连接关闭
  try {
    for await (const event of runAgent(input)) {
      if (closed) break
      res.write(`data: ${JSON.stringify({ ...event, timestamp: Date.now() })}\n\n`)
    }
  } catch (e) {
    // 流已开始，不能再改 HTTP 状态码：用 RUN_ERROR 报告
    res.write(`data: ${JSON.stringify({ type: 'RUN_ERROR', message: String(e?.message ?? e), code: 'MODEL_UNAVAILABLE' })}\n\n`)
  }
  res.end()
}).listen(8787)
```

服务端事件清单：

| 必需 / 可选 | 事件 |
|---|---|
| 必需 | `RUN_STARTED`（首个）、`RUN_FINISHED` 或 `RUN_ERROR`（末个）。缺少 `RUN_FINISHED` 时客户端会在流结束时自动完成 run，但不推荐 |
| 文本 | `TEXT_MESSAGE_START/CONTENT/END`，或简写 `TEXT_MESSAGE_CHUNK` |
| 工具 | `TOOL_CALL_START/ARGS/END`（或 `TOOL_CALL_CHUNK`）；服务端工具再发 `TOOL_CALL_RESULT` |
| 推理 | `REASONING_MESSAGE_START/CONTENT/END`（或 `REASONING_MESSAGE_CHUNK`），可用 `REASONING_START/END` 包裹 |
| 状态 | `STATE_SNAPSHOT`、`STATE_DELTA`（JSON Patch） |
| 进度 | `STEP_STARTED/FINISHED`、`ACTIVITY_SNAPSHOT/DELTA`、`SUBAGENT_*` |
| 交互 | `RUN_FINISHED.outcome.interrupt`、`CUSTOM`（中断 / 生成式 UI / 自定义） |

### 6.5 前端工具

```ts
import { createAgent, defineTool } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

const getWeather = defineTool<{ city: string }, { city: string; temperature: number }>({
  name: 'get_weather',
  description: '查询城市当前气温',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
  },
  handler: async ({ city }, { signal }) => {
    const res = await fetch(`/weather?city=${encodeURIComponent(city)}`, { signal })
    return { city, temperature: ((await res.json()) as { temperature: number }).temperature }
  },
})

const agent = createAgent({
  adapter: new AGUIAdapter({ url: '/api/agui' }),
  tools: [getWeather],
})

await agent.sendMessage('上海天气怎么样？')
// 1. RunAgentInput.tools 包含 get_weather 的定义
// 2. 服务端发出 TOOL_CALL_START(get_weather) / ARGS / END，然后 RUN_FINISHED
// 3. AGX 在浏览器执行 handler，生成 tool 消息
// 4. AGX 自动发起新 run（parentRunId = 上一个 run），messages 末尾是 { role: 'tool', toolCallId, content: '{"city":"上海",…}' }
await agent.waitForIdle()
```

工具出错或被取消时，下一次请求会带上合成 tool 消息（见 4.2）。关闭自动续跑：`createAgent({ autoContinue: false })` 或在工具上设 `followUp: false`。前端工具的审批、渲染等用法见 [core.md](./core.md)。

### 6.6 中断与审批

服务端发出中断（见 6.4 ④），前端处理：

```ts
import { commands, createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

const agent = createAgent({ adapter: new AGUIAdapter({ url: '/api/agui', resumeStrategy: 'both' }) })

agent.on('INTERRUPT_REQUESTED', (event) => {
  const { interrupt } = event.payload
  console.log(interrupt.type, interrupt.message, interrupt.actions) // 'approval', '确定删除 /a.txt？', ['reject', 'approve']
})

await agent.sendMessage('删除 a.txt')
const state = agent.getState()
console.log(state.status) // 'waiting'

const pending = state.order.interrupts.map((id) => state.interrupts[id]!).find((i) => i.status === 'pending')
if (pending) {
  // 方式一：直接给出结果 → 新 run 的 resume[0].payload === 'approve'
  await agent.dispatch(commands.resolveInterrupt(pending.id, 'approve'))
  // 方式二：对关联的工具调用审批（结果为 'approve' / 'reject' / { action: 'reject', reason }）
  // await agent.dispatch(commands.approveTool(pending.toolCallId!))
}
```

恢复请求体（`resumeStrategy: 'both'`）：

```jsonc
{
  "parentRunId": "<发起中断的 run>",
  "resume": [{ "interruptId": "…", "status": "resolved", "payload": "approve" }],
  "forwardedProps": { "command": { "resume": "approve" } }
}
```

**LangGraph 风格的 CUSTOM 中断**：

```ts
import { AGUITranslator } from '@agx-js/protocol-agui'

const t = new AGUITranslator({ runId: 'r' })
const out = t.translate({
  type: 'CUSTOM',
  name: 'on_interrupt',
  value: JSON.stringify({ question: '你的名字？', schema: { type: 'string' } }),
})
// out[0] → CUSTOM
// out[1] → INTERRUPT_REQUESTED { interrupt: { type: 'input', message: '你的名字？', schema: {...}, origin: 'agent' } }
```

后端使用别的事件名时：`new AGUIAdapter({ url, interruptEventNames: ['human_input'] })`（会替换默认列表，需要的话把默认名也写进去）。

**完全自定义映射**：

```ts
import { AGUIAdapter } from '@agx-js/protocol-agui'

const adapter = new AGUIAdapter({
  url: '/api/agui',
  customEvents: (name, value) => {
    if (name === 'confirm_payment') {
      const v = value as { id: string; amount: number }
      return [{ type: 'INTERRUPT_REQUESTED', payload: { interrupt: { id: v.id, type: 'approval', message: `支付 ¥${v.amount}？`, origin: 'agent' } } }]
    }
    if (name === 'heartbeat') return [] // 丢弃
    return undefined // 其它走内置映射
  },
})
```

### 6.7 错误处理与重试

```ts
import { createAgent, selectLastRun } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

const agent = createAgent({
  adapter: new AGUIAdapter({
    url: '/api/agui',
    retry: { attempts: 3, delay: 500, backoff: 2 }, // 仅在拿到 2xx 之前重试：网络错误 / 超时 / 5xx / 429
    timeout: 10_000, // 10 秒内拿不到响应头视为超时（可重试）
  }),
})

agent.onError((error) => {
  // HTTP_ERROR / TIMEOUT / NETWORK_ERROR：传输层错误
  // AGENT_ERROR 或服务端 RUN_ERROR.code：Agent 执行错误（recoverable: true）
  // PARSE_ERROR：单个事件无法解析，run 继续
  console.warn(`[${error.source}] ${error.code}: ${error.message}`, error.recoverable ? '(可重试)' : '')
})

await agent.sendMessage('你好')
const run = selectLastRun(agent.getState())
if (run?.status === 'error' && run.error?.recoverable) {
  await agent.retry() // 丢弃失败的 run，用相同输入重新发起
}
```

用户主动停止：`await agent.cancel()`。适配器中止 fetch / 取消 SSE reader，run 变为 `cancelled`；服务端应监听连接关闭（见 6.4 的 `res.on('close')`）停止生成。

### 6.8 测试适配器

不需要真实服务端：给 `AGUIAdapter` 注入 `fetch`，或者直接用 `AGUIStreamAdapter`。

```ts
import { describe, expect, it } from 'vitest'
import { createAgent, getMessageText } from '@agx-js/core'
import { AGUIAdapter, type AGUIBaseEvent, type RunAgentInput } from '@agx-js/protocol-agui'

function sseResponse(events: AGUIBaseEvent[]): Response {
  const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } })
}

describe('AGUIAdapter', () => {
  it('streams a reply', async () => {
    const bodies: RunAgentInput[] = []
    const fetchMock: typeof fetch = async (_url, init) => {
      const input = JSON.parse(String(init?.body)) as RunAgentInput
      bodies.push(input)
      return sseResponse([
        { type: 'RUN_STARTED', threadId: input.threadId, runId: 'server-run' },
        { type: 'TEXT_MESSAGE_CHUNK', messageId: 'm1', delta: 'pong' },
        { type: 'RUN_FINISHED', threadId: input.threadId, runId: 'server-run' },
      ])
    }

    const agent = createAgent({ adapter: new AGUIAdapter({ url: '/x', fetch: fetchMock }) })
    await agent.sendMessage('ping')

    const state = agent.getState()
    expect(bodies[0]!.messages).toEqual([expect.objectContaining({ role: 'user', content: 'ping' })])
    expect(getMessageText(state.messages.m1)).toBe('pong')
    expect(state.status).toBe('completed')
    expect(state.order.runs).toHaveLength(1) // server-run 被映射到客户端 run
  })
})
```

纯翻译逻辑可直接测 `AGUITranslator`（见 5.7 示例）；包自带的测试 `packages/protocol-agui/test/agui.test.ts` 覆盖了重试、取消、畸形事件、中断恢复等场景，可作参考。更多测试工具见 [技术文档 09 · DevTools、回放与测试](../technical/09-devtools-replay-testing.md)。

## 7. 注意事项 / FAQ

**为什么需要每次 run 都发送完整历史？**
AG-UI 是无状态协议：`RunAgentInput.messages` 每次都包含完整会话（AGX 状态中的消息，不含推理内容）。服务端若自己维护历史（例如 LangGraph checkpointer），可以按 `threadId` 只取最后几条。

**服务端返回了自己的 runId，会不会出现两个 run？**
不会。第一个服务端 runId 被映射到客户端 runId。但若同一流中出现**第二个不同的** runId 的 `RUN_STARTED`，它会被当作独立的嵌套 run。

**`timeout` 为什么不限制整个回答时长？**
Agent 可能运行数分钟。`timeout` 只覆盖“等待响应头”阶段；需要总时长限制时，在外部定时调用 `agent.cancel()`。

**流开始后连接断了会重试吗？**
不会。重试只发生在拿到 2xx 响应之前，避免服务端重复执行。流中断后 run 以错误或完成结束，用户可用 `agent.retry()` 重新发起。

**取消对 NDJSON / JSON 响应的效果？**
SSE 响应会立即取消底层 reader；`readNDJSON` 不接收 `signal`，NDJSON 流要等到下一行到达时才退出循环；JSON（非流式）响应会在 body 读完后丢弃剩余事件。服务端请优先使用 SSE。

**`requestInit.credentials` 不生效？**
适配器总是用顶层 `credentials` 选项覆盖 `requestInit` 中的同名字段，请使用顶层 `credentials`。

**如何去掉 `protocolVersion` 字段？**
适配器不暴露 `includeProtocolVersion`；可用 `transformInput: ({ protocolVersion, ...rest }) => rest`。

**取消中断（`INTERRUPT_CANCEL`）会通知服务端吗？**
不会。它只把中断标记为已取消，不发起新 run，因此不会产生 `status: 'cancelled'` 的 `resume` 条目。需要通知后端时，用 `resolveInterrupt(id, 'reject')` 之类的结果代替。

**`interruptEventNames` / `uiEventNames` 是追加还是替换？**
替换。需要保留默认名时请一并列出。

**AG-UI 的 `REASONING_ENCRYPTED_VALUE`、`RAW` 和未知事件去哪了？**
都转成 AGX `RAW` 事件，保留在事件日志中供 DevTools 查看，reducer 不处理。

**为什么收到 `PARSE_ERROR` 但对话正常？**
某个 SSE 事件不是合法 JSON 或缺少 `type`。该事件被跳过，run 继续；用 `onRawEvent` 或 DevTools 排查服务端输出。

**SSE 被代理缓冲，前端一次性收到全部内容？**
服务端设置 `Cache-Control: no-cache, no-transform` 和 `X-Accel-Buffering: no`（Nginx），并确保没有开启响应压缩缓冲。

## 8. 相关文档

- 技术文档：[06 · AG-UI 协议适配](../technical/06-protocol-agui.md) · [03 · 事件与 reducer](../technical/03-events-and-reducer.md) · [04 · Agent 运行时](../technical/04-agent-runtime.md) · [10 · 算法（SSE 解析器）](../technical/10-algorithms.md) · [11 · 扩展（写协议适配器）](../technical/11-extending.md)
- 同级包文档：[core](./core.md) · [experience](./experience.md) · [react](./react.md) · [vue](./vue.md) · [web-components](./web-components.md) · [devtools](./devtools.md) · [theme](./theme.md)
- 示例：`examples/server/server.mjs`（零依赖 AG-UI SSE 服务端）、`examples/shared/demo-agent.mjs`（演示 Agent）、`examples/playground/src/agent.ts`（`AGUIAdapter` / `AGUIStreamAdapter` 切换）
