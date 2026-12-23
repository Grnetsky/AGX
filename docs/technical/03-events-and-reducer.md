# 03 · 事件与 Reducer

源码：`core/src/events.ts`、`core/src/reducer.ts`

## 1. AGX 事件

### 1.1 结构

```ts
interface AGXEventOf<T> {
  type: T
  payload: AGXEventPayloads[T]   // 按 type 区分的强类型载荷
  timestamp: number
  source: 'agent' | 'user' | 'system'
  runId?: string
  sessionId?: string
  seq?: number                   // Agent 处理时分配的递增序号
}
type AGXEvent = { [K in AGXEventType]: AGXEventOf<K> }[AGXEventType]  // 可辨识联合
```

`AGXEventPayloads` 是一张“类型名 → 载荷类型”的映射表，`AGXEvent` 由它通过映射类型生成可辨识联合。好处是：在 `switch (event.type)` 的每个分支里，`event.payload` 会被 TypeScript 自动收窄成对应类型；新增事件只需要在映射表加一行。

`source` 用来区分来源：`agent` 是协议发来的，`user` 是命令产生的，`system` 是 AGX 自己产生的（比如前端工具执行结果、连接状态）。DevTools 用不同颜色显示。

`AGXEventInit` 是“簿记字段可选”的版本，`normalizeEvent` 会补上 `timestamp`、`source`、`sessionId`。调用方写事件时只需要 `{ type, payload }`。

### 1.2 47 种事件一览

| 分组 | 事件 |
|---|---|
| 会话/连接 | `SESSION_STARTED` `SESSION_UPDATED` `SESSION_RESET` `SESSION_RESTORED` `CONNECTION_CHANGED` |
| Run | `RUN_STARTED` `RUN_FINISHED` `RUN_ERROR` `RUN_CANCELLED` `RUN_DISCARDED` `STEP_STARTED` `STEP_FINISHED` |
| 消息 | `MESSAGE_STARTED` `MESSAGE_CONTENT` `MESSAGE_END` `MESSAGE_ADDED` `MESSAGE_UPDATED` `MESSAGE_REMOVED` `MESSAGES_SNAPSHOT` |
| 推理 | `REASONING_STARTED` `REASONING_CONTENT` `REASONING_END` |
| 工具 | `TOOL_CALL_STARTED` `TOOL_CALL_ARGS` `TOOL_CALL_END` `TOOL_CALL_EXECUTING` `TOOL_CALL_RESULT` `TOOL_CALL_ERROR` `TOOL_CALL_CANCELLED` `TOOL_CALL_APPROVAL` |
| 活动 | `ACTIVITY_STARTED` `ACTIVITY_UPDATED` `ACTIVITY_END` |
| 中断 | `INTERRUPT_REQUESTED` `INTERRUPT_RESOLVED` `INTERRUPT_CANCELLED` |
| 生成式 UI | `UI_RENDER` `UI_UPDATED` `UI_SUBMITTED` `UI_CANCELLED` `UI_REMOVED` |
| 共享状态 | `STATE_SNAPSHOT` `STATE_DELTA` |
| 其它 | `ERROR` `ERROR_DISMISSED` `CUSTOM` `RAW` |

AGX 事件是**协议无关**的。它比 AG-UI 事件粒度稍粗、语义更明确（例如 AG-UI 的 `TEXT_MESSAGE_CHUNK` 会被翻译成 start/content/end 三元组），任何协议都可以通过适配器翻译过来。

## 2. Reducer 总体结构

```ts
export function agentReducer(state, event) {
  const next = reduce(state, event)          // 按事件类型处理
  return finalize(state, next, event.timestamp)  // 推导 status 等派生字段
}
```

- `reduce` 是一个巨大的 `switch`，每个分支返回新状态。分支最后有 `const _exhaustive: never = event`，漏处理某种事件会编译报错。
- `finalize`：如果 `next === state`（事件没造成变化）直接返回原对象，`version` 不变，订阅者不会被通知；否则重新计算 `activeRunId`、`status`、`session.status`，`version + 1`。

**纯函数**：reducer 不读时钟（时间都来自 `event.timestamp`）、不生成随机 id（需要的 id 都由事件携带或由确定的规则拼出，比如 `${toolCallId}_msg`）、不做 I/O。同样的事件序列永远得到同样的状态——这是回放和快照测试成立的前提，`reducer.test.ts` 里有专门的确定性测试。

## 3. 结构共享与五个辅助函数

所有分支都通过几个小函数修改状态，它们只复制必要的层级：

```ts
put(state, 'toolCalls', entity)     // 新增或替换实体；新增时把 id 追加到 order
patch(state, 'messages', id, fn)    // fn(旧实体) → 新实体；fn 返回原对象则整个 state 不变
remove(state, 'ui', ids)            // 删除实体并从 order 里移除
linkToRun(state, runId, 'toolCallIds', id)  // 把实体 id 挂到 run 上（去重）
appendPart(state, messageId, part)  // 给消息追加内容分片（tool-call/ui/activity 去重）
```

以一次 `MESSAGE_CONTENT` 为例，变化的只有这一条路径：

```
state (新) ─► messages (新) ─► messages[m1] (新) ─► content (新数组) ─► 最后一个 text 分片 (新)
   │
   ├─ runs        (旧引用)
   ├─ toolCalls   (旧引用)
   ├─ order       (旧引用)
   └─ messages[其它] (旧引用)
```

`patch` 的“返回原对象就不变”约定很重要：比如 `TOOL_CALL_CANCELLED` 遇到已完成的工具调用会 `return tc`，整个事件就成了 no-op，不会触发任何渲染。

## 4. 关键事件的处理细节

### 4.1 RUN_STARTED：认领待发送的用户消息

用户发消息时，消息以 `status:'pending'`、无 `runId` 的形式先加入（乐观更新），此时 run 还不存在。`RUN_STARTED` 会把所有这样的用户消息认领过来：设置 `runId`、改为 `completed`、加入 run 的 `messageIds`。

如果 run id 已存在（重复的 RUN_STARTED），只把它重新置为 running。

### 4.2 流式文本：MESSAGE_STARTED / CONTENT / END

- `MESSAGE_CONTENT`：如果最后一个分片是 `text` 就拼接，否则新开一个 `text` 分片。所以“文本—工具—文本”会得到三个分片，顺序与实际输出一致。消息不存在时会自动创建（容忍服务端漏发 START）。空 delta 直接忽略。
- `MESSAGE_END`：状态改为 `completed`，并把消息内仍在 streaming 的推理分片一起收尾。

UI 永远不需要自己 `content += chunk`（spec §28），它只读状态。

### 4.3 推理（Reasoning）与“占位消息合并”

推理有个时序难题：模型常常**先输出思考，再开始正文消息**，而思考需要挂在某条消息上显示。处理方式：

1. `REASONING_STARTED`：如果当前 run 最后一条助手消息正在 streaming，就挂在它上面；否则创建一条**占位消息**，标记 `metadata.agxReasoningHolder = true`。
2. 之后 `MESSAGE_STARTED` 到来时，检查 run 中最后一条助手消息：如果它是占位消息并且只含推理分片，就把这些分片**继承**到新消息开头，删掉占位消息。

结果是界面上只有一条消息：“思考 → 正文”，而不是一条只有思考的空消息加一条正文。`reducer.test.ts` 的 “merges a reasoning-only holder” 覆盖了这个行为。

`REASONING_CONTENT` 找不到对应推理块时会先隐式执行 `REASONING_STARTED`（递归调用 `reduce`），容忍乱序。

### 4.4 工具调用：宿主消息与流式参数

**宿主消息**：工具调用要显示在某条助手消息里。`ensureHostMessage` 的规则：

1. 事件指定了 `messageId`（AG-UI 的 `parentMessageId`）→ 用它，不存在就创建；
2. 否则用当前 run 中最后一条助手消息（遇到用户消息就停止往前找）；
3. 都没有 → 创建 `${toolCallId}_msg`。

然后用 `appendPart` 在宿主消息末尾追加 `{ type:'tool-call', toolCallId }` 引用。

**流式参数**：`TOOL_CALL_ARGS` 每次把 delta 追加到 `argumentsText`，然后用 `parsePartialJson` 对**整个**已收到的文本做容错解析（见 10 篇），解析成功才替换 `arguments`。所以参数还在传输中时，UI 就能显示 `{ query: 'agen' }` 这样的部分结果。

**TOOL_CALL_END**：用严格 `JSON.parse` 得到最终参数（失败则保留原文本），`pending → running`，记录 `argsCompletedAt`。

**TOOL_CALL_RESULT**：

- 更新工具调用：`result`（如果是 JSON 形状的字符串会被解析成对象）、`status:'completed'`。已取消或被拒绝的调用保持原状态，只记录结果。
- 同时创建一条 `role:'tool'` 的消息，内容是结果的字符串形式。这条消息会在下次 run 时作为历史发回给 Agent（大模型 API 要求每个工具调用都有对应的结果消息）。

### 4.5 RUN_FINISHED / ERROR / CANCELLED：settleRun 收尾

run 结束时，`settleRun(state, runId, outcome)` 统一收尾这个 run 拥有的所有实体：

| 对象 | completed | error | cancelled |
|---|---|---|---|
| streaming/pending 消息 | → completed | 有内容 → completed，没内容 → error | → cancelled |
| 消息内 streaming 推理 | → completed | → completed | → completed |
| 远端工具 pending/running | → completed（服务端没发结果也视为完成） | → cancelled | → cancelled |
| 前端工具 | **不动**（流结束后才开始执行） | → cancelled | → cancelled |
| running 活动 | → completed | → error | → cancelled |
| running 步骤 | → completed | → error | → error |
| agent 发起的 pending 中断 | 不动 | 不动 | → cancelled |

`RUN_FINISHED` 收尾后还要判断：如果 run 里有待处理的中断，run 状态设为 `waiting` 而不是 `completed`。这样“服务端流结束 + 等待用户审批”就能被正确表达。

`RUN_ERROR` 还会把错误追加到 `state.errors`，错误对象补上 `runId`。

### 4.6 RUN_DISCARDED：为重试服务

重试的语义是“这一轮当作没发生过，重新来”。`RUN_DISCARDED` 会：

1. 删除 run 产生的**非用户**消息、工具调用、活动、中断、生成式 UI；
2. 把 run 里的**用户**消息恢复成 `pending`、去掉 `runId`；
3. 删除 run 本身。

紧接着新的 `RUN_STARTED` 会再次认领这些 pending 用户消息。所以重试后消息列表不会出现重复的用户消息，发给服务端的历史也和第一次相同（测试 “retries the last run, re-using the user message” 验证了这一点）。

### 4.7 中断

- `INTERRUPT_REQUESTED`：`normalizeInterruptActions` 把动作规范化——字符串 `'approve'` 会变成 `{ id:'approve', label:'Approve', variant:'primary' }`，`'reject'` 是 `danger`；没给动作时按类型给默认值（approval → 拒绝/批准，input/form → 取消/提交）。如果关联了工具调用，把工具状态设为 `interrupted`、`approval:'pending'`。
- `INTERRUPT_RESOLVED`：
  1. 中断标记为 `resolved`，记录 `result`；
  2. 如果关联工具调用：用 `isApprovalResult(result)` 判断。它能识别 `true/false`、`'approve'/'reject'/'yes'/'no'…`、`{ approved: boolean }`、`{ action: 'approve' }`。判定为拒绝 → 工具 `cancelled` + `approval:'rejected'`；否则 → `approved`，`interrupted` 恢复为 `running`；
  3. 如果所属 run 是 `waiting` 且没有其它待处理中断 → run 变为 `completed`；
  4. 关闭绑定在这个中断上的生成式 UI。

### 4.8 活动（Activity）

- `ACTIVITY_STARTED`：新活动会显示在消息里——指定了 `messageId` 就挂在那条消息上，否则挂在当前 run 的宿主消息上（与工具调用同样的规则）。重复的 START 只更新数据，不重复挂载。
- `ACTIVITY_UPDATED`：支持三种更新方式，可以组合：`content` 浅合并、`replace:true` 整体替换、`patch` 用 JSON Patch 增量修改。活动不存在时会先隐式创建。JSON Patch 失败时不抛异常，而是记录一个 `protocol` 错误并保持原状态。
- `ACTIVITY_END`：状态改为完成/出错/取消；如果有进度且是正常完成，进度设为 1。

### 4.9 共享状态

`STATE_SNAPSHOT` 直接替换 `sharedState`；`STATE_DELTA` 用不可变 JSON Patch 应用。patch 是**原子的**：任何一个操作失败，整个 patch 都不生效，并记录错误。

### 4.10 MESSAGES_SNAPSHOT：服务端历史同步

用服务端给的完整历史**重建**消息字典和顺序，同时：

- 根据助手消息里的 `toolCalls` 补建工具调用（`upsertToolCallsFromMessage`），根据 tool 消息回填结果；
- 已有消息里只存在于客户端的分片（推理、UI、活动）会被保留，不被快照覆盖；
- 清理 run 里已不存在的消息 id。

## 5. 容错策略总结

协议数据经常不完美，reducer 的原则是“尽量接住，不要崩”：

| 情况 | 处理 |
|---|---|
| 没 START 就来 CONTENT | 自动创建消息 / 推理块 |
| 找不到的实体（更新/结束一个不存在的 id） | `patch` 直接返回原状态 |
| 重复的 START | 更新而非重复创建，分片去重 |
| 没有 runId 的事件 | 归属 `activeRunId` |
| 服务端忘发 RUN_FINISHED | `Agent` 在流结束时补发 |
| JSON Patch 失败 | 状态不变 + 记录 `protocol` 错误 |
| 工具参数不是合法 JSON | 保留原文本作为 `arguments` |

下一篇：[04 · Agent 运行时](04-agent-runtime.md)
