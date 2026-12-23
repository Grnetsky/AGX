# 核心概念

## 数据流

AGX 的数据是**单向流动**的：

```
             ┌──────────── 命令 (Command) ────────────┐
             │                                         ▼
  UI ──dispatch──▶ Agent 运行时 ──run()──▶ Adapter ──▶ 后端 Agent
  ▲                    │                      │
  │                    │ ◀── AGX 事件 (Event) ─┘   ◀── 协议事件（AG-UI）
  │                    ▼
  │              reducer(state, event)  ← 纯函数
  │                    │
  │                    ▼
  │              AgentState（规范化、不可变）
  │                    │
  │                    ▼
  └── Renderer ◀── Experience（派生的交互模型）
```

| 概念 | 方向 | 说明 |
|---|---|---|
| **协议事件** | 后端 → Adapter | 例如 AG-UI 的 `TEXT_MESSAGE_CONTENT`、`TOOL_CALL_ARGS` |
| **AGX 事件** | Adapter / 运行时 → reducer | 协议无关的统一事件，例如 `MESSAGE_CONTENT`、`TOOL_CALL_ARGS_DELTA`，共 47 种 |
| **命令** | UI → 运行时 | 用户意图，例如 `MESSAGE_SEND`、`TOOL_APPROVE`、`RUN_CANCEL`，共 20 种 |
| **AgentState** | — | 唯一的状态来源，只能由事件经 reducer 改变 |
| **Experience** | State → UI | 从状态派生出的、可直接渲染的模型，带文案和可用操作 |

::: tip 关键原则
**命令不直接改状态**。命令交给运行时处理（例如发起网络请求），运行时再产生事件，事件经 reducer 才会改变状态。因此“事件日志”就完整描述了状态的演变，可以回放、导出和时间回溯。
:::

## AgentState

状态是**规范化**的：每类实体按 id 存在一个字典里，关系用 id 引用，插入顺序记录在 `order` 中。

```ts
interface AgentState {
  session: SessionState                       // 会话信息（id、threadId、标题…）
  connection: 'disconnected' | 'connecting' | 'connected' | 'error'
  status: 'initializing' | 'connecting' | 'idle' | 'running' | 'waiting' | 'completed' | 'error' | 'disconnected'

  runs: Record<string, RunState>              // 每次 Agent 执行
  messages: Record<string, MessageState>      // 消息（user / assistant / tool / system）
  toolCalls: Record<string, ToolCallState>    // 工具调用
  activities: Record<string, ActivityState>   // 活动（搜索进度、任务计划…）
  interrupts: Record<string, InterruptState>  // 等待人工处理的中断
  ui: Record<string, GenerativeUIState>       // 生成式 UI（表单等）

  order: EntityOrder                          // 各集合的插入顺序
  activeRunId?: string
  sharedState: unknown                        // 与后端共享的状态（STATE_SNAPSHOT / STATE_DELTA）
  errors: AGXError[]
  version: number                             // 状态发生变化时递增
}
```

实体之间的关系：

```
Session（sessionId，对应一个 threadId）
 └── Run（runId，一次 Agent 执行）
      ├── messageIds:   [user_1, assistant_1, tool_result_1]
      ├── toolCallIds:  [call_1]
      ├── activityIds:  [search_1]
      └── interruptIds: [approve_1]
```

reducer 使用**结构共享**：没有变化的实体保持原引用。所以 `state.toolCalls.t1 === prevState.toolCalls.t1` 就能判断这个工具调用是否变化，Experience 和渲染器靠这一点精确地只更新需要更新的部分。

## sessionId 与 threadId

| | sessionId | threadId |
|---|---|---|
| 谁在用 | 只有前端 AGX 使用 | 前后端共用，随每次 Run 请求发送 |
| 标识什么 | 本地的这份 `AgentState`（事件归属、DevTools、回放） | 后端的一条对话线程（后端靠它找到历史上下文） |
| 默认值 | 不传时自动生成 | 不传时**等于 sessionId** |

大多数情况下两者相同，不需要区分。只有当前端新开了会话、但希望接着后端已有的对话继续时，才需要显式传入 `threadId`：

```ts
createAgent({ adapter, sessionId: 'tab-2', threadId: 'thread_from_server' })
```

## Run 的生命周期

一次 `sendMessage` 会产生一个 Run：

```
running ──▶ completed
   │  ╲──▶ error      （可 RUN_RETRY）
   │   ╲─▶ cancelled  （RUN_CANCEL）
   ▼
waiting   （有待处理的中断/审批/前端工具）──▶ 处理完成后自动续跑 ──▶ running
```

Agent 的整体 `status` 由连接状态和当前 Run 的状态**推导**出来，不需要单独维护。

## 工具调用

工具调用有两种来源：

- **后端工具**：在后端执行，前端只负责展示参数和结果。
- **前端工具**：通过 `agent.registerTool()` 注册，在浏览器中执行。AGX 会处理审批、执行、超时、取消，并在执行完成后自动续跑 Run。详见[前端工具与人工审批](./frontend-tools.md)。

工具调用的状态：

| status | 含义 |
|---|---|
| `pending` | 参数还在流式生成 |
| `running` | 执行中 |
| `interrupted` | 等待人工决定（审批） |
| `completed` | 完成，有结果 |
| `error` | 失败，可重试 |
| `cancelled` | 被取消或拒绝 |

## Experience

直接用 `AgentState` 写 UI 需要自己处理很多细节：这个工具调用现在能不能取消？审批按钮该显示什么文案？耗时多少？Experience 把这些都算好了：

```ts
import { createToolExperience } from '@agx-js/experience'

const exp = createToolExperience({ agent, toolCallId: 'call_1' })
exp.getSnapshot()
// {
//   name: 'delete_file', status: 'interrupted', statusLabel: '等待确认',
//   canApprove: true, canReject: true,
//   actions: [{ type: 'reject', label: '拒绝', intent: 'danger', run() }, { type: 'approve', label: '允许', intent: 'primary', run() }],
//   ...
// }
```

Experience 有两个重要特性：

1. **框架无关**：React、Vue、Web Components 的默认组件都只是把 Experience 画出来。你也可以在 Svelte、Angular 或原生 DOM 里使用。
2. **记忆化**：依赖的实体没变时返回同一个对象，可以直接作为 `useSyncExternalStore` 的快照，无关状态的变化不会导致重渲染。

## 中间件

中间件可以拦截事件和命令（洋葱模型），用于日志、持久化、埋点、脱敏等：

```ts
import { createAgent, loggingMiddleware, persistenceMiddleware } from '@agx-js/core'

createAgent({
  adapter,
  middleware: [
    loggingMiddleware({ logCommands: true }),
    persistenceMiddleware({ storage: localStorage, key: 'agx:session' }),
  ],
})
```

## 延伸阅读

- 各类事件、命令的完整列表：[@agx-js/core · API 参考](../packages/core.md)
- 实现细节：[状态模型](../technical/02-state-model.md) · [事件与 Reducer](../technical/03-events-and-reducer.md) · [Agent 运行时](../technical/04-agent-runtime.md)
