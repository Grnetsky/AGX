# 04 · Agent 运行时

源码：`core/src/agent.ts`、`core/src/commands.ts`、`core/src/tools.ts`、`core/src/adapter.ts`

Reducer 只负责“状态怎么变”，所有**副作用**——网络、计时、执行前端工具、决定何时开始下一轮——都集中在 `Agent` 类里。

## 1. 内部结构

```ts
class Agent {
  adapter?               // 协议适配器
  store                  // core/store.ts 的最小 Store
  reducer                // 默认 agentReducer，可通过 options.reducer 包装

  queue: AGXEvent[]      // 事件队列
  processing: boolean    // 防重入标志
  eventLog: AGXEvent[]   // 事件日志（默认上限 10000）

  middleware[]           // 中间件
  eventChain / commandChain   // 组合好的中间件链

  tools: Map<name, ClientTool>          // 前端工具
  toolControllers: Map<id, AbortController>  // 正在执行的前端工具
  continuedRuns: Set<runId>             // 已经自动续跑过的 run（防重复）
  inflightRuns: Map<runId, Promise>     // 正在进行的网络请求
}
```

## 2. 事件处理：`receive()`

```ts
receive(input) {
  this.queue.push(...normalize(input))
  if (this.processing) return      // ← 关键：重入时只入队
  this.processing = true
  try {
    while (queue.length) {
      const event = queue.shift()
      try { this.eventChain(event) }   // 中间件 → applyEvent
      catch (e) { reportError(e) }     // 单个事件失败不影响后续事件
    }
  } finally { this.processing = false }
}
```

### 为什么需要队列

处理一个事件可能**同步地产生新事件**。例如收到前端工具的 `TOOL_CALL_END` 后，`runEffects` 立即发出 `INTERRUPT_REQUESTED`（需要审批）；中间件也可能在 `onEvent` 中调用 `api.receive`。如果直接递归处理，新事件会在旧事件“处理到一半”时插进来：状态更新和订阅通知的顺序就乱了。

队列保证：**事件严格按到达顺序、一个一个完整处理**。重入调用只是排队，由最外层的 while 循环依次处理。

### `applyEvent` 的五步

```ts
applyEvent(input) {
  const event = this.preprocess(input)    // ① 标记前端工具
  event.seq = ++this.seq
  const next = this.reducer(prev, event)  // ② 纯计算
  this.eventLog.push(event)               // ③ 记录（超过上限从头裁剪）
  this.store.setState(next)               // ④ 通知订阅者
  eventListeners.emit(event, next)        //    onEvent 监听者
  middleware.onStateChange(next, prev, event)
  this.runEffects(event, prev, next)      // ⑤ 副作用
}
```

① `preprocess`：如果 `TOOL_CALL_STARTED` 的工具名在 `this.tools` 里，就给事件补上 `origin:'client'`。由于这一步发生在 reducer 之前，**状态里的 origin 是记录在事件日志里的**，回放时不依赖当时注册了哪些工具。

⑤ `runEffects` 在状态更新之后执行，所以副作用总能读到最新状态。

## 3. 命令处理：`dispatch()`

```ts
async dispatch(command) {
  commandListeners.emit(command)
  try { await this.commandChain(command) }   // 中间件 → handleCommand
  catch (e) { reportError(e) }               // 永不 reject
}
```

**设计约定：`dispatch` 永不抛异常**。所有失败都变成状态里的 `AGXError`。UI 代码可以放心 `await agent.dispatch(...)`，不需要 try/catch，错误通过 `state.errors` 和 `<AgentErrors>` 统一展示。

`dispatch` 返回的 Promise 在“这个命令的直接工作”完成时 resolve。对发消息、重试、解决中断这类会发起 run 的命令，就是**整个 run 的流结束时**。测试里因此可以写：

```ts
await agent.sendMessage('hi')
expect(agent.getState().status).toBe('completed')
```

### 20 种命令的处理

| 命令 | 处理 |
|---|---|
| `MESSAGE_SEND` | 加入 pending 用户消息 → `startRun()`（`run:false` 时只加消息） |
| `RUN_START` | 直接 `startRun({ input })` |
| `RUN_CANCEL` | 中止该 run 的前端工具 → `adapter.send({type:'cancel'})` → `RUN_CANCELLED` → 取消残留的工具调用和中断 |
| `RUN_RETRY` | 如果还在跑先取消 → `RUN_DISCARDED` → `startRun()`（复用原 input 和 parentRunId） |
| `TOOL_CANCEL` | 前端工具：abort + 回填“已取消”结果；远端工具：适配器支持单独取消就单独取消，否则取消整个 run |
| `TOOL_RETRY` | 前端工具：重新执行；远端工具：重试它所在的 run |
| `TOOL_APPROVE` / `TOOL_REJECT` | 有待处理中断 → 转为 `INTERRUPT_RESOLVE`；否则发 `TOOL_CALL_APPROVAL` |
| `TOOL_RESULT` | 手动提供工具结果（无 handler 的工具） |
| `INTERRUPT_RESOLVE` | `INTERRUPT_RESOLVED`；agent 中断 → 发 resume run |
| `INTERRUPT_CANCEL` | `INTERRUPT_CANCELLED` |
| `UI_UPDATE` / `UI_SUBMIT` / `UI_CANCEL` | 见第 7 节 |
| `STATE_UPDATE` | 生成 `STATE_SNAPSHOT` 或 `STATE_DELTA` |
| `SESSION_RESET` | 取消所有 running run、中止前端工具 → `SESSION_RESET` |
| `SESSION_UPDATE` / `ERROR_DISMISS` | 直接转换成对应事件 |
| `CONNECT` / `DISCONNECT` | 连接管理 |

可以看到绝大多数命令都是“做点副作用，然后 `receive` 一个事件”。状态修改仍然只经过 reducer。

## 4. Run 生命周期：`startRun()`

```ts
async startRun({ input, resume, parentRunId }) {
  if (!adapter) → 报 NOT_CONNECTED 错误
  if (!await ensureConnected()) return          // autoConnect 默认开启
  const runId = generateId('run')
  const request: RunRequest = {
    type: 'run', runId, threadId, parentRunId,
    messages: selectMessages(state),            // 完整历史（含 tool 消息、隐藏消息）
    toolCalls, state: sharedState,
    tools: getToolDefinitions(),                // 前端工具的 name/description/parameters
    context, forwardedProps, resume, input,
    snapshot: state,
  }
  receive(RUN_STARTED)                          // 先在本地创建 run
  const p = adapter.send(request)
    .then(() => { if (run 仍是 running) receive(RUN_FINISHED) })
    .catch(e => {
      if (run 仍是 running) {
        e 是 AbortError ? receive(RUN_CANCELLED) : receive(RUN_ERROR)
      }
    })
  inflightRuns.set(runId, p)
  return p
}
```

几个要点：

- **run id 由客户端生成**。适配器契约要求：属于这次请求的事件必须使用这个 runId（服务端如果自己生成了 id，翻译器会做映射，见 06 篇）。这让客户端在发出请求的瞬间就能显示“执行中”，无需等服务端响应。
- **兜底收尾**：流正常结束但服务端没发 `RUN_FINISHED`，由 `.then` 补发；网络出错则发 `RUN_ERROR`，错误默认是 `network` 来源、`recoverable: true`，UI 会显示重试按钮。
- “run 仍是 running”的判断避免了重复收尾：如果服务端已发过 `RUN_FINISHED` 或用户已取消，就什么都不做。

### 取消的竞态处理

用户点“停止”时，`cmdRunCancel` 依次：

1. 中止该 run 中正在执行的前端工具；
2. 把 run 加入 `continuedRuns`，阻止它之后被自动续跑；
3. `adapter.send({ type:'cancel', runId })` → 适配器 abort 对应的 fetch；
4. **立即** `receive(RUN_CANCELLED)`，UI 马上响应；
5. 之后网络层抛出的 AbortError 到达 `.catch`，此时 run 已是 `cancelled`，不会再改状态。

## 5. 前端工具（Client Tools）

前端工具是“由 Agent 调用、在浏览器里执行”的函数，比如读取页面状态、调用浏览器 API、弹出表单问用户。

```ts
interface ClientTool<Args, Result> {
  name, description?, parameters?      // 会随每次 run 发给 Agent
  handler?(args, ctx): Result | Promise<Result>
  requiresApproval?: boolean | (args) => boolean
  approvalMessage?: string | (args) => string
  render?: ToolRenderSpec | (args) => ToolRenderSpec   // 用生成式 UI 代替执行
  followUp?: boolean                   // 默认 true：完成后自动续跑
  timeout?: number
}
```

### 5.1 完整流程

```
Agent 流式输出 TOOL_CALL_STARTED(name='get_weather')
  preprocess：在 tools 里 → origin:'client'
TOOL_CALL_ARGS…  TOOL_CALL_END
  runEffects：client 工具，参数刚完成 → handleClientToolCall
      ├─ requiresApproval → INTERRUPT_REQUESTED(origin:'client', id:'approval_<callId>')
      │      用户批准 → startClientTool     用户拒绝 → rejectClientTool
      └─ 否则 → startClientTool
            ├─ 有 render → UI_RENDER(toolCallId)，等用户提交
            ├─ 有 handler → executeClientTool
            └─ 都没有 → 等待外部 TOOL_RESULT 命令
RUN_FINISHED（服务端的这一轮结束，此时前端工具可能仍在执行）
executeClientTool 完成 → TOOL_CALL_RESULT
  runEffects → maybeContinue(runId) → 自动发起子 run，把结果发给 Agent
```

“参数刚完成”的判断是 `prev.toolCalls[id].argsCompletedAt === undefined`，即只在第一次 `TOOL_CALL_END` 时触发，重复的 END 不会导致重复执行。

### 5.2 executeClientTool

```ts
const controller = new AbortController()
receive(TOOL_CALL_EXECUTING)        // status:'running'，attempts+1，清空旧 result/error
const result = await Promise.race([
  handler(args, ctx),
  abortPromise(controller.signal),  // TOOL_CANCEL / RUN_CANCEL 时 abort
  timeoutPromise(tool.timeout),     // 可选
])
receive(TOOL_CALL_RESULT, result)
// 出错 → TOOL_CALL_ERROR（被取消的情况静默返回）
```

`ctx` 提供：`signal`（给 handler 传给 fetch 实现真正中止）、`getState()`、`toolCall`、以及 `reportProgress(progress, message)`。

`reportProgress` 第一次调用时创建一个 `type:'tool-progress'` 的活动，之后更新它，结束时关闭。所以前端工具的进度条**也是普通活动**，所有渲染器自动支持，不需要额外代码。

### 5.3 自动续跑：maybeContinue

前端工具执行完后，Agent 并不知道结果——需要发起新一轮 run，把 tool 消息作为历史发过去。`maybeContinue(runId)` 的条件：

1. `autoContinue` 开启（默认）且该 run 没有续跑过（`continuedRuns` 防重复）；
2. run 已经是 `completed` 或 `waiting`（服务端那一轮的流已结束）；
3. run 中所有前端工具都已完成（completed / cancelled / 带结果的 error）；
4. 至少有一个工具的 `followUp !== false`，且至少有一个结果。

满足后用 `queueMicrotask` 延迟发起 `startRun({ parentRunId: runId })`——延迟是为了让当前事件处理完毕。

触发时机有两个：`TOOL_CALL_RESULT`（工具比流后完成）和 `RUN_FINISHED`（流比工具后结束）。两种顺序都能正确续跑，这就是为什么需要同时监听两者。

被拒绝或取消的前端工具会收到一个合成结果（`{ rejected: true, … }` / `{ cancelled: true, … }`），然后同样续跑，让 Agent 知道用户拒绝了并能继续对话。

## 6. HITL：两种中断，两种恢复方式

| | agent 中断 | client 中断 |
|---|---|---|
| 来源 | 服务端（AG-UI 的 `RUN_FINISHED.outcome.interrupts`、LangGraph 的 `on_interrupt`） | `requiresApproval` 的前端工具 |
| 解决后 | `startRun({ resume: { interruptId, result, payload } })`：发新 run 通知服务端 | 本地执行或拒绝工具，再通过续跑通知服务端 |
| 状态 | run → `waiting`，解决后 → `completed`，resume 是子 run | 工具 `interrupted` → `running` / `cancelled` |

`TOOL_APPROVE` / `TOOL_REJECT` 命令对两种中断都适用：内部会先找到关联的待处理中断，转成 `INTERRUPT_RESOLVE`。UI 层只需调用 `exp.approve()`，不需要关心中断的来源。

## 7. 生成式 UI 的提交：`cmdUISubmit`

提交的结果发往哪里，取决于 UI 绑定的对象：

```ts
UI_SUBMITTED（记录 value，status:'submitted'）
if (ui.toolCallId)   → TOOL_CALL_RESULT(value)       // 前端工具：提交即结果，随后自动续跑
if (ui.interruptId)  → cmdInterruptResolve(value)    // 中断：提交即解决
否则                  → 发一条隐藏的用户消息并开始新 run：
    content: [ {type:'text', text: JSON.stringify(value)},
               {type:'data', data:{ uiId, uiType, value }} ]
    metadata: { uiSubmission: uiId, hidden: true }
```

第三种情况里，消息同时带文本和结构化数据：文本给大模型读，data 给需要结构化数据的后端。序列化时如果已有文本就不再重复发送 data（这是之前修掉的一个 bug，见 06 篇）。

## 8. 连接管理

- `connect()`：`CONNECTION_CHANGED(connecting)` → `adapter.connect()` → `connected`。失败时 → `error` 并 reject。并发调用共享同一个 Promise。
- `ensureConnected()`：`autoConnect` 开启时，第一个需要网络的命令会自动连接。
- `disconnect()`：中止前端工具，取消正在运行的 run，断开适配器。
- `destroy()`：卸载所有监听、中间件，标记 destroyed，之后的 `receive` / `dispatch` 都变成 no-op。

## 9. 其它实用方法

| 方法 | 用途 |
|---|---|
| `registerTool(tool)` | 运行时注册工具，返回注销函数（React 的 `useAgentTool` 基于它） |
| `addContext({description, value})` | 添加随每次 run 发送的上下文，返回移除函数 |
| `select(selector, listener)` | 只在派生值变化时回调 |
| `on(type, listener)` | 监听某类事件 |
| `restore(state)` | 用 `SESSION_RESTORED` 整体替换状态（持久化恢复、DevTools 时间回溯） |
| `waitFor(predicate)` / `waitForIdle()` | 测试与脚本常用 |
| `getEventLog()` | 事件日志 |

## 10. 适配器契约

```ts
interface AgentProtocolAdapter {
  connect(): Promise<void>
  disconnect(): Promise<void>
  send(input: RunRequest | CancelRequest): Promise<void>
  subscribe(listener: (event: AGXEvent) => void): () => void
  capabilities?: { toolCancel?, resume?, streaming? }
}
```

约定：

1. `send({type:'run'})` 在该 run 的流结束时 resolve，传输失败时 reject；
2. 这个 run 的事件必须带 `runId === request.runId`；
3. `send({type:'cancel'})` 中止对应的进行中请求，被中止的 run 请求应以 AbortError reject 或正常 resolve；
4. 事件通过 `subscribe` 推送，`Agent` 在构造时订阅。

`BaseAdapter` 实现了监听者管理和事件规范化；`MockAdapter` 用于测试和演示，记录所有请求（`requests` / `runRequests`），用 handler 函数生成事件。

下一篇：[05 · Store、Selector 与 Middleware](05-store-selectors-middleware.md)
