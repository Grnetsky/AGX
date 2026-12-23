# 02 · 状态模型

源码：`core/src/state.ts`

## 1. 设计原则

1. **纯数据**：没有类实例、函数、Map/Set、Date，只有对象、数组和原始值。所以能直接 `JSON.stringify` 持久化、跨 worker 传递、在 DevTools 里查看。
2. **不可变**：任何修改都产生新对象。没变的部分复用旧引用（结构共享，见 03 篇）。渲染层可以用 `===` 判断是否需要更新。
3. **规范化（normalized）**：实体按 id 存在字典里，关系用 id 引用，而不是嵌套。

## 2. 整体结构

```ts
interface AgentState {
  session: SessionState                     // 当前会话
  connection: ConnectionStatus              // 连接状态
  status: AgentStatus                       // 推导出的整体状态（只读，由 reducer 计算）

  runs:       Record<string, RunState>
  messages:   Record<string, MessageState>
  toolCalls:  Record<string, ToolCallState>
  activities: Record<string, ActivityState>
  interrupts: Record<string, InterruptState>
  ui:         Record<string, GenerativeUIState>

  order: { messages: string[]; runs: string[]; toolCalls: string[]; ... }  // 每个集合的插入顺序

  activeRunId?: string                      // 推导：最近一个 running/waiting 的 run
  sharedState: unknown                      // AG-UI 的共享状态（STATE_SNAPSHOT / STATE_DELTA）
  errors: AGXError[]
  version: number                           // 每处理一个会改变状态的事件 +1
}
```

### 为什么用“字典 + 顺序数组”而不是数组

| 操作 | 数组 | 字典 + order |
|---|---|---|
| 按 id 更新一条流式消息 | O(n) 查找 + 复制整个数组 | O(1) 定位，只复制字典的一层 |
| 列表顺序 | 天然 | `order.messages` |
| 只有内容变化时 | 数组引用必变 | `order` 数组引用不变 |

流式输出时每秒会有几十次 `MESSAGE_CONTENT`，每次只有一条消息变化。字典结构下 `order.messages` 引用不变，`selectMessages` 可以识别出“列表顺序没变”。

## 3. 层次关系：Session → Run → 实体

```
Session（长期会话，一个 threadId）
 ├── Run 1（一次 Agent 执行）
 │    ├── messageIds:   [user_1, assistant_1, tool_result_1]
 │    ├── toolCallIds:  [call_1]
 │    ├── activityIds:  [search_1]
 │    ├── interruptIds: []
 │    └── steps:        [{name:'plan', status:'completed'}, ...]
 ├── Run 2 (parentRunId = Run 1)   ← 前端工具结果触发的续跑、HITL 的 resume
 └── Run 3
```

- 实体（消息、工具调用…）**存在顶层字典**里，Run 只保存 id 列表。
- 每个实体也反向记录 `runId`。
- `parentRunId` 形成树：续跑和恢复执行都是子 run。`selectors.ts:buildSessionTree` 会把它组装成嵌套结构（DevTools 的 Tree 视图用的就是它）。

## 4. 各实体详解

### 4.1 SessionState

```ts
{ id, threadId, title?, status: 'idle'|'running'|'completed'|'error', createdAt, updatedAt, metadata? }
```

`threadId` 默认等于 `id`，发给协议的是 `threadId`。`status` 由整体状态映射而来，不是独立维护的。

### 4.2 RunState

```ts
{
  id, threadId, parentRunId?,
  status: 'running' | 'waiting' | 'completed' | 'error' | 'cancelled',
  startedAt, finishedAt?,
  messageIds, toolCallIds, activityIds, interruptIds,
  steps: StepState[],          // STEP_STARTED / STEP_FINISHED
  input?, result?, error?,
  metadata?                    // 例如 RUN_FINISHED 带来的 token usage
}
```

`waiting` 表示流已经结束，但还有待处理的中断（需要人来操作）。

### 4.3 MessageState 与内容分片

```ts
{
  id, role: 'user'|'assistant'|'system'|'tool',
  content: MessageContent[],     // 有序分片
  status: 'pending'|'streaming'|'completed'|'error'|'cancelled',
  runId?, toolCallId?, name?, createdAt, updatedAt, error?, metadata?
}
```

消息内容是**有序分片列表**，不是一个字符串。这样可以忠实表达 Agent 的实际输出顺序：

```ts
content: [
  { type: 'reasoning', id: 'th1', text: '先搜索再总结', status: 'completed', startedAt, finishedAt },
  { type: 'text', text: '我来搜索一下。' },
  { type: 'tool-call', toolCallId: 'call_1' },   // 只是引用
  { type: 'activity', activityId: 'search_1' },  // 只是引用
  { type: 'text', text: '找到 3 个结果……' },
]
```

分片类型共 8 种：`text`、`reasoning`、`tool-call`、`image`、`file`、`ui`、`activity`、`data`。

注意 `tool-call`、`ui`、`activity` **只存引用**，真实数据在各自的顶层字典里。工具调用状态变化时只更新 `toolCalls[id]`，消息对象不变，所以只有那张工具卡片需要重新渲染。

**特殊消息：**

| 情况 | 表现 |
|---|---|
| 用户刚发送 | `status: 'pending'`、没有 `runId`，等 RUN_STARTED 认领 |
| 工具结果 | `role: 'tool'`、`toolCallId` 指向工具调用；默认在 UI 中隐藏 |
| 推理占位消息 | `metadata.agxReasoningHolder: true`，推理先于正文到达时临时创建，之后合并（见 03 篇） |
| 表单提交 | `metadata.hidden: true`、`metadata.uiSubmission`，会发给 Agent 但不在界面显示 |

### 4.4 ToolCallState

```ts
{
  id, name,
  argumentsText: string,      // 原始流式参数文本（累加）
  arguments?: unknown,        // 解析结果；流式过程中是“尽力而为”的部分解析
  result?, error?,
  status: 'pending'|'running'|'completed'|'error'|'interrupted'|'cancelled',
  origin: 'agent' | 'client', // 谁执行：远端 Agent，还是前端
  approval?: 'pending'|'approved'|'rejected',
  attempts: number,           // 前端执行次数（重试会递增）
  runId?, messageId?,         // 所属 run、宿主消息
  startedAt, argsCompletedAt?, finishedAt?
}
```

状态机：

```
             TOOL_CALL_END                     TOOL_CALL_RESULT
pending ──────────────────────► running ─────────────────────────► completed
   │  (参数流式到达中)              │ ▲                                  
   │                              │ │ INTERRUPT_RESOLVED(批准)            
   │      INTERRUPT_REQUESTED     ▼ │                                  
   └────────────────────────► interrupted ──(拒绝)──► cancelled         
                                  │                                   
                   TOOL_CALL_ERROR │ RUN_CANCELLED / RUN_ERROR           
                                  ▼                                   
                               error / cancelled                       
```

`argsCompletedAt === undefined` 表示参数仍在流式到达，Experience 用它判断 `isStreamingArgs`。

### 4.5 InterruptState（人机协作）

```ts
{
  id, type: 'approval'|'input'|'form'|'choice'|string,
  message, title?,
  actions: { id, label, variant? }[],   // 已规范化
  schema?,                              // input/form 类型的表单 schema
  payload?,                             // Agent 原始数据（resume 时回传）
  toolCallId?,                          // 关联的工具调用
  origin: 'agent' | 'client',           // 远端 Agent 发起，还是前端工具审批
  status: 'pending'|'resolved'|'cancelled',
  result?, runId?, createdAt, resolvedAt?
}
```

`origin` 决定解决中断后的行为：`agent` 需要发新的 run 把结果告诉服务端（resume）；`client` 直接在本地执行或拒绝前端工具。见 04 篇。

### 4.6 ActivityState

```ts
{ id, type, title?, status: 'running'|'completed'|'error'|'cancelled',
  progress?: number /* 0..1，undefined 表示不确定进度 */,
  content: Record<string, unknown>,   // 自由结构，可被 JSON Patch 增量更新
  runId?, messageId?, startedAt, updatedAt, finishedAt? }
```

`type` 是自由字符串：`search`、`plan`、`subagent`、`tool-progress`…… Experience 层会识别常见结构（`steps`、`sources` 等）。

### 4.7 GenerativeUIState

```ts
{ id, type /* 'form'|'card'|自定义 */, schema?, props, value?,
  status: 'active'|'submitted'|'cancelled',
  toolCallId?,   // 由前端工具渲染：提交 = 工具结果
  interruptId?,  // 由中断渲染：提交 = 解决中断
  runId?, messageId?, createdAt, updatedAt, submittedAt? }
```

提交后的去向由绑定对象决定，见 04 篇 `cmdUISubmit`。

## 5. 推导字段：status / activeRunId

`status`、`activeRunId`、`session.status`、`version` 不是由某个事件直接设置的，而是每次 reducer 处理完事件后**从整个状态推导**出来（`reducer.ts:finalize`）。这避免了“忘记更新状态”的一类 bug。

`deriveStatus` 的优先级（从高到低）：

| 条件 | 结果 |
|---|---|
| 有任何 run 处于 `running` | `running` |
| 有待处理中断 | `waiting` |
| 有前端工具在 pending/running/interrupted（等前端执行或用户操作） | `waiting` |
| 有 run 处于 `waiting` | `waiting` |
| 连接出错 | `error` |
| 正在连接 | `connecting` |
| 最后一个 run 是 error / completed / cancelled | `error` / `completed` / `idle` |
| 未连接 | `initializing`（从未连接过）或 `disconnected` |
| 其它 | `idle` |

例如“Agent 正在跑，但前端同时有一个审批弹窗”时，结果是 `running`：流还在进行，界面应显示“执行中”而不是“等待你”。

## 6. 初始状态

```ts
createInitialState({ sessionId, threadId?, metadata?, sharedState?, now? })
```

初始 `status` 为 `initializing`，`connection` 为 `disconnected`。连上后推导为 `idle`。

下一篇：[03 · 事件与 Reducer](03-events-and-reducer.md)
