# @agx-js/core

> 与 UI 框架无关的 Agent 体验内核：事件归一化、规范化状态、命令、中间件、前端工具、人机协同（HITL）、回放与测试。

[[toc]]

## 概述

`@agx-js/core` 是 AGX 的最底层运行时，也是其它所有包的依赖。它负责：

- 定义一套**与协议无关的 AGX 事件**（47 种）和**命令**（20 种）；
- 用一个**纯函数 reducer** 把事件折叠成规范化的 `AgentState`（结构共享，引用相等即可判断变化）；
- 提供 `Agent` 运行时：事件队列、命令处理、Run 生命周期、取消/重试、前端工具执行、审批中断、自动续跑；
- 提供洋葱模型中间件及内置的日志、持久化、指标、错误上报中间件；
- 提供记忆化 selector、事件日志回放（time travel），以及 `MockAdapter` / `createTestAgent` / `fixtures` 测试工具。

在分层结构中的位置：

```
Protocol（@agx-js/protocol-agui 等适配器）
   │  协议事件 → AGX 事件
   ▼
State（@agx-js/core）  ← 本包：事件 → reducer → AgentState；命令 → 适配器
   ▼
Experience（@agx-js/experience）  交互逻辑（消息列表、工具卡片、审批面板…）
   ▼
Renderer（@agx-js/react / vue / web-components）
```

**什么时候直接用 core**

- 编写自定义协议适配器（非 AG-UI 后端）；
- 在 Node / Worker / 测试环境中无 UI 地驱动 Agent；
- 编写中间件、持久化、监控埋点；
- 自己实现渲染层，或在已有状态管理（Redux、Zustand、Pinia…）中接入 Agent 状态。

如果只是在 React / Vue 里搭聊天界面，通常从渲染器包入手即可，它们会再导出所需的 core API。

**依赖**：零运行时依赖、无 peer 依赖。纯 ESM + CJS 双格式，`sideEffects: false`。仅使用标准 Web API（`AbortController`、`queueMicrotask`、`setTimeout`；有 `crypto.randomUUID` 时用于生成 id）。

## 安装

```bash
pnpm add @agx-js/core
```

连接 AG-UI 后端时再加上协议适配器：

```bash
pnpm add @agx-js/core @agx-js/protocol-agui
```

## 快速开始

下面的例子不需要任何后端：`MockAdapter` 用一个 handler 模拟 Agent，流式回复用户输入的倒序文本。

```ts
import { createAgent, MockAdapter, selectVisibleMessages, getMessageText } from '@agx-js/core'

// 1. 一个不需要后端的模拟适配器：把用户最后一句话倒过来，流式回复
const adapter = new MockAdapter({
  handler: async ({ request, emit, sleep }) => {
    const last = request.messages.filter((m) => m.role === 'user').at(-1)
    const text = getMessageText(last).split('').reverse().join('')
    emit({ type: 'MESSAGE_STARTED', payload: { messageId: `a_${request.runId}`, role: 'assistant' } })
    for (const ch of text) {
      await sleep(20)
      emit({ type: 'MESSAGE_CONTENT', payload: { messageId: `a_${request.runId}`, delta: ch } })
    }
    emit({ type: 'MESSAGE_END', payload: { messageId: `a_${request.runId}` } })
  },
})

// 2. 创建 Agent
const agent = createAgent({ adapter })

// 3. 订阅状态（任何 UI 框架都可以这样接入）
agent.subscribe((state, prev) => {
  if (state.status !== prev.status) console.log('status:', prev.status, '→', state.status)
})

// 4. 发送消息：首次命令会自动 connect；Promise 在本次 run 的流结束后 resolve
await agent.sendMessage('你好，AGX')

for (const m of selectVisibleMessages(agent.getState())) {
  console.log(`${m.role}: ${getMessageText(m)}`)
}
// user: 你好，AGX
// assistant: XGA，好你
agent.destroy()
```

运行输出：

```
status: initializing → connecting
status: connecting → idle
status: idle → running
status: running → completed
user: 你好，AGX
assistant: XGA，好你
```

换成真实后端只需替换适配器，例如 `new AGUIAdapter({ url: '/api/agent' })`，见 [@agx-js/protocol-agui](./protocol-agui.md)。

## 核心概念

### 数据流

```
适配器事件 ──► middleware.onEvent ──► reducer ──► store ──► 订阅者（渲染器）
                                                  └─► middleware.onStateChange / 副作用（前端工具、续跑）
UI 命令    ──► middleware.onCommand ──► 命令处理器 ──► 适配器.send()
```

- **事件（Event）** 描述“发生了什么”，方向是 Agent → AGX。适配器把线上协议翻译成 AGX 事件后交给 `agent.receive()`。UI 永远看不到原始协议事件。
- **命令（Command）** 描述“用户想做什么”，方向是 UI → AGX → Agent。通过 `agent.dispatch()` 发送。命令处理器会派发若干事件（例如 `MESSAGE_SEND` 先派发 `MESSAGE_ADDED`，再派发 `RUN_STARTED` 并调用适配器）。
- **状态只由事件改变**。所以事件日志可以完整重放出同样的状态（见 [回放](#回放-replay)）。

### AgentState 结构

状态是规范化的：每类实体是 `Record<id, Entity>`，插入顺序记录在 `order` 中。

```ts
interface AgentState {
  session: SessionState            // id、threadId、title、status、metadata
  connection: ConnectionStatus     // 'disconnected' | 'connecting' | 'connected' | 'error'
  status: AgentStatus              // 推导得到的总体状态
  runs: Record<string, RunState>
  messages: Record<string, MessageState>
  toolCalls: Record<string, ToolCallState>
  activities: Record<string, ActivityState>
  interrupts: Record<string, InterruptState>
  ui: Record<string, GenerativeUIState>
  order: EntityOrder               // 每个集合的 id 顺序
  activeRunId?: string             // 最近一个 running / waiting 的 run
  sharedState: unknown             // 与 Agent 共享的状态（STATE_SNAPSHOT / STATE_DELTA）
  errors: AGXError[]
  version: number                  // 状态发生变化时 +1
}
```

实体之间的关系：

- 一个 **Run** 记录它产生的 `messageIds`、`toolCallIds`、`activityIds`、`interruptIds` 和 `steps`；续跑 / 恢复产生的 run 带 `parentRunId`，可以用 `buildSessionTree` 组成树。
- **Message** 的 `content` 是有序的部件数组：`text`、`reasoning`、`tool-call`（引用 toolCallId）、`ui`（引用 uiId）、`activity`、`image`、`file`、`data`。工具调用、活动、生成式 UI 都以“引用”的形式内联进助手消息，便于按时间顺序渲染。
- **ToolCall** 的 `origin` 区分由远端 Agent 执行（`'agent'`）还是由前端执行（`'client'`）。工具结果同时会生成一条 `role: 'tool'` 的消息（id 默认为 `${toolCallId}_result`）。
- **Interrupt** 的 `origin` 同理：`'agent'` 来自后端（解决后会以 `resume` 发起新 run），`'client'` 来自前端工具审批（解决后在本地执行或拒绝该工具）。

完整字段说明见 [状态模型](../technical/02-state-model.md)，以及下文 [数据模型类型](#数据模型类型)。

### 状态推导

`status`、`activeRunId`、`session.status`、`version` 不由某个事件直接设置，而是在每次 reducer 处理完事件后从整个状态推导（`deriveStatus`），优先级从高到低：

| 条件 | `status` |
|---|---|
| 存在 `running` 的 run | `running` |
| 存在 `pending` 的中断，或未结束的前端工具（`pending` / `running` / `interrupted`），或 `waiting` 的 run | `waiting` |
| `connection === 'error'` | `error` |
| `connection === 'connecting'` | `connecting` |
| 最后一个 run 为 `error` / `completed` / `cancelled` | `error` / `completed` / `idle` |
| 未连接 | 从未连接过为 `initializing`，否则为 `disconnected` |
| 其它 | `idle` |

典型生命周期：`initializing → connecting → idle → running → (waiting → running →) completed`。

### Run 生命周期

1. `MESSAGE_SEND` / `RUN_START` / 中断恢复 / 自动续跑 → Agent 生成 `runId`，派发 `RUN_STARTED`，再调用 `adapter.send({ type: 'run', ... })`。待发送的用户消息（`pending` 且无 `runId`）会被这个 run“收养”并标记为 `completed`。
2. 适配器流式派发事件，**属于该 run 的事件必须带 `runId === request.runId`**（缺省时 reducer 回退到 `activeRunId`）。
3. `adapter.send()` 正常 resolve 时，若 run 仍为 `running`，Agent 自动补发 `RUN_FINISHED`；reject 时补发 `RUN_ERROR`（`AbortError` 则为 `RUN_CANCELLED`）。
4. `RUN_FINISHED` 时若该 run 还有待处理的中断，run 进入 `waiting`，否则 `completed`；流式中的消息、推理、活动、步骤都会被收尾。
5. run 结束后，若它调用的前端工具全部有了结果，Agent 自动以 `parentRunId` 发起续跑（`autoContinue`）。

`agent.dispatch()` 返回的 Promise 在“命令的直接工作”完成时 resolve：对启动 run 的命令，就是该 run 的流结束时。它**永不 reject**，失败会以 AGXError 出现在 `state.errors` 并触发 `onError`。

### sessionId 与 threadId

- `session.id` 是 AGX 本地会话标识，用于持久化 key（`agx:session:${id}`）、事件的 `sessionId` 字段等。
- `session.threadId` 是发给协议的会话线程 id（`RunRequest.threadId`）。不指定时等于 `sessionId`。
- 需要“同一个本地会话对应后端某个已有线程”时分别指定两者；`SESSION_RESET` 命令会生成新的 sessionId，且 threadId 随之重置为新的 sessionId。

### 前端工具与续跑

`tools` 中注册的工具名一旦出现在 `TOOL_CALL_STARTED` 中，该调用就被标记为 `origin: 'client'`。参数接收完毕（`TOOL_CALL_END`）后：

```
需要审批？ ── 是 → INTERRUPT_REQUESTED(origin:'client', id:`approval_${toolCallId}`) → 等待用户
    │                    批准 → 继续下一步；拒绝 → 结果 { rejected: true, message }
    否
    ▼
有 render？ ── 是 → UI_RENDER(id:`ui_${toolCallId}`)，提交值即结果；取消 → 结果 { cancelled: true }
    │
有 handler？── 是 → 执行（可取消、可超时、可报告进度）→ TOOL_CALL_RESULT / TOOL_CALL_ERROR
    │
    否 → 等待外部 TOOL_RESULT 命令
```

详见 [Agent 运行时](../technical/04-agent-runtime.md)。

## API 参考

所有导出都来自包入口 `@agx-js/core`。

### Agent

#### `createAgent(options?)` / `new Agent(options?)`

```ts
function createAgent(options?: CreateAgentOptions): Agent
class Agent implements AgentStore { constructor(options?: CreateAgentOptions) }
```

`CreateAgentOptions`：

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `adapter` | `AgentProtocolAdapter` | — | 协议适配器。没有适配器时 `connect()` 直接置为 connected，但任何启动 run 的命令都会报 `NOT_CONNECTED`（不可恢复）错误 |
| `sessionId` | `string` | `generateId('session')` | 本地会话 id |
| `threadId` | `string` | 等于 `sessionId` | 发给协议的线程 id |
| `sessionMetadata` | `Record<string, unknown>` | — | 写入 `session.metadata` |
| `initialState` | `AgentState` | — | 完整初始状态（SSR / 已恢复的会话）。提供后忽略 `sessionId`/`threadId`/`sessionMetadata`/`sharedState` |
| `sharedState` | `unknown` | `{}` | 初始共享状态 |
| `tools` | `ClientTool[]` | `[]` | 前端工具，见 [`defineTool`](#definetool-与-clienttool) |
| `context` | `ContextItem[]` | `[]` | 每次 run 都会发送的上下文 |
| `forwardedProps` | `Record<string, unknown>` | — | 每次 run 透传给协议的额外参数 |
| `middleware` | `MiddlewareInput[]` | `[]` | 中间件（对象或工厂），按顺序安装 |
| `reducer` | `(base: Reducer) => Reducer` | — | 包装 / 替换内置 reducer，常用于处理 `CUSTOM` 事件 |
| `notify` | `NotifyScheduler` | `'sync'` | 订阅者通知时机：`'sync'`、`'microtask'` 或自定义调度函数 |
| `eventLogLimit` | `number` | `10000` | 事件日志最大条数，`0` 表示不限 |
| `autoConnect` | `boolean` | `true` | 首个需要适配器的命令到来时自动连接；为 `false` 且未连接时报 `NOT_CONNECTED` |
| `autoContinue` | `boolean` | `true` | 前端工具都有结果后自动续跑 |
| `logger` | `Logger` | 静默 | `{ debug, warn, error }`，用于内部警告（如未知命令、对不存在实体的命令） |

示例：

```ts
import { createAgent, MockAdapter, echoHandler, selectMessages, type Logger } from '@agx-js/core'

const agent = createAgent({
  adapter: new MockAdapter({ handler: echoHandler() }),
  sessionId: 'conv-1',               // 不传则自动生成 session_xxx
  threadId: 'thread-1',              // 不传则等于 sessionId
  sessionMetadata: { userId: 'u1' },
  sharedState: { theme: 'dark' },
  context: [{ description: '用户时区', value: 'Asia/Shanghai' }],
  forwardedProps: { model: 'fast' },
  notify: 'microtask',               // 高频流式时合并通知
  eventLogLimit: 2000,
  logger: console satisfies Logger,
})

// 订阅派生值：仅当 selector 结果变化（默认 Object.is）时触发
const off = agent.select(selectMessages, (messages) => console.log('消息数', messages.length), {
  fireImmediately: true,
})

// 只监听某一类事件（事件已被 reducer 处理之后）
agent.on('RUN_FINISHED', (event, state) => console.log('run 完成', event.payload.runId, state.status))
agent.onError((err) => console.warn(err.code, err.message))

await agent.sendMessage('hi')
agent.flush() // microtask 模式下立即派发挂起的通知
off()
agent.destroy()
```

#### 实例属性

| 属性 | 类型 | 说明 |
|---|---|---|
| `id` | `string` | 实例 id（`agent_xxx`） |
| `adapter` | `AgentProtocolAdapter \| undefined` | 构造时传入的适配器 |

#### 状态与订阅

| 方法 | 签名 | 说明 |
|---|---|---|
| `getState` | `() => AgentState` | 当前状态（不可变，勿修改） |
| `subscribe` | `(listener: (state, prevState) => void) => () => void` | 状态变化时触发（受 `notify` 调度影响）。返回取消函数 |
| `select` | `<T>(selector, listener: (value: T, prev: T) => void, options?: { equals?, fireImmediately? }) => () => void` | 订阅派生值，仅在 `equals`（默认 `Object.is`）判定变化时触发。`fireImmediately` 时立即以 `(value, value)` 调用一次 |
| `onEvent` | `(listener: (event: AGXEvent, state: AgentState) => void) => () => void` | 每个事件经 reducer 处理后**同步**触发（不受 `notify` 影响），即使状态未变（如 `CUSTOM`） |
| `on` | `<T extends AGXEventType>(type: T, listener: (event: AGXEventOf<T>, state) => void) => () => void` | 只监听某一类事件 |
| `onCommand` | `(listener: (command: AGXCommand) => void) => () => void` | 每次 `dispatch` 时触发，**早于**中间件——被中间件吞掉的命令也会通知 |
| `onError` | `(listener: (error: AGXError) => void) => () => void` | `ERROR`、`RUN_ERROR`、连接失败时触发 |
| `flush` | `() => void` | 立即派发被调度器挂起的通知（`sync` 模式下无操作） |

#### 事件输入

| 方法 | 签名 | 说明 |
|---|---|---|
| `receive` | `(input: AGXEventInit \| AGXEvent \| Array<AGXEventInit \| AGXEvent>) => void` | 把事件送入管线。适配器事件会自动走这里；测试与中间件也可直接调用。缺省字段由 `normalizeEvent` 补齐（`timestamp`、`source: 'agent'`、`sessionId`）。**可重入**：处理中再次调用会入队，按顺序处理。`destroy()` 后忽略 |
| `restore` | `(state: AgentState) => void` | 用 `SESSION_RESTORED` 整体替换状态（保留当前 `connection`） |
| `getEventLog` | `() => readonly AGXEvent[]` | 已处理事件（带 `seq`）。被中间件吞掉的事件不在其中 |
| `clearEventLog` | `() => void` | 清空事件日志 |
| `replaceReducer` | `(reducer: Reducer) => void` | 运行期替换 reducer（高级） |

#### 命令

| 方法 | 签名 | 说明 |
|---|---|---|
| `dispatch` | `(command: AGXCommand) => Promise<void>` | 发送命令，见 [命令列表](#命令-agxcommand)。永不 reject |
| `sendMessage` | `(content: string \| MessageContent[], extra?: { metadata? }) => Promise<void>` | `MESSAGE_SEND` 的简写。需要 `id` / `role` / `run: false` 时请用 `dispatch` |
| `cancel` | `(runId?: string) => Promise<void>` | `RUN_CANCEL` 简写，默认取消 `activeRunId` |
| `retry` | `(runId?: string) => Promise<void>` | `RUN_RETRY` 简写，默认重试最后一个 run |
| `send` | `(input: AdapterInput) => Promise<void>` | 直接把原始请求交给适配器（逃生舱，不经过中间件，不产生事件） |

#### 连接

| 方法 | 说明 |
|---|---|
| `connect(): Promise<void>` | 派发 `CONNECTION_CHANGED(connecting → connected)`。并发调用共享同一个 Promise。失败时派发 `CONNECTION_CHANGED(error)`、触发 `onError` 并 **reject**（与 `dispatch` 不同） |
| `disconnect(): Promise<void>` | 中止所有前端工具，取消正在运行的 active run（reason `'disconnect'`），调用 `adapter.disconnect()`，派发 `CONNECTION_CHANGED(disconnected)` |
| `destroy(): void` | 中止前端工具、取消适配器订阅、拆除全部中间件、清空监听器，并异步 `adapter.disconnect()`。之后 `receive`/`dispatch` 全部忽略。幂等 |

#### 工具、上下文与中间件

| 方法 | 签名 | 说明 |
|---|---|---|
| `registerTool` | `(tool: ClientTool) => () => void` | 运行期注册前端工具（同名覆盖），返回注销函数（只有当前注册的仍是该对象时才删除） |
| `getTools` | `() => ClientTool[]` | 已注册工具 |
| `getToolDefinitions` | `() => ToolDefinition[]` | 发给 Agent 的工具描述 `{ name, description, parameters }` |
| `addContext` | `(item: ContextItem) => () => void` | 追加每次 run 都发送的上下文，返回移除函数 |
| `setForwardedProps` | `(props: Record<string, unknown> \| undefined) => void` | 替换 `forwardedProps` |
| `use` | `(mw: MiddlewareInput) => () => void` | 安装中间件（追加到链尾，立即调用 `setup`），返回卸载函数（调用 setup 返回的 teardown 和 `mw.teardown`） |

#### 等待

| 方法 | 说明 |
|---|---|
| `waitFor(predicate, timeoutMs = 30000): Promise<AgentState>` | 当前或之后某次状态满足 `predicate` 时 resolve；超时 reject `Error('waitFor timed out')`。基于 `subscribe`，所以在 `microtask` 模式下按批次判断 |
| `waitForIdle(timeoutMs = 30000): Promise<AgentState>` | 等待所有在途 run 请求结束且 `status !== 'running'`。会经过一个宏任务，从而覆盖自动续跑。注意 `waiting` 状态也算“空闲” |

#### `AgentStore`

```ts
interface AgentStore {
  getState(): AgentState
  subscribe(listener: StateListener<AgentState>): () => void
  dispatch(command: AGXCommand): Promise<void>
}
```

`Agent` 实现的最小接口。渲染层 / Experience 层只依赖它，因此你可以用任意对象（例如包装后的 store）冒充 Agent。

#### `Logger`

```ts
interface Logger { debug(...args: unknown[]): void; warn(...args: unknown[]): void; error(...args: unknown[]): void }
```

### 事件 (AGXEvent)

```ts
interface AGXEventOf<T extends AGXEventType> {
  type: T
  timestamp: number
  sessionId?: string
  runId?: string
  source: AGXEventSource        // 'agent' | 'user' | 'system'
  payload: AGXEventPayloads[T]
  seq?: number                  // Agent 处理时分配的序号
}
type AGXEvent = { [K in AGXEventType]: AGXEventOf<K> }[AGXEventType]   // 可辨识联合
type AGXEventInit = /* 同上，但 timestamp / sessionId / runId / source 可选 */
type AGXEventType = keyof AGXEventPayloads
const AGXEventTypes: readonly AGXEventType[]   // 全部 47 个类型名
```

`source` 约定：适配器产生的为 `'agent'`（默认），用户命令派生的为 `'user'`，Agent 内部合成的（连接、自动收尾、前端工具）为 `'system'`。

下表列出每个事件的 payload 与 reducer 行为（“当前 run”指事件的 `runId`，缺省时为 `activeRunId`）。

**会话 / 连接**

| 类型 | payload | 行为 |
|---|---|---|
| `SESSION_STARTED` | `{ sessionId; threadId?; metadata? }` | 更新 session id / threadId，合并 metadata |
| `SESSION_UPDATED` | `{ title?; metadata? }` | 更新标题，合并 metadata |
| `SESSION_RESET` | `{ sessionId; threadId?; metadata? }` | 以新 session 重建初始状态，保留 `connection` |
| `SESSION_RESTORED` | `{ state: AgentState }` | 整体替换状态，保留当前 `connection` |
| `CONNECTION_CHANGED` | `{ status: ConnectionStatus; error?: AGXError }` | 更新 `connection`，带 error 时追加到 `errors` |

**Run / Step**

| 类型 | payload | 行为 |
|---|---|---|
| `RUN_STARTED` | `{ runId; threadId?; parentRunId?; input? }` | 创建 run（`running`），收养待发送的用户消息；已存在则重新置为 `running` |
| `RUN_FINISHED` | `{ runId; result?; usage? }` | 收尾；有待处理中断则 `waiting`，否则 `completed`。`usage` 存入 `run.metadata.usage`。未结束的 agent 工具调用视为 `completed` |
| `RUN_ERROR` | `{ runId?; error: AGXError }` | 追加错误；run 置 `error`，未结束的工具调用 `cancelled`，已有内容的流式消息置 `completed`、空消息置 `error` |
| `RUN_CANCELLED` | `{ runId; reason? }` | run 置 `cancelled`，流式消息 `cancelled`，未结束工具 `cancelled`，agent 中断 `cancelled` |
| `RUN_DISCARDED` | `{ runId }` | 删除 run 及其产生的非用户消息、工具调用、活动、中断、UI；用户消息变回 `pending` 等待下个 run 收养（retry 使用） |
| `STEP_STARTED` | `{ runId?; name }` | 向 `run.steps` 追加 `running` 步骤 |
| `STEP_FINISHED` | `{ runId?; name; error? }` | 结束同名最近的运行中步骤；找不到则追加一个已完成步骤 |

**消息**

| 类型 | payload | 行为 |
|---|---|---|
| `MESSAGE_STARTED` | `{ messageId; role?; name? }` | 创建 `streaming` 消息（role 默认 `assistant`）；会并入同 run 中之前的“仅推理占位消息” |
| `MESSAGE_CONTENT` | `{ messageId; delta }` | 追加文本（与末尾 text 部件合并）；消息不存在时自动创建 |
| `MESSAGE_END` | `{ messageId }` | 消息 `completed`，收尾推理部件 |
| `MESSAGE_ADDED` | `{ message: MessageInit; status?: 'pending' \| 'completed' }` | 一次性添加整条消息（默认 `completed`）。`toolCalls` 字段会同步创建工具调用；`role: 'tool'` 且 content 为字符串时作为该工具调用的结果 |
| `MESSAGE_UPDATED` | `{ messageId; content?; metadata? }` | 替换 content / 合并 metadata |
| `MESSAGE_REMOVED` | `{ messageId }` | 删除消息并从 run 中解除关联 |
| `MESSAGES_SNAPSHOT` | `{ messages: MessageInit[] }` | 用快照替换整个消息列表；保留已有消息中快照不知道的 reasoning / ui / activity 部件 |

**推理**

| 类型 | payload | 行为 |
|---|---|---|
| `REASONING_STARTED` | `{ reasoningId; messageId?; title? }` | 向指定消息（或当前流式助手消息）追加 `reasoning` 部件；都没有时创建 id 为 `${reasoningId}_msg` 的占位消息（`metadata.agxReasoningHolder`） |
| `REASONING_CONTENT` | `{ reasoningId; delta }` | 追加推理文本；未开始时自动开始 |
| `REASONING_END` | `{ reasoningId }` | 推理部件 `completed` |

**工具调用**

| 类型 | payload | 行为 |
|---|---|---|
| `TOOL_CALL_STARTED` | `{ toolCallId; name; messageId?; origin? }` | 创建 `pending` 工具调用并以 `tool-call` 部件挂到宿主助手消息（无则创建 `${toolCallId}_msg`）。注册过的前端工具会被标为 `origin: 'client'` |
| `TOOL_CALL_ARGS` | `{ toolCallId; delta }` | 追加 `argumentsText`，并用 `parsePartialJson` 更新 `arguments`（流式部分解析） |
| `TOOL_CALL_END` | `{ toolCallId; arguments? }` | 定稿参数，`pending → running`，记录 `argsCompletedAt`；前端工具在此开始执行流程 |
| `TOOL_CALL_EXECUTING` | `{ toolCallId }` | `running`，`attempts + 1`，清空上次 result / error |
| `TOOL_CALL_RESULT` | `{ toolCallId; result; messageId? }` | 设置结果（形如 JSON 的字符串会被解析）并置 `completed`（已取消或被拒绝的保持原状态）；生成 `role: 'tool'` 消息 |
| `TOOL_CALL_ERROR` | `{ toolCallId; error: { message; code? } }` | 置 `error` |
| `TOOL_CALL_CANCELLED` | `{ toolCallId; reason? }` | 未结束时置 `cancelled` |
| `TOOL_CALL_APPROVAL` | `{ toolCallId; approval: 'pending' \| 'approved' \| 'rejected' }` | 分别对应 `interrupted` / `running` / `cancelled` |

**活动**

| 类型 | payload | 行为 |
|---|---|---|
| `ACTIVITY_STARTED` | `{ activityId; activityType; title?; content?; progress?; messageId? }` | 创建 `running` 活动并以 `activity` 部件内联到消息 |
| `ACTIVITY_UPDATED` | `{ activityId; activityType?; title?; content?; replace?; patch?: JsonPatchOperation[]; progress? }` | 浅合并（`replace` 时替换）content，再应用 JSON Patch；不存在时自动创建。patch 失败追加一个 `PROTOCOL_ERROR` |
| `ACTIVITY_END` | `{ activityId; status?: 'completed' \| 'error' \| 'cancelled' }` | 结束；以 completed 结束且有进度时进度置 1 |

**中断（HITL）**

| 类型 | payload | 行为 |
|---|---|---|
| `INTERRUPT_REQUESTED` | `{ interrupt: InterruptInit }` | 创建 `pending` 中断（type 默认 `approval`，actions 规范化）。带 `toolCallId` 时该工具调用置 `interrupted` / `approval: 'pending'` |
| `INTERRUPT_RESOLVED` | `{ interruptId; result }` | 置 `resolved`；关联工具按 `isApprovalResult(result)` 批准或拒绝；只等待此中断的 `waiting` run 变 `completed`；关联 UI 置 `submitted` |
| `INTERRUPT_CANCELLED` | `{ interruptId }` | 置 `cancelled`，同样可能让 `waiting` run 完成 |

**生成式 UI**

| 类型 | payload | 行为 |
|---|---|---|
| `UI_RENDER` | `{ ui: UIInit }` | 创建 `active` UI。未绑定工具 / 中断时以 `ui` 部件内联到助手消息 |
| `UI_UPDATED` | `{ uiId; props?; value?; schema? }` | 合并 props、替换 value / schema |
| `UI_SUBMITTED` | `{ uiId; value }` | `submitted` |
| `UI_CANCELLED` | `{ uiId }` | `cancelled` |
| `UI_REMOVED` | `{ uiId }` | 删除并从消息中移除引用 |

**共享状态 / 其它**

| 类型 | payload | 行为 |
|---|---|---|
| `STATE_SNAPSHOT` | `{ state: unknown }` | 替换 `sharedState` |
| `STATE_DELTA` | `{ patch: JsonPatchOperation[] }` | 原子地应用 JSON Patch；失败时状态不变并追加 `PROTOCOL_ERROR` |
| `ERROR` | `{ error: AGXError }` | 追加到 `errors` |
| `ERROR_DISMISSED` | `{ errorId? }` | 删除指定错误；不传则清空 |
| `CUSTOM` | `{ name; value }` | 内置 reducer 不处理（可用 `reducer` 选项扩展，或 `agent.on('CUSTOM', ...)` 监听） |
| `RAW` | `{ event: unknown; source?: string }` | 原始协议事件透传，reducer 不处理 |

辅助类型：

```ts
interface MessageInit {
  id: string; role: MessageRole; content: string | MessageContent[]
  name?: string; toolCallId?: string; runId?: string; createdAt?: number
  metadata?: Record<string, unknown>
  toolCalls?: Array<{ id: string; name: string; arguments?: unknown; argumentsText?: string }>
}
interface InterruptInit {
  id: string; type?: InterruptType; message?: string; title?: string
  actions?: Array<InterruptAction | string>; schema?: unknown; payload?: unknown
  toolCallId?: string; origin?: 'agent' | 'client'
}
interface UIInit {
  id: string; type: string; schema?: unknown; props?: Record<string, unknown>; value?: unknown
  messageId?: string; toolCallId?: string; interruptId?: string
}
```

#### 事件工具函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `createEvent` | `<T>(type: T, payload: AGXEventPayloads[T], extra?: { source?; runId?; sessionId?; timestamp? }) => AGXEventOf<T>` | 构造完整事件，`source` 默认 `'agent'`，`timestamp` 默认 `Date.now()` |
| `normalizeEvent` | `(init: AGXEventInit, defaults?: { sessionId? }) => AGXEvent` | 补齐 `timestamp` / `source` / `sessionId` |
| `isAGXEvent` | `(value: unknown) => value is AGXEvent` | 判断对象是否为已知类型的 AGX 事件 |
| `isEventType` | `<T>(event: AGXEvent, type: T) => event is Extract<AGXEvent, { type: T }>` | 类型守卫，中间件里常用 |

```ts
import { createEvent, isEventType } from '@agx-js/core'

const e = createEvent('MESSAGE_CONTENT', { messageId: 'm1', delta: 'hi' }, { runId: 'r1' })
if (isEventType(e, 'MESSAGE_CONTENT')) e.payload.delta // string
```

### 命令 (AGXCommand)

```ts
type AGXCommandType = AGXCommand['type']
type AGXCommandOf<T extends AGXCommandType> = Extract<AGXCommand, { type: T }>
const AGXCommandTypes: readonly AGXCommandType[]   // 全部 20 个
```

| 命令 | 字段 | 行为 |
|---|---|---|
| `MESSAGE_SEND` | `payload: MessageSendPayload` | 派发 `MESSAGE_ADDED`（`pending`），然后启动 run（`run: false` 时只添加消息）。空内容被忽略 |
| `RUN_START` | `input?: Record<string, unknown>` | 以当前历史启动一次 run，`input` 放入 `RunRequest.input` |
| `RUN_CANCEL` | `runId?; reason?` | 默认 `activeRunId`。中止前端工具、通知适配器 `cancel`、派发 `RUN_CANCELLED`，并取消该 run 的未结束工具与待处理中断；已取消的 run 不会再自动续跑 |
| `RUN_RETRY` | `runId?` | 默认最后一个 run。运行中先取消，再 `RUN_DISCARDED`，用相同 `input` / `parentRunId` 重新启动 |
| `TOOL_CANCEL` | `toolCallId; reason?` | 前端工具：中止执行、取消其审批中断、置 `cancelled` 并以 `{ cancelled: true, message }` 作为结果（因此可续跑）。远端工具：适配器支持 `toolCancel` 则单独取消，否则若 run 在运行则取消整个 run |
| `TOOL_RETRY` | `toolCallId` | 有 handler 的前端工具：重新执行（`attempts + 1`）。其它：重试所属 run |
| `TOOL_APPROVE` | `toolCallId` | 有待处理中断时等价于 `INTERRUPT_RESOLVE(result: 'approve')`；否则派发 `TOOL_CALL_APPROVAL(approved)`，前端工具继续执行 |
| `TOOL_REJECT` | `toolCallId; reason?` | 同上，result 为 `'reject'` 或 `{ action: 'reject', reason }`；前端工具得到 `{ rejected: true, message }` 结果 |
| `TOOL_RESULT` | `toolCallId; result; error?` | 手动提供工具结果（无 handler 的前端工具）。会中止正在执行的 handler。见 [注意事项](#注意事项-faq) 中关于 `error` 的说明 |
| `INTERRUPT_RESOLVE` | `interruptId; result` | 解决 `pending` 中断。`origin: 'agent'` 时以 `resume: { interruptId, result, payload }` 和 `parentRunId` 发起新 run |
| `INTERRUPT_CANCEL` | `interruptId` | 派发 `INTERRUPT_CANCELLED`；前端审批中断被取消视为拒绝 |
| `UI_UPDATE` | `uiId; value` | 派发 `UI_UPDATED`（编辑中的值） |
| `UI_SUBMIT` | `uiId; value` | 派发 `UI_SUBMITTED`；绑定工具 → 作为工具结果；绑定中断 → 解决中断；否则作为隐藏用户消息（`metadata: { uiSubmission, hidden: true }`）发送并启动 run |
| `UI_CANCEL` | `uiId` | 派发 `UI_CANCELLED`；绑定工具 → 结果 `{ cancelled: true }`；绑定中断 → 取消中断 |
| `STATE_UPDATE` | `state?; patch?` | 有 `patch` 派发 `STATE_DELTA`，否则 `STATE_SNAPSHOT` |
| `SESSION_RESET` | `sessionId?; metadata?` | 取消所有运行中的 run、中止前端工具，以新 sessionId（默认自动生成）重建会话 |
| `SESSION_UPDATE` | `title?; metadata?` | 派发 `SESSION_UPDATED` |
| `ERROR_DISMISS` | `errorId?` | 派发 `ERROR_DISMISSED` |
| `CONNECT` | — | `connect()`，失败不抛出 |
| `DISCONNECT` | — | `disconnect()` |

```ts
interface MessageSendPayload {
  content: string | MessageContent[]
  id?: string                     // 乐观用户消息的 id，默认 generateId('msg')
  role?: 'user' | 'system'        // 默认 'user'
  metadata?: Record<string, unknown>
  run?: boolean                   // false：只添加消息，不启动 run
}
```

#### `commands` 构造器

避免手写命令对象：

| 构造器 | 生成 |
|---|---|
| `commands.sendMessage(content, extra?)` | `MESSAGE_SEND`，`extra` 为 `MessageSendPayload` 除 content 外的字段 |
| `commands.startRun(input?)` | `RUN_START` |
| `commands.cancelRun(runId?, reason?)` | `RUN_CANCEL` |
| `commands.retryRun(runId?)` | `RUN_RETRY` |
| `commands.cancelTool(toolCallId, reason?)` | `TOOL_CANCEL` |
| `commands.retryTool(toolCallId)` | `TOOL_RETRY` |
| `commands.approveTool(toolCallId)` | `TOOL_APPROVE` |
| `commands.rejectTool(toolCallId, reason?)` | `TOOL_REJECT` |
| `commands.toolResult(toolCallId, result)` | `TOOL_RESULT`（不支持 `error` 字段） |
| `commands.resolveInterrupt(interruptId, result)` | `INTERRUPT_RESOLVE` |
| `commands.cancelInterrupt(interruptId)` | `INTERRUPT_CANCEL` |
| `commands.updateUI(uiId, value)` / `submitUI` / `cancelUI(uiId)` | `UI_UPDATE` / `UI_SUBMIT` / `UI_CANCEL` |
| `commands.updateState(state)` | `STATE_UPDATE`（整体替换） |
| `commands.patchState(patch)` | `STATE_UPDATE`（JSON Patch） |
| `commands.resetSession(sessionId?)` | `SESSION_RESET`（不支持 metadata） |
| `commands.dismissError(errorId?)` | `ERROR_DISMISS` |

```ts
await agent.dispatch(commands.sendMessage('总结一下', { metadata: { source: 'shortcut' } }))
await agent.dispatch(commands.patchState([{ op: 'replace', path: '/theme', value: 'light' }]))
```

### 协议适配器

#### `AgentProtocolAdapter`

```ts
interface AgentProtocolAdapter {
  readonly name?: string
  readonly capabilities?: AdapterCapabilities
  connect(): Promise<void>
  disconnect(): Promise<void>
  send(input: AdapterInput): Promise<void>
  subscribe(listener: (event: AGXEvent) => void): () => void
}
interface AdapterCapabilities {
  toolCancel?: boolean  // 能单独取消某个工具调用
  resume?: boolean      // 支持恢复被中断的 run
  streaming?: boolean
}
type AdapterInput = RunRequest | CancelRequest
```

契约：

- `send({ type: 'run' })` 启动 run，**在该 run 的流结束时 resolve**，传输失败时 reject；
- 属于该 run 的事件必须带 `runId === request.runId`（服务端 id 不同时由适配器重映射）；
- `send({ type: 'cancel' })` 中止对应的在途 run。

`RunRequest` 字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `type` | `'run'` | |
| `runId` | `string` | Agent 生成的 run id |
| `threadId` | `string` | `session.threadId` |
| `parentRunId` | `string?` | 续跑 / 恢复 / 重试时的父 run |
| `messages` | `MessageState[]` | 有序的完整对话历史（含 tool 消息） |
| `toolCalls` | `Record<string, ToolCallState>` | 消息引用的工具调用 |
| `state` | `unknown` | `sharedState` |
| `tools` | `ToolDefinition[]` | 前端工具定义 |
| `context` | `ContextItem[]` | 上下文 |
| `forwardedProps` | `Record<string, unknown>?` | 透传参数 |
| `resume` | `ResumeRequest?` | `{ interruptId; result; payload?; status? }`，恢复中断时存在 |
| `input` | `Record<string, unknown>?` | `RUN_START` 的 input |
| `snapshot` | `AgentState` | 完整状态快照 |

`CancelRequest`：`{ type: 'cancel'; runId?; toolCallId?; reason? }`。
`ToolDefinition`：`{ name; description?; parameters?: Record<string, unknown> }`。
`ContextItem`：`{ description: string; value: string }`。

#### `BaseAdapter`

```ts
abstract class BaseAdapter implements AgentProtocolAdapter {
  abstract readonly name: string
  readonly capabilities: AdapterCapabilities          // 默认 { streaming: true }
  protected readonly events: Emitter<[AGXEvent]>
  protected connected: boolean
  get isConnected(): boolean
  connect(): Promise<void>                            // 置 connected = true
  disconnect(): Promise<void>                         // 置 connected = false
  abstract send(input: AdapterInput): Promise<void>
  subscribe(listener): () => void
  protected emit(event: AGXEventInit | AGXEvent): void  // 经 normalizeEvent 后广播
}
```

自定义适配器的完整示例见 [场景 1](#场景-1-自定义协议适配器)，更多细节见 [扩展指南](../technical/11-extending.md)。

#### `MockAdapter`

内存适配器，用于测试、演示和无后端原型。`capabilities = { streaming: true, resume: true, toolCancel: false }`。

```ts
new MockAdapter(options?: MockAdapterOptions)
```

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `handler` | `MockHandler` | — | 产生 run 的事件。没有 handler 时 `send` 立即 resolve（run 随即被补发 `RUN_FINISHED`） |
| `delay` | `number` | — | handler 返回（异步）可迭代对象时，每个事件之间的间隔（ms） |
| `connectDelay` | `number` | — | 模拟连接延迟 |
| `failConnect` | `boolean \| Error` | — | 让 `connect()` 失败 |

```ts
type MockHandler = (ctx: MockRunContext) =>
  void | Promise<void> | AsyncIterable<AGXEventInit> | Iterable<AGXEventInit>

interface MockRunContext {
  request: RunRequest
  signal: AbortSignal              // run 被取消时 abort
  emit(event: AGXEventInit): void  // runId 默认为 request.runId；abort 后忽略
  sleep(ms: number): Promise<void> // 可被取消打断（抛 AbortError，会被吞掉）
}
```

实例成员：`requests: AdapterInput[]`（全部请求记录）、`runRequests: RunRequest[]`、`lastRequest`、`setHandler(handler)`、`push(event)`（模拟 Agent 主动推送事件）。

```ts
const mock = new MockAdapter({
  delay: 30,
  *handler({ request }) {
    yield { type: 'MESSAGE_STARTED', payload: { messageId: `m_${request.runId}` } }
    yield { type: 'MESSAGE_CONTENT', payload: { messageId: `m_${request.runId}`, delta: 'hi' } }
    yield { type: 'MESSAGE_END', payload: { messageId: `m_${request.runId}` } }
  },
})
```

#### `abortableSleep(ms, signal?)`

```ts
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void>
```

可被 `AbortSignal` 打断的 sleep，打断时以 `name === 'AbortError'` 的错误 reject。写适配器时常用。

### 前端工具

#### `defineTool` 与 `ClientTool`

```ts
function defineTool<Args = any, Result = unknown>(tool: ClientTool<Args, Result>): ClientTool<Args, Result>
```

仅用于类型推导，原样返回。

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `name` | `string` | 必填 | 工具名，Agent 以此调用 |
| `description` | `string` | — | 发给 Agent 的描述 |
| `parameters` | `Record<string, unknown>` | — | 参数的 JSON Schema（发给 Agent；`render` 未给 schema 时也用作 UI schema） |
| `handler` | `(args: Args, ctx: ToolExecutionContext) => Result \| Promise<Result>` | — | 执行函数。省略时等待 `TOOL_RESULT` 命令（或 render 提交） |
| `requiresApproval` | `boolean \| (args) => boolean` | `false` | 执行前请求人工审批 |
| `approvalMessage` | `string \| (args) => string` | `` `Allow the agent to run "${name}"?` `` | 审批中断的 message |
| `render` | `ToolRenderSpec \| (args) => ToolRenderSpec` | — | 渲染生成式 UI 代替执行，提交值即为结果。优先于 `handler` |
| `followUp` | `boolean` | `true` | 有结果后是否自动续跑（同一 run 中只要有一个工具为 true 即续跑） |
| `timeout` | `number` | — | handler 超时（ms），超时得到 `TOOL_CALL_ERROR` |

```ts
interface ToolExecutionContext {
  toolCallId: string
  signal: AbortSignal            // 取消 / 重试 / 断开时 abort
  getState(): AgentState
  toolCall: ToolCallState
  reportProgress(progress: number | undefined, message?: string): void
}
interface ToolRenderSpec { type: string; schema?: unknown; props?: Record<string, unknown> }
```

行为要点：

- `reportProgress` 首次调用创建 id 为 `progress_${toolCallId}`、`type: 'tool-progress'` 的活动，之后更新它，执行结束时自动关闭；
- render 产生的 UI：id 为 `ui_${toolCallId}`，`props` 为工具参数与 `spec.props` 的合并，`schema` 依次取 `spec.schema`、参数里的 `schema` 字段、`tool.parameters`；
- handler 抛错 → `TOOL_CALL_ERROR`（code `TOOL_FAILED`），**不会**自动续跑，可用 `TOOL_RETRY` 重试。

完整示例见 [场景 2](#场景-2-前端工具-审批-生成式-ui)。

### 中间件

#### `AgentMiddleware`

```ts
interface AgentMiddleware {
  name?: string
  setup?(api: MiddlewareAPI): void | (() => void)      // 安装时调用一次，可返回 teardown
  onEvent?(event: AGXEvent, next: (event: AGXEvent) => void, api: MiddlewareAPI): void
  onCommand?(command: AGXCommand, next: (command: AGXCommand) => Promise<void>, api: MiddlewareAPI): void | Promise<void>
  onStateChange?(state: AgentState, prevState: AgentState, event: AGXEvent, api: MiddlewareAPI): void
  onError?(error: AGXError, api: MiddlewareAPI): void
  teardown?(): void
}
interface MiddlewareAPI {
  getState(): AgentState
  dispatch(command: AGXCommand): Promise<void>
  receive(event: AGXEventInit | AGXEvent): void
  getEventLog(): readonly AGXEvent[]
}
type MiddlewareFactory = (api: MiddlewareAPI) => AgentMiddleware
type MiddlewareInput = AgentMiddleware | MiddlewareFactory
```

- `onEvent` / `onCommand` 是洋葱模型：调用 `next(value)` 继续（可传入改写后的值），不调用则吞掉。数组中靠前的中间件在外层。
- `onStateChange` 仅在状态引用确实变化时调用，按安装顺序；其中抛出的异常只记录日志。
- `onError` 在 `ERROR`、`RUN_ERROR`、连接失败时调用。
- `onEvent` 中抛出的异常会被转换为 `MIDDLEWARE_ERROR`（不可恢复）错误事件。

#### 中间件工具函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `defineMiddleware` | `(mw: AgentMiddleware) => AgentMiddleware`；`(factory: MiddlewareFactory) => MiddlewareFactory` | 仅用于类型推导 |
| `resolveMiddleware` | `(input: MiddlewareInput, api) => AgentMiddleware` | 工厂则调用，对象则原样返回 |
| `composeEventChain` | `(mws, api, final: (e) => void) => (e) => void` | 组合 `onEvent` 链（Agent 内部使用，自建运行时可复用） |
| `composeCommandChain` | `(mws, api, final: (c) => Promise<void>) => (c) => Promise<void>` | 组合 `onCommand` 链 |

#### `loggingMiddleware(options?)`

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `logger` | `Pick<Console, 'log'> & Partial<Pick<Console, 'groupCollapsed' \| 'groupEnd'>>` | `console` | 输出目标 |
| `collapseDeltas` | `boolean` | `true` | 不打印 `MESSAGE_CONTENT` / `TOOL_CALL_ARGS` / `REASONING_CONTENT` |
| `filter` | `(event) => boolean` | — | 返回 false 的事件不打印 |
| `logCommands` | `boolean` | `true` | 打印命令 |
| `logState` | `boolean` | `false` | 以折叠分组同时打印事件和处理后的状态（需要 logger 支持 `groupCollapsed`/`groupEnd`） |

格式：`[agx] HH:mm:ss.SSS EVENT_TYPE (runId) payload`，命令为 `[agx] ⇢ COMMAND_TYPE`。

#### `persistenceMiddleware(options)`

把会话保存到存储，并在安装时异步恢复。

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `storage` | `PersistenceStorage` | 必填 | `getItem` / `setItem` / `removeItem?`，同步或异步均可（`localStorage` 可直接用） |
| `key` | `string \| (state) => string` | `` `agx:session:${session.id}` `` | 存储 key |
| `debounce` | `number` | `300` | 写入防抖（ms） |
| `serialize` | `(state) => unknown` | — | 保存前转换（如剔除大字段） |
| `deserialize` | `(data) => AgentState` | — | 恢复时转换 |
| `onRestore` | `(state) => void` | — | 恢复完成回调 |
| `version` | `number` | `1` | 数据版本，不一致的数据被忽略 |

行为：

- 存储格式为 `JSON.stringify({ v: version, state })`，`errors` 不会被保存；写入失败被静默忽略；
- 恢复时经 `sanitizeRestoredState` 处理后以 `SESSION_RESTORED` 派发——**恢复是异步的**，即使存储是同步的也会晚于构造函数；
- `destroy()` / 卸载时立即写入最后一次未落盘的状态。

#### `sanitizeRestoredState(state)`

```ts
function sanitizeRestoredState(state: AgentState): AgentState
```

让恢复的状态“安全”：`running` 的 run → `cancelled`；流式 / 待发送消息 → 用户消息 `completed`、其他 `cancelled`（推理收尾）；`pending`/`running` 工具 → `cancelled`；`running` 活动 → `cancelled`；`connection: 'disconnected'`、`status: 'idle'`、清除 `activeRunId`。自己实现持久化时也应调用它。

#### `createMemoryStorage()`

```ts
function createMemoryStorage(): PersistenceStorage & { data: Map<string, string> }
```

内存存储，用于测试与 SSR。

#### `metricsMiddleware({ onMetric })`

在状态变化时产出指标（回调中的异常被忽略）：

| `AgentMetric.type` | 字段 | 含义 |
|---|---|---|
| `run.duration` | `runId; value; status` | `RUN_STARTED` 到结束事件的耗时（ms） |
| `run.time_to_first_token` | `runId; value` | 首个文本 / 推理 / 工具调用的延迟 |
| `message.chars` | `messageId; runId?; value` | 消息结束时的文本字符数 |
| `tool.duration` | `toolCallId; name; value; status` | 工具调用进入终态时的耗时 |
| `interrupt.wait` | `interruptId; value` | 中断从创建到解决的等待时间 |
| `error` | `code; source` | 每个错误 |
| `command` | `command` | 每个命令的类型 |

#### `errorReportingMiddleware({ report, onlyFatal? })`

`report(error, state)` 在每个错误时调用；`onlyFatal: true`（默认 false）时只上报 `recoverable === false` 的错误。

#### `eventTransformMiddleware(transform)`

```ts
function eventTransformMiddleware(transform: (event: AGXEvent) => AGXEvent | null | undefined): AgentMiddleware
```

在 reducer 之前改写或丢弃事件（返回 `null` / `undefined` 即丢弃）。

中间件综合示例见 [场景 4](#场景-4-中间件-脱敏-审计-指标-自定义事件)。

### Store

#### `createStore(initial, scheduler?)`

```ts
function createStore<S>(initial: S, scheduler?: NotifyScheduler): Store<S>
type NotifyScheduler = 'sync' | 'microtask' | ((flush: () => void) => void)
interface Store<S> {
  getState(): S
  setState(next: S): void                          // Object.is 相同则忽略
  subscribe(listener: StateListener<S>): () => void
  flush(): void
}
type StateListener<S> = (state: S, prevState: S) => void
```

与框架无关的最小 store。非 sync 模式下多次 `setState` 合并为一次通知，`prevState` 是上次**通知时**的状态。

#### `subscribeSelector(store, selector, listener, equals?, options?)`

```ts
function subscribeSelector<S, T>(
  store: Pick<Store<S>, 'getState' | 'subscribe'>,
  selector: (state: S) => T,
  listener: (value: T, prev: T) => void,
  equals?: (a: T, b: T) => boolean,           // 默认 Object.is
  options?: { fireImmediately?: boolean },
): () => void
```

`Agent` 也满足 `store` 参数的形状。

```ts
import { createStore, subscribeSelector, shallowEqual } from '@agx-js/core'

const store = createStore({ count: 0, items: [] as string[] }, (flush) => setTimeout(flush, 16))
const off = subscribeSelector(
  store,
  (s) => ({ count: s.count, n: s.items.length }),
  (v) => console.log(v),
  shallowEqual, // 返回新对象的 selector 需要配合浅比较
)
store.setState({ ...store.getState(), count: 1 })
store.flush() // 立即通知，不等调度器
off()
```

### Selector

数组 selector 在底层集合未变化时返回**同一个数组引用**，可直接用于 `useSyncExternalStore`、Vue `shallowRef` 等基于引用相等的渲染器。

| Selector | 签名 | 说明 |
|---|---|---|
| `selectMessages` | `(state) => MessageState[]` | 全部消息（按顺序） |
| `selectRuns` | `(state) => RunState[]` | 全部 run |
| `selectToolCalls` | `(state) => ToolCallState[]` | 全部工具调用 |
| `selectActivities` | `(state) => ActivityState[]` | 全部活动 |
| `selectInterrupts` | `(state) => InterruptState[]` | 全部中断 |
| `selectUI` | `(state) => GenerativeUIState[]` | 全部生成式 UI |
| `selectVisibleMessages` | `(state, options?: VisibleMessageOptions) => MessageState[]` | 默认隐藏 `tool` / `system` 消息和 `metadata.hidden` 的消息；选项 `includeTool` / `includeSystem` / `includeHidden` |
| `selectPendingInterrupts` | `(state) => InterruptState[]` | `pending` 中断 |
| `selectActiveActivities` | `(state) => ActivityState[]` | `running` 活动 |
| `selectMessage` | `(state, id) => MessageState \| undefined` | |
| `selectToolCall` | `(state, id) => ToolCallState \| undefined` | |
| `selectActiveRun` | `(state) => RunState \| undefined` | `activeRunId` 对应的 run |
| `selectLastRun` | `(state) => RunState \| undefined` | 最后一个 run |
| `selectIsRunning` | `(state) => boolean` | `status === 'running'` |
| `selectIsBusy` | `(state) => boolean` | `running` / `waiting` / `connecting` |
| `selectLastError` | `(state) => AGXError \| undefined` | |
| `selectToolCallsForMessage` | `(state, messageId) => ToolCallState[]` | 消息中 `tool-call` 部件引用的调用（每次新数组） |
| `selectToolResultMessage` | `(state, toolCallId) => MessageState \| undefined` | 工具结果消息 |
| `selectUIForToolCall` | `(state, toolCallId) => GenerativeUIState \| undefined` | |
| `selectUIForInterrupt` | `(state, interruptId) => GenerativeUIState \| undefined` | |
| `selectInterruptForToolCall` | `(state, toolCallId) => InterruptState \| undefined` | 最近一个关联中断 |
| `getMessageText` | `(message?) => string` | 拼接所有 text 部件 |
| `getMessageReasoning` | `(message?) => ReasoningContent[]` | 推理部件 |
| `createFilteredSelector` | `<T>(base: (state) => T[], predicate: (item: T, state) => boolean) => (state) => T[]` | 记忆化过滤，结果元素不变时返回同一引用 |
| `buildSessionTree` | `(state) => SessionTree` | Session → Run 树 |

```ts
interface SessionTree { session: SessionState; runs: RunTreeNode[]; orphanMessages: MessageState[] }
interface RunTreeNode {
  run: RunState; messages: MessageState[]; toolCalls: ToolCallState[]
  activities: ActivityState[]; interrupts: InterruptState[]; children: RunTreeNode[]
}
```

`orphanMessages` 是不属于任何 run 的消息（如待发送的用户消息、快照历史）。

```ts
import {
  buildSessionTree,
  createFilteredSelector,
  createTestAgent,
  fixtures,
  selectToolCalls,
  selectVisibleMessages,
  type RunTreeNode,
} from '@agx-js/core'

const agent = createTestAgent()
agent.receive(fixtures.turn('r1', 'm1', 'hello'))

// 自定义记忆化过滤：输入数组引用不变时直接返回上次结果
const selectFailedTools = createFilteredSelector(selectToolCalls, (tc) => tc.status === 'error')
selectFailedTools(agent.getState()) === selectFailedTools(agent.getState()) // true

selectVisibleMessages(agent.getState(), { includeTool: true })

const tree = buildSessionTree(agent.getState())
const walk = (n: RunTreeNode, depth = 0): void => {
  console.log(' '.repeat(depth * 2) + n.run.id, n.run.status, n.messages.length)
  n.children.forEach((c) => walk(c, depth + 1))
}
tree.runs.forEach((n) => walk(n))
```

### Reducer

| 导出 | 签名 | 说明 |
|---|---|---|
| `Reducer` | `type Reducer = (state: AgentState, event: AGXEvent) => AgentState` | |
| `agentReducer` | `Reducer` | 内置 reducer：纯函数、结构共享；状态未变时返回原引用 |
| `deriveStatus` | `(state: AgentState) => AgentStatus` | 状态推导规则（见 [状态推导](#状态推导)） |
| `normalizeInterruptActions` | `(init: InterruptInit) => InterruptAction[]` | 规范化中断按钮 |
| `isApprovalResult` | `(result: unknown) => boolean \| undefined` | 解释审批结果 |
| `stringifyResult` | `(result: unknown) => string` | 工具结果转文本（字符串原样，`undefined` 为空串，其余 `JSON.stringify`） |

`normalizeInterruptActions` 规则：字符串 action 转为 `{ id, label, variant }`，`approve`/`reject`/`submit`/`cancel`/`confirm`/`yes`/`no` 有内置英文标签，其余首字母大写；`approve`/`submit`/`confirm`/`yes` 为 `primary`，`reject` 为 `danger`。未提供 actions 时按 type 给默认：`approval` → Reject + Approve；`input`/`form` → Cancel + Submit；其它 → Continue。

`isApprovalResult` 规则：`true`、`'approve'`、`'approved'`、`'yes'`、`'confirm'` → `true`；`false`、`'reject'`、`'rejected'`、`'no'`、`'cancel'` → `false`；对象依次看 `approved`（boolean）、`action`、`decision` 字段；其它 → `undefined`（对前端审批中断视为批准）。

```ts
import { agentReducer, createInitialState, type Reducer } from '@agx-js/core'

// 纯函数用法：不需要 Agent 实例
const s0 = createInitialState({ sessionId: 's1' })
const s1 = agentReducer(s0, { type: 'STATE_SNAPSHOT', payload: { state: { n: 1 } }, timestamp: Date.now(), source: 'agent' })
```

内部实现见 [事件与 Reducer](../technical/03-events-and-reducer.md)。

### 回放 (Replay)

| 函数 | 签名 | 说明 |
|---|---|---|
| `replayEvents` | `(events: readonly (AGXEvent \| AGXEventInit)[], options?: ReplayOptions) => AgentState` | 把事件日志折叠成状态 |
| `createReplayer` | `(events, options?: ReplayOptions & { checkpointEvery?: number }) => Replayer` | 可单步 / 跳转 / 播放的回放器，每 `checkpointEvery`（默认 50）个事件存一个检查点加速 seek |
| `serializeEventLog` | `(events: readonly AGXEvent[]) => string` | 序列化事件日志（剥离错误的 `cause`） |
| `parseEventLog` | `(json: string) => AGXEvent[]` | 反序列化，非数组时抛错 |

`ReplayOptions`：`initialState?: AgentState`（默认根据首个事件的 sessionId 创建，`'replay'` 兜底）、`reducer?: Reducer`（默认 `agentReducer`；使用了自定义 reducer 的 Agent 回放时应传入同一个）。

```ts
interface Replayer {
  readonly events: readonly AGXEvent[]
  readonly position: number       // 已应用的事件数（0 = 初始状态）
  readonly state: AgentState
  readonly playing: boolean
  step(): AgentState
  back(): AgentState
  seek(position: number): AgentState
  reset(): AgentState             // 同时暂停
  play(options?: { speed?: number; maxDelay?: number }): Promise<void>  // 默认 speed 1，maxDelay 1000ms
  pause(): void
  subscribe(listener: (state: AgentState, position: number) => void): () => void
}
```

回放只经过 reducer，**不会**触发副作用（不执行前端工具、不发请求）。示例见 [场景 6](#场景-6-事件日志导出与时间旅行)。

### 测试工具

#### `createTestAgent(options?)`

```ts
function createTestAgent(
  options?: Omit<CreateAgentOptions, 'adapter'> & { handler?: MockHandler; connected?: boolean },
): TestAgent
interface TestAgent extends Agent { readonly mock: MockAdapter }
```

创建一个以 `MockAdapter` 为适配器的 Agent：`sessionId` 默认 `'test-session'`；`connected` 默认 `true`（立即派发 `CONNECTION_CHANGED(connected)`，状态为 `idle`）。通过 `agent.mock.requests` / `runRequests` 断言发给后端的请求。

#### `fixtures`

事件构造器，每个都返回 `AGXEventInit[]`，可直接传给 `agent.receive()` 或在 MockAdapter handler 中逐个 `emit`。

| 构造器 | 产生的事件 |
|---|---|
| `runStarted(runId, { parentRunId? })` | `RUN_STARTED` |
| `runFinished(runId, result?)` | `RUN_FINISHED` |
| `runError(runId, message, recoverable = true)` | `RUN_ERROR`（code `AGENT_ERROR`） |
| `text(messageId, text, { chunkSize = 8, runId? })` | `MESSAGE_STARTED` + 若干 `MESSAGE_CONTENT` + `MESSAGE_END` |
| `reasoning(reasoningId, text, { messageId?, chunkSize = 12, title? })` | `REASONING_STARTED` / `CONTENT` / `END` |
| `toolCall(toolCallId, name, args, { messageId?, result?, chunkSize = 16 })` | `TOOL_CALL_STARTED` + `TOOL_CALL_ARGS` + `TOOL_CALL_END`，options 中**有** `result` 键时再加 `TOOL_CALL_RESULT` |
| `toolResult(toolCallId, result)` | `TOOL_CALL_RESULT` |
| `interrupt(init: InterruptInit)` | `INTERRUPT_REQUESTED` |
| `ui(init: UIInit)` | `UI_RENDER` |
| `step(name, run = () => [])` | `STEP_STARTED` + `run()` 的事件 + `STEP_FINISHED` |
| `activity(activityId, activityType, updates, { title? })` | `ACTIVITY_STARTED` + 每个 update 一个 `ACTIVITY_UPDATED` + `ACTIVITY_END` |
| `turn(runId, messageId, text)` | 完整一轮：`runStarted` + `text` + `runFinished` |

#### `echoHandler(options?)`

```ts
function echoHandler(options?: { prefix?: string; delay?: number; chunkSize?: number }): MockHandler
```

回显最后一条用户消息，`prefix` 默认 `'Echo: '`，`chunkSize` 默认 4，消息 id 为 `msg_${runId}`。

完整测试示例见 [场景 7](#场景-7-用-createtestagent-与-fixtures-写单元测试)。更多内容见 [DevTools、Replay 与测试](../technical/09-devtools-replay-testing.md)。

### 错误

```ts
interface AGXError {
  id: string
  code: string                 // 通常为 ErrorCodes 中的值
  message: string
  source: AGXErrorSource       // 'protocol' | 'agent' | 'tool' | 'network' | 'ui'
  recoverable: boolean         // UI 可据此显示“重试”
  runId?: string
  toolCallId?: string
  timestamp: number
  cause?: unknown
}
```

`ErrorCodes`：

| 键 | 值 | 典型来源 |
|---|---|---|
| `NETWORK` | `NETWORK_ERROR` | 连接失败、适配器 `send` reject |
| `HTTP` | `HTTP_ERROR` | 适配器自定义 |
| `TIMEOUT` | `TIMEOUT` | 适配器自定义 |
| `ABORTED` | `ABORTED` | `AbortError` 经 `toAGXError` 转换 |
| `PROTOCOL` | `PROTOCOL_ERROR` | JSON Patch 应用失败 |
| `PARSE` | `PARSE_ERROR` | 适配器自定义 |
| `AGENT` | `AGENT_ERROR` | `fixtures.runError` |
| `RUN_FAILED` | `RUN_FAILED` | 适配器自定义 |
| `TOOL_FAILED` | `TOOL_FAILED` | 前端工具 handler 抛错 / 超时 |
| `TOOL_NOT_FOUND` | `TOOL_NOT_FOUND` | 标记为 client 但未注册的工具 |
| `NOT_CONNECTED` | `NOT_CONNECTED` | 无适配器，或 `autoConnect: false` 且未连接 |
| `INVALID_COMMAND` | `INVALID_COMMAND` | 命令处理抛异常 |
| `MIDDLEWARE` | `MIDDLEWARE_ERROR` | `onEvent` 链抛异常 |
| `UNKNOWN` | `UNKNOWN_ERROR` | 默认 |

| 函数 / 类 | 签名 | 说明 |
|---|---|---|
| `createAGXError` | `(init: AGXErrorInit) => AGXError` | 默认 `code: UNKNOWN_ERROR`、`source: 'agent'`、`recoverable: true` |
| `toAGXError` | `(value: unknown, defaults?) => AGXError` | 任意值 → AGXError。已是 AGXError 原样返回；`AGXException` 取 `.error`；`AbortError` → `ABORTED`；其它用 `defaults` 填充 |
| `isAGXError` | `(value: unknown) => value is AGXError` | 结构判断 |
| `AGXException` | `class extends Error { readonly error: AGXError; constructor(error: AGXError \| AGXErrorInit) }` | 可抛出的包装 |

`AGXErrorInit`：`{ message; code?; source?; recoverable?; runId?; toolCallId?; cause?; timestamp? }`。

```ts
import { AGXException, ErrorCodes, createAGXError, isAGXError, toAGXError } from '@agx-js/core'

const e1 = createAGXError({ code: ErrorCodes.TIMEOUT, message: '请求超时', source: 'network' })
const e2 = toAGXError(new Error('boom'), { code: ErrorCodes.TOOL_FAILED, source: 'tool' })
isAGXError(e2) // true

try {
  throw new AGXException({ code: ErrorCodes.HTTP, message: 'HTTP 502', source: 'network', recoverable: true })
} catch (e) {
  const err = toAGXError(e) // 直接取出 e.error，字段不变
  console.log(err.code, err.recoverable, e1.id)
}
```

### 数据模型类型

以下类型均从包入口导出，字段定义见源码 `packages/core/src/state.ts` 与 [状态模型](../technical/02-state-model.md)。

| 类型 | 要点 |
|---|---|
| `AgentState` | 见 [AgentState 结构](#agentstate-结构) |
| `AgentStatus` | `'initializing' \| 'connecting' \| 'idle' \| 'running' \| 'waiting' \| 'completed' \| 'error' \| 'disconnected'` |
| `ConnectionStatus` | `'disconnected' \| 'connecting' \| 'connected' \| 'error'` |
| `SessionState` | `id; threadId; title?; status: 'idle' \| 'running' \| 'completed' \| 'error'; createdAt; updatedAt; metadata?` |
| `RunState` / `RunStatus` / `StepState` | `RunStatus = 'running' \| 'waiting' \| 'completed' \| 'error' \| 'cancelled'`；run 含 `messageIds`、`toolCallIds`、`activityIds`、`interruptIds`、`steps`、`input`、`result`、`error`、`metadata` |
| `MessageState` / `MessageRole` / `MessageStatus` | role：`user \| assistant \| system \| tool`；status：`pending \| streaming \| completed \| error \| cancelled` |
| `MessageContent` | `TextContent \| ReasoningContent \| ToolCallContent \| ImageContent \| FileContent \| UIContent \| ActivityContent \| DataContent` |
| `ToolCallState` / `ToolCallStatus` | status：`pending \| running \| completed \| error \| interrupted \| cancelled`；`arguments`（解析后）与 `argumentsText`（原文）；`origin`、`approval`、`attempts` |
| `ActivityState` / `ActivityStatus` | `type` 为自由字符串（`search`、`plan`、`tool-progress`…）；`progress` 0..1，undefined 表示不确定 |
| `InterruptState` / `InterruptType` / `InterruptAction` | type：`approval \| input \| form \| choice` 或任意字符串；`actions`、`schema`、`payload`、`origin`、`status: pending \| resolved \| cancelled` |
| `GenerativeUIState` | `type`、`schema`、`props`、`value`、`status: active \| submitted \| cancelled`，可绑定 `toolCallId` / `interruptId` |
| `EntityOrder` | 各集合的 id 顺序数组 |

#### `createInitialState(init)`

```ts
function createInitialState(init: {
  sessionId: string
  threadId?: string                    // 默认 sessionId
  metadata?: Record<string, unknown>
  sharedState?: unknown                // 默认 {}
  now?: number                         // 默认 Date.now()
}): AgentState
```

初始 `status` 为 `'initializing'`，`connection` 为 `'disconnected'`。

### 工具函数

| 函数 / 类 | 签名 | 说明 |
|---|---|---|
| `generateId` | `(prefix = 'agx') => string` | `${prefix}_` + 随机串；优先使用 `crypto.randomUUID` |
| `Emitter<T extends unknown[]>` | `on(listener) => off`、`emit(...args)`、`clear()`、`size` | 极简监听器集合；emit 过程中新增的监听器本轮不触发，移除的会被跳过 |
| `shallowEqual` | `(a, b) => boolean` | 一层浅比较（对象 / 数组） |
| `deepEqual` | `(a, b) => boolean` | 递归深比较（纯数据） |
| `parsePartialJson` | `(text: string) => unknown` | 容错解析不完整 JSON（流式工具参数），不完整的键、字面量、悬空数字会被丢弃；无法解析返回 `undefined` |
| `safeJsonParse` | `(text: string) => unknown` | 严格解析，失败返回原字符串 |
| `applyPatch` | `<T>(doc: T, ops: readonly JsonPatchOperation[]) => T` | 不可变 RFC 6902 JSON Patch，原子地应用，失败抛 `JsonPatchError` |
| `applyPatchOperation` | `(doc: unknown, op: JsonPatchOperation) => unknown` | 应用单个操作 |
| `createPatch` | `(a: unknown, b: unknown, base?: string) => JsonPatchOperation[]` | 生成把 a 变为 b 的补丁（正确但不保证最小） |
| `getByPointer` | `(doc: unknown, pointer: string \| string[]) => unknown` | 按 JSON Pointer 取值 |
| `parsePointer` | `(pointer: string) => string[]` | 解析 JSON Pointer（处理 `~0` / `~1`） |
| `JsonPatchError` | `class extends Error { operation?: JsonPatchOperation }` | |
| `JsonPatchOperation` | `add \| remove \| replace \| move \| copy \| test` | |

```ts
import {
  applyPatch,
  createPatch,
  deepEqual,
  Emitter,
  generateId,
  getByPointer,
  parsePartialJson,
  parsePointer,
  safeJsonParse,
} from '@agx-js/core'

parsePartialJson('{"query": "agent exp') // → { query: 'agent exp' }
parsePartialJson('[1, 2, tr')            // → [1, 2]
safeJsonParse('not json')                // → 'not json'

const doc = { user: { name: 'Ada', tags: ['a'] } }
const next = applyPatch(doc, [
  { op: 'replace', path: '/user/name', value: 'Bob' },
  { op: 'add', path: '/user/tags/-', value: 'b' },
])
// doc 未被修改；未触及的分支保持原引用
createPatch(doc, next)            // → [{ op:'replace', path:'/user/name', ... }, { op:'add', path:'/user/tags/1', ... }]
getByPointer(next, '/user/tags/1') // → 'b'
parsePointer('/a~1b/c')            // → ['a/b', 'c']
deepEqual(next, structuredClone(next)) // → true

generateId('msg') // → 'msg_3f9c…'

const bus = new Emitter<[string, number]>()
const off = bus.on((name, n) => console.log(name, n))
bus.emit('tick', 1)
off()
```

算法细节见 [基础算法](../technical/10-algorithms.md)。

## 场景示例

以下示例都经过 TypeScript 严格模式类型检查并实际运行（Node 22 + vitest）。在示例中用 `createTestAgent` / `MockAdapter` 代替真实后端，换成真实适配器时业务代码无需修改。

### 场景 1: 自定义协议适配器

后端返回 NDJSON 流。要点：继承 `BaseAdapter`，用 `this.emit()` 发出 AGX 事件，事件带上 `request.runId`，处理 `cancel` 请求，让 `send` 在流结束时 resolve。

```ts
import {
  BaseAdapter,
  ErrorCodes,
  createAGXError,
  createAgent,
  type AdapterCapabilities,
  type AdapterInput,
  type AGXEventInit,
} from '@agx-js/core'

/**
 * 自定义协议适配器：后端以 NDJSON 流返回事件，每行一个
 * { kind: 'text' | 'tool' | 'done', ... } 对象。
 */
class NdjsonAdapter extends BaseAdapter {
  readonly name = 'ndjson'
  override readonly capabilities: AdapterCapabilities = { streaming: true, resume: true }
  private readonly controllers = new Map<string, AbortController>()

  constructor(private readonly url: string) {
    super()
  }

  async send(input: AdapterInput): Promise<void> {
    if (input.type === 'cancel') {
      // 取消：中止对应 run 的 fetch
      if (input.runId) this.controllers.get(input.runId)?.abort()
      else this.controllers.forEach((c) => c.abort())
      return
    }
    const controller = new AbortController()
    this.controllers.set(input.runId, controller)
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          threadId: input.threadId,
          runId: input.runId,
          messages: input.messages,
          tools: input.tools,
          state: input.state,
          resume: input.resume,
        }),
        signal: controller.signal,
      })
      if (!res.ok || !res.body) {
        // 抛出的错误会被 Agent 转成 RUN_ERROR（AbortError 则转成 RUN_CANCELLED）
        throw createAGXError({ code: ErrorCodes.HTTP, message: `HTTP ${res.status}`, source: 'network' })
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += value
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (line) for (const e of this.translate(JSON.parse(line), input.runId)) this.emit(e)
        }
      }
      // 流正常结束时直接 return：若 run 仍为 running，Agent 会自动补发 RUN_FINISHED
    } finally {
      this.controllers.delete(input.runId)
    }
  }

  /** 协议事件 → AGX 事件。注意：属于该 run 的事件必须带上 request.runId */
  private translate(raw: any, runId: string): AGXEventInit[] {
    switch (raw.kind) {
      case 'text':
        return [{ type: 'MESSAGE_CONTENT', runId, payload: { messageId: raw.id, delta: raw.delta } }]
      case 'tool':
        return [
          { type: 'TOOL_CALL_STARTED', runId, payload: { toolCallId: raw.id, name: raw.name } },
          { type: 'TOOL_CALL_END', runId, payload: { toolCallId: raw.id, arguments: raw.args } },
        ]
      case 'done':
        return [{ type: 'RUN_FINISHED', runId, payload: { runId, result: raw.result } }]
      default:
        return [{ type: 'RAW', runId, payload: { event: raw, source: 'ndjson' } }]
    }
  }
}

export const agent = createAgent({ adapter: new NdjsonAdapter('/api/agent') })
```

### 场景 2: 前端工具 + 审批 + 生成式 UI

```ts
import { createTestAgent, defineTool, fixtures, getMessageText, selectPendingInterrupts, selectUI } from '@agx-js/core'

// ① 普通前端工具：自动执行，执行完自动续跑（followUp 默认 true）
const getWeather = defineTool<{ city: string }, { city: string; temp: number }>({
  name: 'get_weather',
  description: '查询城市天气',
  parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  timeout: 5000,
  handler: async ({ city }, ctx) => {
    ctx.reportProgress(0.5, `查询 ${city}…`) // 会生成一个 type='tool-progress' 的 activity
    return { city, temp: 21 }
  },
})

// ② 需要人工审批的工具：执行前产生 origin='client' 的 approval 中断
const deleteFile = defineTool<{ path: string }>({
  name: 'delete_file',
  requiresApproval: (args) => args.path.startsWith('/'),
  approvalMessage: (args) => `确定删除 ${args.path} 吗？`,
  handler: async ({ path }) => ({ deleted: path }),
})

// ③ 渲染型工具：不执行 handler，而是渲染生成式 UI，用户提交的值就是工具结果
const askUser = defineTool({
  name: 'ask_user',
  render: (args: { question: string }) => ({ type: 'form', props: { title: args.question } }),
})

// 用 createTestAgent + 模拟后端演示完整流程
const agent = createTestAgent({
  tools: [getWeather, deleteFile, askUser],
  handler: async ({ request, emit }) => {
    // 续跑请求里会带上 role='tool' 的结果消息
    const toolMsgs = request.messages.filter((m) => m.role === 'tool')
    if (toolMsgs.length === 0) {
      for (const e of fixtures.toolCall('t_weather', 'get_weather', { city: '上海' })) emit(e)
      for (const e of fixtures.toolCall('t_rm', 'delete_file', { path: '/tmp/report.pdf' })) emit(e)
      for (const e of fixtures.toolCall('t_ask', 'ask_user', { question: '你的名字？' })) emit(e)
      return
    }
    for (const e of fixtures.text(`final_${request.runId}`, `收到 ${toolMsgs.length} 个工具结果`)) emit(e)
  },
})

await agent.sendMessage('开始')
let s = agent.getState()
console.log(s.status) // waiting —— 有待审批中断和待提交的 UI
console.log(s.toolCalls.t_weather?.status, s.toolCalls.t_weather?.result) // completed { city: '上海', temp: 21 }

// 审批：TOOL_APPROVE / TOOL_REJECT 会自动找到该工具对应的待处理中断
const [approval] = selectPendingInterrupts(s)
console.log(approval?.message) // 确定删除 /tmp/report.pdf 吗？
await agent.dispatch({ type: 'TOOL_APPROVE', toolCallId: 't_rm' })

// 提交生成式 UI（ui id 为 `ui_${toolCallId}`）
const form = selectUI(agent.getState()).find((u) => u.toolCallId === 't_ask')!
await agent.dispatch({ type: 'UI_SUBMIT', uiId: form.id, value: { name: 'Ada' } })

// 三个工具都有结果后，Agent 以 parentRunId 自动发起续跑
s = await agent.waitForIdle()
const lastRun = s.runs[s.order.runs.at(-1)!]!
console.log(lastRun.parentRunId === s.order.runs[0]) // true
console.log(getMessageText(s.messages[lastRun.messageIds.at(-1)!])) // 收到 3 个工具结果
agent.destroy()
```

输出：

```
waiting
completed { city: '上海', temp: 21 }
确定删除 /tmp/report.pdf 吗？
true
收到 3 个工具结果
```

### 场景 3: 后端发起的人机协同中断 (HITL)

`origin: 'agent'` 的中断被解决后，Agent 会以 `resume` 发起新 run，由后端从中断点继续（AG-UI 适配器会把它翻译成对应的 resume 请求）。

```ts
import { commands, createTestAgent, fixtures, getMessageText, selectPendingInterrupts } from '@agx-js/core'

// 后端（这里用 MockAdapter 模拟）在执行危险操作前请求人工确认
const agent = createTestAgent({
  handler: async ({ request, emit }) => {
    if (request.resume) {
      // 恢复请求：request.resume = { interruptId, result, payload }
      const ok = request.resume.result === 'approve'
      for (const e of fixtures.text(`m_${request.runId}`, ok ? '已执行转账' : '已取消转账')) emit(e)
      return
    }
    for (const e of fixtures.interrupt({
      id: 'confirm_transfer',
      type: 'approval',
      title: '转账确认',
      message: '向 Bob 转账 ¥500？',
      actions: ['approve', 'reject'], // 字符串会被规范化为 { id, label, variant }
      payload: { amount: 500, to: 'Bob' },
    })) emit(e)
  },
})

await agent.sendMessage('给 Bob 转 500')
const s = agent.getState()
console.log(s.status) // waiting
const [pending] = selectPendingInterrupts(s)
console.log(pending?.actions)
// [ { id: 'approve', label: 'Approve', variant: 'primary' }, { id: 'reject', label: 'Reject', variant: 'danger' } ]

// 用户点击“Approve”：origin='agent' 的中断被解决后，会以 resume 发起一个新 run
await agent.dispatch(commands.resolveInterrupt(pending!.id, 'approve'))
const after = agent.getState()
const resumeReq = agent.mock.runRequests[1]!
console.log(resumeReq.resume) // { interruptId: 'confirm_transfer', result: 'approve', payload: { amount: 500, to: 'Bob' } }
console.log(resumeReq.parentRunId === after.order.runs[0]) // true
console.log(getMessageText(after.messages[`m_${resumeReq.runId}`])) // 已执行转账
agent.destroy()
```

### 场景 4: 中间件 (脱敏 / 审计 / 指标 / 自定义事件)

```ts
import {
  createTestAgent,
  defineMiddleware,
  errorReportingMiddleware,
  eventTransformMiddleware,
  fixtures,
  getMessageText,
  isEventType,
  loggingMiddleware,
  metricsMiddleware,
  type AgentMetric,
  type Reducer,
} from '@agx-js/core'

// 1) 自定义中间件（工厂形式，可拿到 api）：审计命令 + 拦截危险命令
const audit = defineMiddleware((api) => ({
  name: 'audit',
  onCommand(command, next) {
    if (command.type === 'SESSION_RESET' && api.getState().status === 'running') {
      console.warn('运行中禁止重置会话') // 不调用 next → 命令被吞掉
      return
    }
    return next(command)
  },
  onStateChange(state, prev, event) {
    if (state.status !== prev.status) console.log(`[audit] ${event.type}: ${prev.status} → ${state.status}`)
  },
}))

// 2) 脱敏：MESSAGE_CONTENT 的 delta 是任意切分的片段，号码可能被拆开，
//    所以在 MESSAGE_END 时对整条消息做替换（api.receive 可重入，会排队处理）
const redact = defineMiddleware((api) => ({
  name: 'redact',
  onEvent(event, next) {
    next(event)
    if (!isEventType(event, 'MESSAGE_END')) return
    const m = api.getState().messages[event.payload.messageId]
    if (!m) return
    const content = m.content.map((p) => (p.type === 'text' ? { ...p, text: p.text.replace(/\d{11}/g, '***') } : p))
    api.receive({ type: 'MESSAGE_UPDATED', source: 'system', payload: { messageId: m.id, content } })
  },
}))

// 3) 丢弃不关心的事件（返回 null / undefined 即丢弃）
const dropRaw = eventTransformMiddleware((event) => (event.type === 'RAW' ? null : event))

// 4) 通过 reducer 扩展处理 CUSTOM 事件，写进 sharedState
const withCustom = (base: Reducer): Reducer => (state, event) => {
  if (event.type === 'CUSTOM' && event.payload.name === 'progress') {
    return base(state, { ...event, type: 'STATE_SNAPSHOT', payload: { state: { progress: event.payload.value } } })
  }
  return base(state, event)
}

const metrics: AgentMetric[] = []
const agent = createTestAgent({
  reducer: withCustom,
  middleware: [
    audit,
    redact,
    dropRaw,
    loggingMiddleware({ logCommands: false }),
    metricsMiddleware({ onMetric: (m) => metrics.push(m) }),
    errorReportingMiddleware({ report: (err) => console.error('上报', err.code, err.message), onlyFatal: true }),
  ],
})

agent.receive(fixtures.turn('r1', 'm1', '我的手机号是13800138000'))
agent.receive({ type: 'CUSTOM', payload: { name: 'progress', value: 0.6 } })

console.log(getMessageText(agent.getState().messages.m1)) // 我的手机号是***
console.log(agent.getState().sharedState) // { progress: 0.6 }
console.log(metrics.map((m) => m.type)) // [ 'run.time_to_first_token', 'message.chars', 'run.duration' ]

// 运行期动态安装 / 卸载
const off = agent.use({ name: 'tmp', onEvent: (e, next) => next(e) })
off()
agent.destroy()
```

### 场景 5: 会话持久化

```ts
import {
  createTestAgent,
  createMemoryStorage,
  fixtures,
  getMessageText,
  persistenceMiddleware,
  type AgentState,
  type PersistenceStorage,
} from '@agx-js/core'

// 浏览器里直接传 localStorage（同步）；这里用内存存储演示。也支持异步存储（IndexedDB 封装等）
const storage: PersistenceStorage = createMemoryStorage()

const persist = () =>
  persistenceMiddleware({
    storage,
    key: (s) => `chat:${s.session.id}`, // 默认 `agx:session:${sessionId}`
    debounce: 100,
    version: 2, // 版本不一致的旧数据会被忽略
    // 保存前瘦身：去掉体积大的工具结果
    serialize: (s): AgentState => ({
      ...s,
      toolCalls: Object.fromEntries(
        Object.entries(s.toolCalls).map(([id, tc]) => [id, { ...tc, result: undefined }]),
      ),
    }),
    onRestore: (s) => console.log('恢复了', s.order.messages.length, '条消息'),
  })

// 第一次打开页面：sessionId 必须固定，才能用同一个 key 读回来
const a = createTestAgent({ sessionId: 'conv-42', middleware: [persist()] })
a.receive(fixtures.turn('r1', 'm1', '上次的回答'))
await new Promise((r) => setTimeout(r, 150)) // 等待防抖写入
a.destroy() // destroy 时也会把最后一次状态立即写入

// “刷新页面”之后：恢复是异步的（setup 中读取存储后派发 SESSION_RESTORED）
const b = createTestAgent({ sessionId: 'conv-42', middleware: [persist()] })
await b.waitFor((s) => s.order.messages.length > 0, 1000)
console.log(getMessageText(b.getState().messages.m1)) // 上次的回答
b.destroy()
```

### 场景 6: 事件日志导出与时间旅行

```ts
import {
  createReplayer,
  createTestAgent,
  echoHandler,
  getMessageText,
  parseEventLog,
  replayEvents,
  selectMessages,
  serializeEventLog,
} from '@agx-js/core'

const agent = createTestAgent({ handler: echoHandler({ prefix: '回声：' }) })
await agent.sendMessage('第一句')
await agent.sendMessage('第二句')

// 1) 导出事件日志（例如附在 bug 报告里）；错误对象的 cause 会被剥离
const json = serializeEventLog(agent.getEventLog())

// 2) 在任何地方（另一个页面、Node 脚本、单元测试）还原
const events = parseEventLog(json)
const finalState = replayEvents(events)
console.log(selectMessages(finalState).map(getMessageText))
// [ '第一句', '回声：第一句', '第二句', '回声：第二句' ]

// 3) 时间旅行：逐步 / 跳转 / 按原始节奏播放
const replayer = createReplayer(events, { checkpointEvery: 20 })
const off = replayer.subscribe((state, pos) => {
  if (pos === events.length) console.log('播放完毕，消息数', state.order.messages.length)
})
replayer.step() // 应用第 1 个事件
replayer.seek(Math.floor(events.length / 2))
console.log(replayer.position, replayer.state.status)
replayer.reset()
await replayer.play({ speed: 10, maxDelay: 50 })
off()
agent.destroy()
```

### 场景 7: 用 createTestAgent 与 fixtures 写单元测试

```ts
import { describe, expect, it } from 'vitest'
import { createTestAgent, fixtures, getMessageText, selectActiveActivities } from '@agx-js/core'

describe('我的 Agent UI 逻辑', () => {
  it('不经过网络，直接把事件喂给 reducer', () => {
    const agent = createTestAgent()
    agent.receive([
      ...fixtures.runStarted('r1'),
      ...fixtures.reasoning('think1', '先想一想'),
      ...fixtures.text('m1', '答案是 42', { runId: 'r1', chunkSize: 2 }),
      ...fixtures.activity('a1', 'search', [{ progress: 0.5, content: { query: 'agx' } }]),
      ...fixtures.toolCall('t1', 'search', { q: 'agx' }, { result: { hits: 3 } }),
      ...fixtures.runFinished('r1'),
    ])
    const s = agent.getState()
    expect(s.status).toBe('completed')
    expect(getMessageText(s.messages.m1)).toBe('答案是 42')
    // 先出现的“推理占位消息”会被并入随后开始的 m1
    expect(s.messages.m1!.content[0]).toMatchObject({ type: 'reasoning', text: '先想一想', status: 'completed' })
    expect(s.toolCalls.t1).toMatchObject({ status: 'completed', result: { hits: 3 } })
    expect(selectActiveActivities(s)).toHaveLength(0)
  })

  it('用 handler 模拟后端，并断言发给后端的请求', async () => {
    const agent = createTestAgent({
      sharedState: { lang: 'zh' },
      context: [{ description: '当前页面', value: '/orders' }],
      handler: async ({ request, emit }) => {
        for (const e of fixtures.text('m1', `共 ${request.messages.length} 条消息`)) emit(e)
      },
    })
    await agent.sendMessage('hi')
    const req = agent.mock.runRequests[0]!
    expect(req.state).toEqual({ lang: 'zh' })
    expect(req.context).toEqual([{ description: '当前页面', value: '/orders' }])
    expect(getMessageText(agent.getState().messages.m1)).toBe('共 1 条消息')
  })

  it('run 出错后 retry 会复用用户消息', async () => {
    let n = 0
    const agent = createTestAgent({
      handler: async ({ emit }) => {
        if (++n === 1) throw new Error('HTTP 500')
        for (const e of fixtures.text('ok', '好了')) emit(e)
      },
    })
    await agent.sendMessage('hello')
    expect(agent.getState().status).toBe('error')
    expect(agent.getState().errors[0]!.message).toBe('HTTP 500')
    await agent.retry()
    expect(agent.getState().status).toBe('completed')
    expect(agent.getState().order.runs).toHaveLength(1) // 失败的 run 被 RUN_DISCARDED 移除
  })
})
```

### 场景 8: 取消运行与共享状态

```ts
import { commands, createPatch, createTestAgent, selectIsBusy } from '@agx-js/core'

interface Todo { id: number; title: string; done: boolean }
interface Shared { todos: Todo[] }

const agent = createTestAgent({
  sharedState: { todos: [] } satisfies Shared,
  handler: async ({ request, emit, sleep }) => {
    // 后端读取前端共享状态，并用 STATE_DELTA（JSON Patch）增量回写
    const shared = request.state as Shared
    emit({ type: 'STATE_DELTA', payload: { patch: [{ op: 'add', path: '/todos/-', value: { id: shared.todos.length + 1, title: '写文档', done: false } }] } })
    emit({ type: 'MESSAGE_STARTED', payload: { messageId: `m_${request.runId}` } })
    for (let i = 0; i < 100; i++) {
      await sleep(50) // sleep 可被取消打断
      emit({ type: 'MESSAGE_CONTENT', payload: { messageId: `m_${request.runId}`, delta: '…' } })
    }
  },
})

// 监听共享状态变化（只在引用变化时触发）
agent.select(
  (s) => s.sharedState as Shared,
  (next) => console.log('todos:', next.todos.map((t) => t.title)),
)

const running = agent.sendMessage('帮我加一个待办')
await agent.waitFor((s) => selectIsBusy(s) && Object.keys(s.messages).length > 1)
await agent.dispatch(commands.cancelRun(undefined, '用户点击停止'))
await running
const s = agent.getState()
console.log(s.runs[s.order.runs[0]!]!.status, s.status) // cancelled idle

// 前端修改共享状态：整体替换或 JSON Patch，二者都会随下一次 run 发送给后端
const prev = s.sharedState as Shared
const next: Shared = { todos: prev.todos.map((t) => ({ ...t, done: true })) }
await agent.dispatch(commands.patchState(createPatch(prev, next)))
console.log((agent.getState().sharedState as Shared).todos[0]?.done) // true

agent.destroy()
```

## 注意事项 / FAQ

**`dispatch` 为什么不抛错？** 设计如此：命令失败统一变成 `state.errors` 中的 AGXError 并触发 `onError`/中间件 `onError`。要感知失败，请订阅状态或 `onError`。例外是直接调用 `agent.connect()`，它会 reject。

**`autoConnect: false` 时发送消息会怎样？** 用户消息已以 `pending` 状态加入列表，但 run 不会启动，并产生 `NOT_CONNECTED` 错误。这条 `pending` 消息会被下一个 run 收养。

**事件必须带 `runId` 吗？** 适配器应为属于某个 run 的事件带上 `runId`。缺省时 reducer 使用 `activeRunId`，在并发 run 或 run 结束后到达的事件上可能挂错 run。`MockRunContext.emit` 会自动补上。

**流式 delta 不是完整词句。** `MESSAGE_CONTENT` / `TOOL_CALL_ARGS` 的 delta 可以在任意位置被切开（包括 `fixtures.text` 默认每 8 个字符一块）。基于 delta 做替换、过滤会漏掉跨块的内容——像场景 4 那样在 `MESSAGE_END` 后对整条消息处理。

**`version` 并不是“事件计数”。** 只有状态引用真正变化时才 +1；`CUSTOM`、`RAW` 以及对不存在实体的事件不会增加 `version`，也不会触发 `subscribe`（但会触发 `onEvent` / `on` 并进入事件日志）。需要事件序号请用 `event.seq`。

**`notify: 'microtask'` 下的时序。** `subscribe` / `select` / `waitFor` 在微任务后才看到批量更新；`getState()` 与 `onEvent` 始终是同步最新的。测试中需要立即断言时调用 `agent.flush()`。

**`TOOL_RESULT` 命令的 `error` 字段目前不会保留错误状态。** 处理器先派发 `TOOL_CALL_ERROR` 再派发 `TOOL_CALL_RESULT`，而后者会把状态改回 `completed` 并清除 `error`（只有已取消 / 被拒绝的调用会保留状态）。如需把工具标记为失败，请在 `result` 中携带错误信息，或在自定义适配器中直接派发 `TOOL_CALL_ERROR`。

**前端工具 handler 抛错后不会自动续跑。** 自动续跑要求 run 中所有前端工具都已 `completed` / `cancelled`（或 `error` 但已有 result）。handler 失败的工具需要用户 `TOOL_RETRY`、`TOOL_CANCEL`（取消会提供结果从而触发续跑），或 `TOOL_RESULT` 手动给结果。

**`waitForIdle()` 不等待人工操作。** `waiting`（待审批、待提交 UI）被视为空闲；要等用户操作后的结果，请用 `waitFor(predicate)`。

**工具 `timeout` 的计时器不会被清除。** handler 提前完成时超时定时器仍然存在（只是结果被忽略），在 Node 脚本里可能让进程多停留 `timeout` 毫秒。

**持久化需要固定的 `sessionId`。** 默认 key 依赖 `session.id`，而不传 `sessionId` 时每次都会随机生成。恢复是异步的：在 `onRestore` 回调或 `waitFor` 之后再读取恢复的数据，且恢复完成前产生的变更可能被 `SESSION_RESTORED` 覆盖。

**回放结果与线上不一致？** 如果 Agent 用了 `reducer` 选项或 `replaceReducer`，回放时要把同一个 reducer 传给 `replayEvents` / `createReplayer`。另外事件日志默认只保留最近 10000 条（`eventLogLimit`），被中间件吞掉的事件不在日志中。

**`SESSION_RESET` 与 threadId。** 重置后 `threadId` 会等于新的 `sessionId`，即后端视角下是一个全新线程；`commands.resetSession` 不接受 metadata，需要时直接 `dispatch({ type: 'SESSION_RESET', metadata })`。

**`sendMessage` 的参数有限。** 只接受 `metadata`；指定消息 id、`role: 'system'` 或 `run: false` 请使用 `dispatch(commands.sendMessage(content, { id, role, run }))`。

**JSON Patch 失败不会触发 `onError`。** `STATE_DELTA` / `ACTIVITY_UPDATED` 的补丁应用失败时，reducer 直接把 `PROTOCOL_ERROR` 追加到 `state.errors`（状态保持不变），不经过 `ERROR` 事件，因此 `onError` 监听器和中间件 `onError` 收不到；请从 `state.errors` 读取。

**`onCommand` 监听器会看到被中间件拦截的命令。** 它在中间件链之前触发；要观察“真正执行”的命令，请写一个中间件放在链尾。

## 相关文档

实现原理：

- [技术文档索引](../technical/README.md)
- [01 架构总览](../technical/01-architecture.md)
- [02 状态模型](../technical/02-state-model.md)
- [03 事件与 Reducer](../technical/03-events-and-reducer.md)
- [04 Agent 运行时](../technical/04-agent-runtime.md)
- [05 Store、Selector 与 Middleware](../technical/05-store-selectors-middleware.md)
- [09 DevTools、Replay 与测试](../technical/09-devtools-replay-testing.md)
- [10 基础算法](../technical/10-algorithms.md)
- [11 扩展指南](../technical/11-extending.md)
- [12 设计取舍与已知限制](../technical/12-design-decisions.md)

其它包：

- [@agx-js/protocol-agui](./protocol-agui.md) — AG-UI 协议适配器
- [@agx-js/experience](./experience.md) — 交互逻辑层
- [@agx-js/react](./react.md) · [@agx-js/vue](./vue.md) · [@agx-js/web-components](./web-components.md) — 渲染器
- [@agx-js/devtools](./devtools.md) — 事件时间线与时间旅行面板
- [@agx-js/theme](./theme.md) — 样式与设计令牌
