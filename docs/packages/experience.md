# @agx-js/experience

> 把 `AgentState` 变成**与框架无关的 UI 模型**：状态文案、能力开关（`canApprove` / `canRetry` …）、可直接绑定按钮的动作、表单字段、安全 Markdown AST。

[[toc]]

## 1. 概述

AGX 分四层：**Protocol → State → Experience → Renderer**。

| 层 | 包 | 职责 |
| --- | --- | --- |
| Protocol | `@agx-js/protocol-agui` | 把外部协议事件翻译成 AGX 事件 |
| State | `@agx-js/core` | reducer、`AgentState`、命令（`AGXCommand`） |
| **Experience** | **`@agx-js/experience`** | 由 State 推导 UI 模型 + 动作 + 文案 |
| Renderer | `@agx-js/react` / `vue` / `web-components` | 把模型画成组件 |

**为什么要“无头”的 Experience？** 一个工具调用卡片要回答的问题——“现在能不能批准？能不能重试？按钮叫什么、用什么色调？点了发什么命令？”——属于 Agent 业务逻辑，而不是视图逻辑。把它们放在 Experience 层：

- React、Vue、Web Components 共用同一套推导，行为完全一致；
- 渲染器只读字段、调 `run()`，不需要理解 `AgentState`；
- 模型在输入不变时**引用稳定**，可直接喂给 `useSyncExternalStore` / Vue `shallowRef` / Svelte store；
- 无 DOM 依赖，可在 Node / SSR / 测试中运行。

**依赖**：仅 `@agx-js/core`（运行时用到 `shallowEqual` 和若干 selector）。`sideEffects: false`，可 tree-shake。

内部实现细节见 [07 · Experience 层](../technical/07-experience-layer.md)。

## 2. 安装

```bash
pnpm add @agx-js/experience @agx-js/core
# 或 npm i @agx-js/experience @agx-js/core
```

包同时提供 ESM（`dist/index.js`）与 CJS（`dist/index.cjs`）及类型声明。

## 3. 快速开始

```ts
import { createTestAgent, fixtures } from '@agx-js/core'
import { createToolExperience } from '@agx-js/experience'

// 1. 一个不连网络的测试 Agent（生产中换成 createAgent({ adapter })）
const agent = createTestAgent()

// 2. 模拟 Agent 端事件：开始一次运行，发起一次工具调用
agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('tool_1', 'search_web', { q: 'agx' })])

// 3. 创建工具 Experience
const tool = createToolExperience({ agent, toolCallId: 'tool_1' })

const first = tool.getSnapshot()
console.log(`${first?.title} · ${first?.statusLabel} · actions=${first?.actions.map((a) => a.type).join(',')}`)
// → "Search web · Running · actions=cancel"

// 4. 订阅：只在与这个工具调用相关的状态变化时触发
const off = tool.subscribe((t) => {
  if (t) console.log(`${t.statusLabel}: ${t.resultText}`)
})

agent.receive(fixtures.text('m1', 'unrelated'))           // 不触发
agent.receive(fixtures.toolResult('tool_1', { hits: 3 })) // 触发 → 'Completed: {"hits":3}'

off()
tool.destroy()
```

任何满足 `ExperienceSource`（`getState` / `subscribe` / `dispatch`）的对象都能当 `agent` 传入，core 的 `Agent` 天然满足。

## 4. 核心概念

### 4.1 ExperienceDefinition：inputs + build

每个 Experience 都是一个纯数据定义：

```ts
interface ExperienceDefinition<P, T, I extends readonly unknown[]> {
  name: string
  inputs(state: AgentState, params: P): I                          // 依赖了哪些状态片段
  build(inputs: I, params: P, dispatch: Dispatch, state: AgentState): T // 由依赖构建模型
}
```

- `inputs` 从 state 中**挑出引用**，返回一个元组；
- `build` 只在元组**浅比较**（core 的 `shallowEqual`）发生变化时才执行；
- `build` 的第 4 个参数是完整 state，仅供偶尔读取，**它的变化不会触发重新 build**。

### 4.2 记忆化与稳定快照

core 的 reducer 是不可变更新：没变的实体保持原引用。因此 `inputs` 返回同一组引用 ⇒ 跳过 `build` ⇒ 返回**同一个对象**。由此得到两个保证：

1. `getSnapshot()` 在无关状态变化时 `===` 上一次结果（满足 React `useSyncExternalStore` 的要求）；
2. `subscribe` 的监听器只在快照引用改变时调用。

有三种使用方式：

| 函数 | 记忆化 | 用途 |
| --- | --- | --- |
| `computeExperience(def, state, params, dispatch)` | 否 | SSR、测试、一次性计算 |
| `createExperienceSelector(def, params, dispatch)` | 是 | 接入自己的 store / selector 体系 |
| `createExperience(source, def, params)` | 是 + 订阅 | 绝大多数场景；返回 `ExperienceStore` |

### 4.3 动作（ExperienceAction）

模型中的 `actions` 是“当前可用”的按钮列表，渲染器只需遍历：

```ts
interface ExperienceAction<T extends string = string> {
  type: T                 // 'approve' | 'reject' | 'retry' ...
  label: string           // 已本地化的文案
  intent: 'primary' | 'danger' | 'default'
  command: AGXCommand     // 点击时派发的命令（可用于日志/调试）
  disabled?: boolean
  run(): Promise<void>    // = dispatch(command)
}
```

不可用的动作通常**不会出现在数组中**（例外：`InterruptExperience` 在非 pending 状态下保留按钮但 `disabled: true`）。除 `actions` 外，模型还提供 `approve()` / `retry()` 等同名方法，以及 `canXxx` 布尔值，方便自定义布局。

### 4.4 控制器（Composer、Form）

Experience 是纯推导、无本地状态。**输入框草稿、附件、表单值**这类本地状态由控制器持有：`createComposer`、`createFormController`。它们暴露与 `ExperienceStore` 相同形状的 `getSnapshot()` / `subscribe()`，快照同样引用稳定。

### 4.5 文案与 i18n

所有用户可见文案集中在 `ExperienceLabels`，内置 `en`（默认）与 `zhCN`。`setExperienceLabels()` 全局切换。文案在 `build` 时读取（切换时机见第 7 节 FAQ）。

### 4.6 组件注册表

`createComponentRegistry<C>()` 把 Generative UI 的 `type`（如 `'form'`、`'chart.bar'`）映射到任意“组件”——React 组件、Vue 组件、自定义元素标签名、渲染函数均可。

## 5. API 参考

以下覆盖 `src/index.ts` 的全部导出。

### 5.1 基础（`base.ts`）

#### `ExperienceSource`

```ts
interface ExperienceSource {
  getState(): AgentState
  subscribe(listener: (state: AgentState, prev: AgentState) => void): () => void
  dispatch(command: AGXCommand): Promise<void>
}
type Dispatch = (command: AGXCommand) => Promise<void>
```

#### `defineExperience(def)`

恒等函数，仅用于类型推断（推出 `P` / `T` / `I`）。

#### `computeExperience(def, state, params, dispatch): T`

`def.build(def.inputs(state, params), params, dispatch, state)`，不做记忆化。

#### `createExperienceSelector(def, params, dispatch): (state) => T`

返回闭包，缓存上一次的 inputs 与结果；inputs 浅相等时直接返回上次结果。注意：首次调用一定会 build。

#### `createExperience(source, def, params): ExperienceStore<T>`

```ts
interface ExperienceStore<T> {
  getSnapshot(): T
  subscribe(listener: (value: T) => void): () => void
  destroy(): void
}
```

| 行为 | 说明 |
| --- | --- |
| 懒订阅 | 第一个 `subscribe` 时才订阅 source；最后一个监听器退订后自动退订 source |
| `getSnapshot()` | 无订阅者时每次调用都会按当前 state 重新选择（仍走记忆化） |
| `subscribe(listener)` | **不会**立即以当前值回调；只在快照引用变化时回调 |
| `destroy()` | 清空监听器并退订 source |

#### `Observable<T>`

控制器使用的极简可观察值：`get()`、`set(next)`（`Object.is` 相同则忽略）、`subscribe(listener)`、`size`（监听器数量）。

### 5.2 动作（`actions.ts`）

| 导出 | 说明 |
| --- | --- |
| `type ActionIntent = 'primary' \| 'danger' \| 'default'` | 视觉意图 |
| `interface ExperienceAction<T>` | 见 4.3 节 |
| `action(type, label, command, dispatch, intent = 'default', disabled = false)` | 构造一个 `ExperienceAction`，`run()` 即 `dispatch(command)` |

### 5.3 工具调用（`tool.ts`）

#### `toolExperience` / `createToolExperience({ agent, toolCallId })`

参数：`{ toolCallId: string }`。依赖：该工具调用、关联的中断（`selectInterruptForToolCall`）、关联的生成式 UI（`selectUIForToolCall`）、所属 run 的状态。工具调用不存在时快照为 `undefined`。

**`ToolExperience` 字段**

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` | `string` | 工具调用 id |
| `name` | `string` | 原始工具名 |
| `title` | `string` | `humanize(name)`，如 `search_web` → `Search web` |
| `status` | `ToolCallStatus` | `pending` / `running` / `completed` / `error` / `interrupted` / `cancelled` |
| `statusLabel` | `string` | `labels.toolStatus[status]`，缺失时回退为 status |
| `origin` | `'agent' \| 'client'` | 远端执行还是前端工具 |
| `arguments` | `unknown` | 已解析参数（流式中为部分解析） |
| `argumentsText` | `string` | 原始参数文本 |
| `isStreamingArgs` | `boolean` | `status === 'pending'` 且参数尚未结束 |
| `isRunning` | `boolean` | `pending` 或 `running` |
| `isDone` | `boolean` | `completed` / `error` / `cancelled` |
| `result` | `unknown` | 结果 |
| `resultText` | `string` | `stringifyResult(result)`；无结果时为 `''` |
| `hasResult` | `boolean` | `result !== undefined` |
| `error?` | `{ message; code? }` | 错误 |
| `approval?` | `'pending' \| 'approved' \| 'rejected'` | 审批状态 |
| `attempts` | `number` | 客户端执行次数 |
| `duration?` | `number` | ms，`finishedAt - startedAt`；未结束为 `undefined` |
| `interrupt?` | `InterruptState` | 关联的中断（任意状态） |
| `ui?` | `GenerativeUIState` | 绑定到该调用的生成式 UI |
| `toolCall` | `ToolCallState` | 原始状态 |
| `canApprove` / `canReject` | `boolean` | 见下表 |
| `canCancel` | `boolean` | 见下表 |
| `canRetry` | `boolean` | 见下表 |
| `actions` | `ExperienceAction<ToolActionType>[]` | 可用按钮 |
| `approve()` | `Promise<void>` | 派发 `TOOL_APPROVE` |
| `reject(reason?)` | `Promise<void>` | 派发 `TOOL_REJECT`（可带 `reason`） |
| `cancel()` | `Promise<void>` | 派发 `TOOL_CANCEL` |
| `retry()` | `Promise<void>` | 派发 `TOOL_RETRY` |

`type ToolActionType = 'approve' | 'reject' | 'cancel' | 'retry'`

**动作启用规则**（记 `awaiting = status === 'interrupted' || approval === 'pending' || 存在 pending 中断`）

| 动作 | 条件 | intent | 在 `actions` 中的顺序 |
| --- | --- | --- | --- |
| `reject` | `awaiting` | `danger` | 1 |
| `approve` | `awaiting` | `primary` | 2 |
| `cancel` | `status ∈ {pending, running, interrupted}` 且 **非** `awaiting`（`canCancel` 本身不排除 awaiting） | `default` | 3 |
| `retry` | `status ∈ {error, cancelled}` 且所属 run 不在 `running` 且 `approval !== 'rejected'` | `primary` | 4 |

#### `buildToolExperience(tc, interrupt, ui, runStatus, dispatch): ToolExperience`

纯构建函数，供自定义 Experience 复用。

#### `toolCallListExperience`

参数 `{ runId?: string }`；给定 `runId` 时取该 run 的 `toolCallIds`，否则取全部（`state.order.toolCalls`）。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `toolCalls` | `ToolCallState[]` | 全部（按顺序） |
| `running` | `ToolCallState[]` | `pending` / `running` |
| `awaitingApproval` | `ToolCallState[]` | 仅 `status === 'interrupted'` |
| `failed` | `ToolCallState[]` | `status === 'error'` |

没有 `createXxx` 快捷函数，用 `createExperience(agent, toolCallListExperience, { runId })`。

### 5.4 中断 / 人机协作（`interrupt.ts`）

#### `interruptExperience` / `createInterruptExperience({ agent, interruptId })`

参数 `{ interruptId: string }`；中断不存在时为 `undefined`。

**`InterruptExperience` 字段**

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` | `string` | 中断 id |
| `type` | `InterruptType` | `approval` / `input` / `form` / `choice` / 自定义 |
| `title` | `string` | 有 `title` 时 `humanize(title)`；否则 approval 用 `labels.approvalTitle`，其他用 `humanize(type)` |
| `message` | `string` | 提示文本 |
| `status` | `'pending' \| 'resolved' \| 'cancelled'` | |
| `isPending` | `boolean` | `status === 'pending'` |
| `origin` | `'agent' \| 'client'` | |
| `actions` | `ExperienceAction[]` | 每个中断 action 一个按钮，见下 |
| `fields?` | `FormField[]` | 有 `schema` 时 `normalizeFormSchema(schema)` 的结果 |
| `schema?` / `payload?` / `result?` | `unknown` | 原样透传 |
| `toolCall?` | `ToolCallState` | 关联的工具调用 |
| `isApproval` | `boolean` | `type === 'approval'` |
| `resolve(result)` | | 派发 `INTERRUPT_RESOLVE { result }` |
| `approve()` / `reject()` | | `resolve('approve')` / `resolve('reject')` |
| `submit(value)` | | `resolve(value)`，用于表单类中断 |
| `cancel()` | | 派发 `INTERRUPT_CANCEL` |

**动作生成规则**（源自 `InterruptState.actions`，其默认值由 core 的 `normalizeInterruptActions` 给出：approval → `reject`/`approve`，input/form → `cancel`/`submit`，其他 → `continue`）：

- 若有非空 `fields`（表单类），去掉 `id === 'submit'` 的按钮——提交应走表单；
- `approve` / `reject` / `cancel` 的 label 替换为本地化文案，其余使用 action 自带 `label`；
- 表单类中断的 `cancel` 派发 `INTERRUPT_CANCEL`，其余一律 `INTERRUPT_RESOLVE { result: action.id }`；
- `intent = action.variant ?? 'default'`；`disabled = !isPending`。

#### `buildInterruptExperience(it, toolCall, dispatch)`

纯构建函数。

#### `pendingInterruptsExperience` / `createPendingInterruptsExperience({ agent })`

无参数，快照为 `InterruptExperience[]`（所有 `pending` 中断）。

### 5.5 消息（`message.ts`）

#### `messageExperience` / `createMessageExperience({ agent, messageId })`

**`MessageExperience` 字段**

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` / `role` / `status` | | 来自 `MessageState` |
| `isUser` / `isAssistant` | `boolean` | 角色判断 |
| `isStreaming` | `boolean` | `status` 为 `streaming` 或 `pending` |
| `isPendingContent` | `boolean` | 流式中但尚无任何 part（显示“打字中”） |
| `text` | `string` | `getMessageText(m)` 纯文本 |
| `parts` | `MessagePart[]` | 渲染用的分段，见下 |
| `toolCallIds` | `string[]` | 消息中的工具调用 |
| `runId?` / `createdAt` / `name?` / `error?` / `metadata?` | | 透传 |
| `isLatest` | `boolean` | 是否为最后一条可见（跳过 `tool` 角色和 `metadata.hidden`）且为 assistant 的消息 |
| `canRetry` | `boolean` | assistant + `isLatest` + 有 run 且 run 已结束（completed/error/cancelled） |
| `canCancel` | `boolean` | assistant + 流式中 + run 处于 `running` |
| `actions` | `ExperienceAction<'retry' \| 'stop'>[]` | `retry`（default）、`stop`（danger） |
| `retry()` / `cancel()` | | `RUN_RETRY` / `RUN_CANCEL`（带 `runId`） |

**`MessagePart`**（每项都有稳定的 `key`，可作列表 key）

| `type` | 额外字段 | 说明 |
| --- | --- | --- |
| `text` | `text` | 空文本会被跳过 |
| `reasoning` | `id, text, title?, isStreaming, durationMs?, label` | `label` 为 “Thinking…” 或 “Thought for {seconds}s”（秒数至少 1；流式时以当前时间计算时长） |
| `tool-call` | `toolCallId` | 用 `createToolExperience` 渲染 |
| `ui` | `uiId` | 用 `createGenerativeUIExperience` 渲染 |
| `activity` | `activityId` | 用 `createActivityExperience` 渲染 |
| `image` | `url, alt?, mimeType?` | |
| `file` | `name, url?, mimeType?, size?` | |
| `data` | `data` | |

#### `messageParts(content, now = Date.now()): MessagePart[]`、`buildMessageExperience(m, run, isLatest, dispatch)`

纯函数，供自定义渲染复用。

#### `messageListExperience` / `createMessageListExperience({ agent, ...VisibleMessageOptions })`

参数即 core 的 `VisibleMessageOptions`：`includeTool?`、`includeSystem?`、`includeHidden?`（默认都不包含）。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `messages` | `MessageState[]` | 可见消息 |
| `messageIds` | `string[]` | 对应 id |
| `isEmpty` | `boolean` | 无可见消息 |
| `isRunning` / `isWaiting` | `boolean` | 来自 `state.status` |
| `showTypingIndicator` | `boolean` | 正在运行，且活跃 run 中还没有内容非空的 assistant 消息 |
| `emptyLabel` | `string` | `labels.emptyList` |

### 5.6 活动与推理（`activity.ts`）

#### `activityExperience` / `createActivityExperience({ agent, activityId })`

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` / `type` / `status` | | 来自 `ActivityState` |
| `title` | `string` | `activity.title` → `content.title` → `humanize(type)` |
| `isActive` | `boolean` | `status === 'running'` |
| `progress?` | `number` | 0..1；`activity.progress` → `content.progress`；`undefined` 表示不确定进度 |
| `progressPercent?` | `number` | 夹到 [0,1] 后 ×100 取整 |
| `message?` | `string` | `content.message` / `text` / `description` / `query` 中第一个 |
| `items` | `ActivityItem[]` | 见 `extractItems` |
| `content` | `Record<string, unknown>` | 原始内容 |
| `duration?` | `number` | 结束后的耗时 ms |
| `activity` | `ActivityState` | 原始状态 |

`ActivityItem = { id; title; status?; detail? }`

#### `extractItems(content): ActivityItem[]`

依次从 `items` / `steps` / `tasks` / `todos` / `results` / `sources` 中取第一个存在的字段（需为数组）。字符串元素直接作 title；对象元素：

- `id`：`id` 或下标；
- `title`：`title` → `name` → `content` → `label` → `url` → `#序号`；
- `status`：`status`，或 `done/completed === true` 时为 `'completed'`；
- `detail`：`detail` → `description` → `snippet` → `url`。

#### `buildActivityExperience(a)`

纯函数。

#### `activityListExperience`

参数 `{ runId?: string; activeOnly?: boolean; types?: string[] }`，快照为 `ActivityExperience[]`。没有 `createXxx` 快捷函数。

#### `reasoningExperience`

参数 `{ messageId: string; reasoningId: string }`，快照 `ReasoningExperience | undefined`：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` / `messageId` / `text` / `title?` | | |
| `isStreaming` | `boolean` | |
| `durationMs?` | `number` | 仅在有 `startedAt` 与 `finishedAt` 时给出（与 `messageParts` 不同，流式中为 `undefined`） |
| `label` | `string` | 同 `MessagePart` 的 reasoning label |

### 5.7 任务与进度（`task.ts`）

#### `taskExperience` / `createTaskExperience({ agent, runId? })`

run 选择：`runId` → 当前活跃 run → 最后一个 run。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `runId?` / `runStatus?` | | 所选 run |
| `tasks` | `TaskItem[]` | 见 `buildTasks` |
| `current?` | `TaskItem` | 第一个 `running` 的任务 |
| `completedCount` / `totalCount` | `number` | |
| `progress?` | `number` | `completed / total`；无任务时 `undefined` |
| `isActive` | `boolean` | run 处于 `running` |

`TaskItem = { id; title; status: TaskStatus; durationMs?; source: 'step' | 'plan' }`，`TaskStatus = 'pending' | 'running' | 'completed' | 'error'`。

#### `buildTasks(run, activities): TaskItem[]`

1. 若 run 的活动中存在类型为 `plan` / `tasks` / `todo` / `todos` / `task` / `checklist` 的活动，取**最后一个**，用 `extractItems` 得到任务，状态归一化：`done/complete/completed/success/finished` → completed；`running/in_progress/in-progress/active/working` → running；`error/failed/failure` → error；其他 → pending；
2. 否则使用 run 的 `steps`（`source: 'step'`，title 为 `humanize(step.name)`）。

#### `progressExperience` / `createProgressExperience({ agent })`

`ProgressExperience = { isActive; isIndeterminate; value?; label? }`

- 非运行状态或无活跃 run：`{ isActive: false, isIndeterminate: false }`；
- 优先取最近一个 `running` 且带 `progress` 的活动（label 为活动 title 或 `humanize(type)`）；
- 否则按任务完成比例（label 为当前任务 title）；
- 都没有：`isIndeterminate: true`。

### 5.8 Agent 状态与错误（`agent.ts`）

#### `agentExperience` / `createAgentExperience({ agent })`

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `status` | `AgentStatus` | `initializing` / `connecting` / `idle` / `running` / `waiting` / `completed` / `error` / `disconnected` |
| `statusLabel` | `string` | `labels.status[status]` |
| `connection` / `session` | | 透传 |
| `isRunning` / `isWaiting` | `boolean` | |
| `isIdle` | `boolean` | `idle` 或 `completed` |
| `isBusy` | `boolean` | `running` / `waiting` / `connecting` |
| `hasError` | `boolean` | `status === 'error'` |
| `activeRunId?` | `string` | |
| `pendingInterruptCount` | `number` | |
| `lastError?` | `AGXError` | `state.errors` 最后一项 |
| `canCancel` | `boolean` | `running` 或 `waiting` |
| `canRetry` | `boolean` | 最后一个 run 为 `error` 且其 `error.recoverable` 不为 `false` |
| `actions` | `ExperienceAction<'stop' \| 'retry' \| 'reset'>[]` | `stop`(danger, 当 canCancel)、`retry`(primary, 当 canRetry)、`reset`(default, **始终存在**) |
| `cancel()` / `retry()` / `reset()` | | `RUN_CANCEL` / `RUN_RETRY { runId: lastRun.id }` / `SESSION_RESET` |

#### `errorExperience` / `createErrorExperience({ agent })`

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `errors` | `ErrorItemExperience[]` | 每个 `AGXError` 展开，并加上下列成员 |
| `latest?` | `ErrorItemExperience` | 最后一个 |
| `hasErrors` | `boolean` | |
| `dismissAll()` | | `ERROR_DISMISS`（不带 id） |

`ErrorItemExperience extends AGXError`，额外：`canRetry`（`recoverable` 且关联 run 处于 `error`）、`dismiss()`（`ERROR_DISMISS { errorId }`）、`retry()`（先 dismiss，若 `canRetry` 再 `RUN_RETRY`）。

### 5.9 生成式 UI（`generative-ui.ts`）

#### `generativeUIExperience` / `createGenerativeUIExperience({ agent, uiId })`

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` / `type` / `status` | | `type` 如 `form` / `card` / `table` / 自定义 |
| `isActive` | `boolean` | `status === 'active'` |
| `props` | `Record<string, unknown>` | |
| `schema?` / `value?` | `unknown` | |
| `fields?` | `FormField[]` | 有 `schema` 时归一化；为空数组时为 `undefined` |
| `title?` | `string` | `props.title`（字符串时） |
| `description?` | `string` | `props.description` → `props.message` |
| `submitLabel?` | `string` | `props.submitLabel` |
| `toolCallId?` / `interruptId?` | `string` | 来源 |
| `ui` | `GenerativeUIState` | 原始状态 |
| `submit(value)` / `update(value)` / `cancel()` | | `UI_SUBMIT` / `UI_UPDATE` / `UI_CANCEL` |

### 5.10 Composer 控制器（`composer.ts`）

#### `createComposer(options): ComposerController`

**`ComposerOptions`**

| 选项 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `agent` | `ExperienceSource` | 必填 | |
| `allowSendWhileRunning` | `boolean` | `false` | 运行中是否允许发送 |
| `allowSendWhileWaiting` | `boolean` | `false` | 等待中断时是否允许发送 |
| `placeholder` | `string` | `labels.composer.placeholder` | 仅空闲时使用 |
| `initialValue` | `string` | `''` | |
| `maxLength` | `number` | — | `setValue` 时截断 |
| `transform` | `(content: MessageContent[]) => MessageContent[]` | — | 发送前改写内容 |

**`ComposerSnapshot`**

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `value` | `string` | 草稿 |
| `attachments` | `ComposerAttachment[]` | 附件 |
| `status` / `isRunning` / `isWaiting` | | 来自 agent |
| `disabled` | `boolean` | 运行中（未允许）或等待中（未允许） |
| `canSubmit` | `boolean` | 有内容（trim 后非空文本或有附件）且未 `disabled` 且非 `connecting` |
| `canStop` | `boolean` | `isRunning` |
| `placeholder` | `string` | 运行中 → `placeholderRunning`；等待 → `placeholderWaiting`；否则 `options.placeholder ?? placeholder` |
| `submitLabel` / `stopLabel` | `string` | `actions.send` / `actions.stop` |

`ComposerAttachment = { id; name; mimeType?; size?; url?; data? }`（`url` 可为 http(s)/blob:/data:，`data` 为 base64）。

**`ComposerController` 方法**

| 方法 | 说明 |
| --- | --- |
| `getSnapshot()` / `subscribe(l)` | 快照仅在某个字段变化时更新 |
| `setValue(value)` | 设置草稿（应用 `maxLength`） |
| `addAttachment(a)` | 未给 `id` 时自动生成 `att_N` |
| `removeAttachment(id)` | |
| `clear()` | 清空文本与附件 |
| `submit(): Promise<boolean>` | `canSubmit` 为假时返回 `false`；否则组装内容、清空草稿、派发 `MESSAGE_SEND`（**不等待** run 完成）并返回 `true` |
| `stop()` | 派发 `RUN_CANCEL` |
| `handleKeyDown(e)` | Enter 提交；Shift+Enter、`isComposing`、`keyCode === 229`（IME）不处理。返回 `true` 时调用方应 `preventDefault()` |
| `destroy()` | 退订 agent |

`submit` 组装规则：trim 后的文本 → `{ type: 'text' }`；`mimeType` 以 `image/` 开头且有 `url` 或 `data` 的附件 → `{ type: 'image', url: url ?? 'data:<mime>;base64,<data>', mimeType, alt: name }`；其余 → `{ type: 'file', name, url, data, mimeType, size }`；最后应用 `transform`。

#### `fileToAttachment(file): Promise<Omit<ComposerAttachment, 'id'>>`

把浏览器 `File`（或任意具备 `name/type/size/arrayBuffer()` 的对象）读成 base64 `data`；`mimeType` 缺省为 `application/octet-stream`。Node 环境下回退到 `Buffer`。

### 5.11 表单（`form.ts`）

#### Schema 格式（`normalizeFormSchema(schema): FormField[]`）

支持四种写法：

```ts
// 1. 速记：'?' 结尾表示可选，数组表示下拉
{ name: 'string', bio: 'text?', role: ['admin', 'user'] }
// 2. JSON Schema
{ type: 'object', properties: { email: { type: 'string', format: 'email' } }, required: ['email'] }
// 3. 字段数组
[{ name: 'email', type: 'email', required: true }]
// 4. 包装
{ fields: [/* 同 3 */] }
```

**`FormFieldType`**：`string` `text` `number` `integer` `boolean` `select` `multiselect` `date` `datetime` `email` `url` `password` `json`

速记/字段类型别名：`str`→string，`textarea`→text，`float`→number，`int`→integer，`bool`/`checkbox`→boolean，`date-time`→datetime，`uri`→url，`object`/`array`→json；未知类型 → string。

**JSON Schema 映射**

| JSON Schema | FormField |
| --- | --- |
| `enum`（+ `x-enumNames` / `enumNames` 作 label） | `select` |
| `oneOf: [{ const, title }]` | `select` |
| `type: 'array'` + `items.enum` | `multiselect` |
| `integer` / `number` / `boolean` | 同名 |
| `object` / 其他 `array` | `json` |
| `string` + `format: date / date-time / email / uri 或 url / password` | `date` / `datetime` / `email` / `url` / `password` |
| `string` + `format: 'textarea'` 或 `x-widget: 'textarea'` 或 `maxLength > 200` | `text` |
| `title` | `label`（缺省为 `humanize(name)`） |
| `x-placeholder` / `placeholder` / `examples[0]` | `placeholder` |
| `minimum`（或 `exclusiveMinimum`）/ `maximum`（或 `exclusiveMaximum`）/ `multipleOf` | `min` / `max` / `step`（exclusive 按包含处理） |
| `minLength` / `maxLength` / `pattern` / `readOnly` / `default` / `description` | 同名 |
| `type: [..., 'null']` | 取非 null 的那个类型 |

JSON Schema 中 `required` 数组决定必填；**字段数组**写法默认必填，除非 `required: false` 或 `optional: true`；字段数组写法使用 `label`/`title`、`options`/`enum`、`min`/`max`/`step` 等键，有 `options` 时 string/number 类型变为 `select`。速记 map 中值为对象时：带 `properties`，或 `type` 为 `integer/number/boolean/array/object` 且无 `label` 的按 JSON Schema 属性解析（此时 `required: true` 才必填），否则按字段解析。

**`FormField`**

| 字段 | 类型 |
| --- | --- |
| `name` / `label` | `string` |
| `type` | `FormFieldType` |
| `required` | `boolean` |
| `description?` / `placeholder?` / `pattern?` | `string` |
| `default?` | `unknown` |
| `options?` | `FormFieldOption[]`（`{ value: string \| number \| boolean; label: string }`） |
| `min?` / `max?` / `step?` / `minLength?` / `maxLength?` | `number` |
| `readOnly?` | `boolean` |

#### 辅助函数

| 函数 | 说明 |
| --- | --- |
| `defaultFormValues(fields, initial?)` | 取值优先级：`initial[name]` → `default` → boolean 为 `false`、multiselect 为 `[]`、其他 `''` |
| `coerceFormValues(fields, values)` | 字符串→类型化：number/integer（integer 取 `Math.trunc`，非数字保留原值）、boolean（`true`/`'true'`/`'on'`/`1`）、json（`JSON.parse`，失败保留原值）、select（匹配回选项原始类型）。空值：boolean→`false`、multiselect→`[]`、可选字段省略 |
| `validateForm(fields, values): Record<string, string>` | 返回 `name → 错误文案` |

**校验规则**（按顺序，每字段只报一个错误；文案来自 `labels.validation`）

1. 空值（`undefined` / `null` / `''` / 空数组）：必填且非 boolean → `required`；否则跳过其余规则；
2. number / integer：非数字 → `number`；`< min` → `min`；`> max` → `max`；
3. 字符串值：`minLength` → `maxLength` → `pattern`（`new RegExp(pattern)`）→ email（`x@y.z`）→ url（需 `scheme://`）→ json（可解析）。

#### `createFormController(schemaOrFields, options?): FormController`

`schemaOrFields` 若已是 `FormField[]`（每项都有 `label` 和 `required`）则直接使用，否则先 `normalizeFormSchema`。`options`：`initialValues?: unknown`、`onChange?: (values) => void`（`setValue` / `setValues` 后调用，参数为原始值）。

**`FormSnapshot`**

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `fields` | `FormField[]` | |
| `values` | `Record<string, unknown>` | 原始值 |
| `errors` | `Record<string, string>` | 只包含**已触碰**或**已尝试提交**后的错误 |
| `touched` | `Record<string, boolean>` | |
| `isValid` | `boolean` | 基于全部字段（含未触碰）的校验结果 |
| `isDirty` | `boolean` | 与初始值 JSON 比较 |
| `submitted` | `boolean` | 是否调用过 `validate()` / `submit()` |

**`FormController` 方法**

| 方法 | 说明 |
| --- | --- |
| `getSnapshot()` / `subscribe(l)` | |
| `setValue(name, value)` | 设置并标记 touched |
| `setValues(values)` | 合并设置，**不**标记 touched |
| `touch(name)` | 标记 touched（适合 blur） |
| `validate(): boolean` | 标记 submitted，返回 `isValid` |
| `submit()` | 标记 submitted；成功返回 `{ ok: true, value: 已 coerce 的值 }`，失败 `{ ok: false, errors }` |
| `reset(values?)` | 回到初始值（或以 `values` 为初始值计算），清空 touched/submitted |

### 5.12 文案（`labels.ts`）

**`ExperienceLabels`**

| 键 | 内容 |
| --- | --- |
| `status` | `Record<AgentStatus 字符串, string>` |
| `toolStatus` | `Record<ToolCallStatus 字符串, string>` |
| `actions` | `approve` `reject` `cancel` `retry` `send` `stop` `submit` `dismiss` `copy` `reset` |
| `composer` | `placeholder` `placeholderRunning` `placeholderWaiting` |
| `reasoning` | `thinking`、`thought`（含 `{seconds}`） |
| `emptyList` | 空会话提示 |
| `approvalTitle` | 审批中断默认标题 |
| `validation` | `required` `number` `min`(`{min}`) `max`(`{max}`) `minLength`(`{minLength}`) `maxLength`(`{maxLength}`) `pattern` `email` `url` `json` |

| 导出 | 说明 |
| --- | --- |
| `en` / `zhCN` | 内置语言包 |
| `getExperienceLabels()` | 当前文案 |
| `setExperienceLabels(labels)` | 接受深度 Partial；**总是深合并到 `en` 上**（不是当前语言包）。数组整体替换 |
| `formatLabel(template, vars)` | 替换 `{name}`；缺失变量保留原样 |
| `humanize(name)` | `search_web` → `Search web`，`getWeather` → `Get weather`（`_ - .` 与驼峰拆分、小写、首字母大写） |

### 5.13 组件注册表（`registry.ts`）

`createComponentRegistry<C>(initial: Record<string, C> = {}, fallback?: C): ComponentRegistry<C>`

| 方法 | 说明 |
| --- | --- |
| `register(type, component)` | 注册/覆盖；返回注销函数（仅当该 type 仍是这个组件时才删除） |
| `get(type)` / `has(type)` | 精确查找 |
| `types()` | 已注册 key 列表 |
| `resolve(type)` | 见下 |

> 注：注册表没有 `resolveByName`，解析方法就是 `resolve`。

**`resolve` 匹配规则**：

1. 精确匹配 `type`（值为假值时视为未命中）；
2. 按**注册顺序**遍历以 `*` 结尾的模式，`type` 以去掉 `*` 后的前缀开头即命中（`'chart.*'` 匹配 `'chart.bar'`；`'*'` 匹配一切）；第一个命中者胜出；
3. 返回 `fallback`（可能为 `undefined`）。

### 5.14 安全 Markdown（`markdown.ts`）

面向 LLM 输出的小型、容忍流式截断的解析器，产出纯数据 AST；渲染器自行映射为元素，**无需 `innerHTML`**。

**块级节点 `MdBlock`**

| `type` | 字段 | 说明 |
| --- | --- | --- |
| `paragraph` | `children: MdInline[]` | 连续非空行合并，单换行变空格 |
| `heading` | `level: 1–6, children` | `# ...`，去掉尾部 `#` |
| `code` | `lang?, text, open` | ```` ``` ```` 或 `~~~` 围栏；**`open: true` 表示围栏未闭合（流式中）** |
| `list` | `ordered, start?, items: MdBlock[][]` | `-` `*` `+` 或 `1.` `1)`；每个 item 递归解析为块 |
| `blockquote` | `children: MdBlock[]` | `>` 行，递归解析 |
| `hr` | — | `---` / `***` / `___` |

**行内节点 `MdInline`**

| `type` | 字段 | 语法 |
| --- | --- | --- |
| `text` | `text` | 普通文本（`\` 转义） |
| `code` | `text` | `` `x` `` |
| `strong` | `children` | `**x**` / `__x__` |
| `em` | `children` | `*x*` / `_x_`（`snake_case_name` 中的下划线不会被当作强调） |
| `del` | `children` | `~~x~~` |
| `link` | `href, children` | `[t](url)`、裸 `http(s)://` 自动链接 |
| `br` | — | 行尾两个空格 + 换行 |

**安全规则**：

- `isSafeUrl(url)`：只允许 `http:`、`https:`、`mailto:`、`tel:`、`#`、`/` 开头（忽略大小写、先 trim）；
- 不安全的链接（如 `javascript:`）**降级为纯文本**，只保留链接文字；
- 不支持原始 HTML——`<script>` 之类按普通文本输出，渲染时用 textContent / 框架文本插值即可保证安全；
- 不支持图片、表格。

| 函数 | 说明 |
| --- | --- |
| `parseMarkdown(src): MdBlock[]` | 块级解析（`\r\n` 归一化） |
| `parseInline(src): MdInline[]` | 只解析行内 |
| `inlineToText(nodes): string` | 行内节点转纯文本（`br` → `\n`），用于标题锚点、aria-label |
| `isSafeUrl(url): boolean` | URL 白名单检查 |

## 6. 场景示例

以下示例均已在仓库中用 `tsc --noEmit` 类型检查，非 DOM 示例已用 vitest 实际运行。

### 6.1 原生 DOM 工具卡片

```ts
import { createTestAgent, fixtures } from '@agx-js/core'
import { createToolExperience, type ToolExperience } from '@agx-js/experience'

function renderToolCard(root: HTMLElement, t: ToolExperience | undefined) {
  root.replaceChildren()
  if (!t) return
  const card = document.createElement('section')
  card.className = `tool-card tool-card--${t.status}`

  const header = document.createElement('header')
  header.textContent = `${t.title} · ${t.statusLabel}`
  card.append(header)

  const args = document.createElement('pre')
  args.textContent = t.argumentsText // 用 textContent，永远不要 innerHTML
  card.append(args)

  if (t.hasResult) {
    const result = document.createElement('pre')
    result.textContent = t.resultText
    card.append(result)
  }
  if (t.error) {
    const err = document.createElement('p')
    err.className = 'tool-card__error'
    err.textContent = t.error.message
    card.append(err)
  }

  const bar = document.createElement('footer')
  for (const a of t.actions) {
    const btn = document.createElement('button')
    btn.textContent = a.label
    btn.dataset.intent = a.intent // primary / danger / default → 交给 CSS
    btn.disabled = !!a.disabled
    btn.onclick = () => void a.run()
    bar.append(btn)
  }
  card.append(bar)
  root.append(card)
}

export function mountToolCard(root: HTMLElement) {
  const agent = createTestAgent()
  agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'delete_file', { path: '/tmp/a' })])
  agent.receive(fixtures.interrupt({ id: 'i1', message: 'Delete /tmp/a?', toolCallId: 't1' }))

  const exp = createToolExperience({ agent, toolCallId: 't1' })
  renderToolCard(root, exp.getSnapshot()) // subscribe 不会立即回调，先手动渲染一次
  const off = exp.subscribe((t) => renderToolCard(root, t))
  return () => {
    off()
    exp.destroy()
  }
}
```

此时卡片显示 “Delete file · Needs approval”，按钮为 Reject（danger）、Approve（primary）。

### 6.2 用 `defineExperience` 自定义 Experience

```ts
import { createTestAgent, fixtures, type ToolCallState } from '@agx-js/core'
import {
  action, computeExperience, createExperience, createExperienceSelector,
  defineExperience, getExperienceLabels, type ExperienceAction,
} from '@agx-js/experience'

export interface RunSummary {
  runId?: string
  toolCount: number
  failedTools: string[]
  canRetry: boolean
  actions: ExperienceAction<'retry'>[]
}

export const runSummaryExperience = defineExperience({
  name: 'run-summary',
  // inputs 只返回 state 中已有的引用 —— 不要在这里 new 对象/数组
  inputs: (state, p: { runId: string }) => [state.runs[p.runId], state.toolCalls] as const,
  build: ([run, toolCalls], p, dispatch): RunSummary => {
    const calls = (run?.toolCallIds ?? []).map((id) => toolCalls[id]).filter((t): t is ToolCallState => !!t)
    const failed = calls.filter((t) => t.status === 'error')
    const canRetry = run?.status === 'error'
    const retryCmd = { type: 'RUN_RETRY', runId: p.runId } as const
    return {
      runId: run?.id,
      toolCount: calls.length,
      failedTools: failed.map((t) => t.name),
      canRetry,
      actions: canRetry ? [action('retry', getExperienceLabels().actions.retry, retryCmd, dispatch, 'primary')] : [],
    }
  },
})

const agent = createTestAgent()
agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'search', {}, { result: 'ok' })])

// 方式 1：live store
const summary = createExperience(agent, runSummaryExperience, { runId: 'r1' })
summary.subscribe((s) => console.log(`tools=${s.toolCount}`))
agent.receive({ type: 'TOOL_CALL_STARTED', payload: { toolCallId: 't2', name: 'fetch' } }) // → tools=2

// 方式 2：一次性计算（SSR / 测试）
const once = computeExperience(runSummaryExperience, agent.getState(), { runId: 'r1' }, (c) => agent.dispatch(c))

// 方式 3：记忆化 selector，接入你自己的 store
const select = createExperienceSelector(runSummaryExperience, { runId: 'r1' }, (c) => agent.dispatch(c))
select(agent.getState()) === select(agent.getState()) // true
```

### 6.3 表单 schema 与校验

```ts
import { createFormController, normalizeFormSchema } from '@agx-js/experience'

const form = createFormController(
  {
    type: 'object',
    required: ['name', 'email', 'seats'],
    properties: {
      name: { type: 'string', title: '姓名', minLength: 2 },
      email: { type: 'string', format: 'email' },
      seats: { type: 'integer', minimum: 1, maximum: 50, default: 5 },
      plan: { type: 'string', enum: ['free', 'pro'], 'x-enumNames': ['免费版', '专业版'] },
      agree: { type: 'boolean' },
    },
  },
  { onChange: (values) => console.log('change', values) },
)

form.getSnapshot().fields.map((f) => `${f.name}:${f.type}${f.required ? '*' : ''}`)
// → name:string* email:email* seats:integer* plan:select agree:boolean

const r1 = form.submit()
if (!r1.ok) console.log(r1.errors) // { name: 'This field is required', email: 'This field is required' }

form.setValue('name', 'Ada')
form.setValue('email', 'ada@example.com')
form.setValue('seats', '12') // DOM 输入的字符串
const r2 = form.submit()
if (r2.ok) console.log(r2.value)
// → { name: 'Ada', email: 'ada@example.com', seats: 12, agree: false }（可选且为空的 plan 被省略）

// 速记写法
normalizeFormSchema({ city: 'string', note: 'text?', level: ['low', 'high'] })
// → city:string(必填)  note:text(可选)  level:select(必填)
```

### 6.4 Composer：附件与提交

```ts
import { createTestAgent, echoHandler } from '@agx-js/core'
import { createComposer, fileToAttachment } from '@agx-js/experience'

const agent = createTestAgent({ handler: echoHandler() })
const composer = createComposer({
  agent,
  maxLength: 2000,
  // 发送前改写内容
  transform: (content) => [...content, { type: 'text', text: '\n(sent from docs demo)' }],
})
composer.subscribe((s) => console.log(`canSubmit=${s.canSubmit} canStop=${s.canStop} ${s.placeholder}`))

composer.setValue('帮我总结这张图')
composer.addAttachment({ name: 'chart.png', mimeType: 'image/png', url: 'https://example.com/chart.png' }) // → image part
composer.addAttachment({ name: 'notes.txt', mimeType: 'text/plain', data: btoa('hello') })               // → file part

const sent = await composer.submit() // true；草稿已清空，状态变为 running → canStop=true
await agent.waitForIdle()
composer.destroy()

/** 浏览器里把 textarea 和文件选择框绑到 composer */
export function bindComposerDom(textarea: HTMLTextAreaElement, fileInput: HTMLInputElement, c: ReturnType<typeof createComposer>) {
  textarea.addEventListener('input', () => c.setValue(textarea.value))
  textarea.addEventListener('keydown', (e) => {
    if (c.handleKeyDown(e)) e.preventDefault() // Enter 发送，Shift+Enter 换行，IME 输入中不发送
  })
  fileInput.addEventListener('change', async () => {
    for (const file of Array.from(fileInput.files ?? [])) c.addAttachment(await fileToAttachment(file))
    fileInput.value = ''
  })
  return c.subscribe((s) => {
    if (textarea.value !== s.value) textarea.value = s.value
    textarea.placeholder = s.placeholder
    textarea.disabled = s.disabled
  })
}
```

### 6.5 切换到中文与自定义语言包

```ts
import { createTestAgent, fixtures } from '@agx-js/core'
import {
  createToolExperience, en, formatLabel, getExperienceLabels,
  setExperienceLabels, zhCN, type ExperienceLabels,
} from '@agx-js/experience'

// 完整的自定义语言包：从 en 出发，类型检查保证结构完整
export const ja: ExperienceLabels = {
  ...en,
  status: { ...en.status, idle: '準備完了', running: '実行中…', waiting: '操作待ち' },
  toolStatus: { ...en.toolStatus, running: '実行中', completed: '完了', interrupted: '承認待ち' },
  actions: { ...en.actions, approve: '許可', reject: '拒否', cancel: 'キャンセル' },
}

setExperienceLabels(zhCN) // 在创建 Experience 之前切换
const agent = createTestAgent()
agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'search_web', {})])
createToolExperience({ agent, toolCallId: 't1' }).getSnapshot()!.statusLabel // '运行中'

// 在中文基础上改一个词：要把 zhCN 一起传进去，因为部分覆盖总是合并到 en 上
setExperienceLabels({ ...zhCN, actions: { ...zhCN.actions, approve: '同意' } })
getExperienceLabels().actions.approve // '同意'

setExperienceLabels(ja)
createToolExperience({ agent, toolCallId: 't1' }).getSnapshot()!.statusLabel // '実行中'

formatLabel(zhCN.reasoning.thought, { seconds: 3 }) // '已思考 3 秒'
```

### 6.6 自己渲染 Markdown AST

把 AST 转成 HTML 字符串（例如服务端渲染）。所有文本都经过转义，链接已被解析器过滤：

```ts
import { inlineToText, parseMarkdown, type MdBlock, type MdInline } from '@agx-js/experience'

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function inline(nodes: MdInline[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text': return esc(n.text)
        case 'code': return `<code>${esc(n.text)}</code>`
        case 'strong': return `<strong>${inline(n.children)}</strong>`
        case 'em': return `<em>${inline(n.children)}</em>`
        case 'del': return `<del>${inline(n.children)}</del>`
        case 'link': return `<a href="${esc(n.href)}" rel="noopener noreferrer" target="_blank">${inline(n.children)}</a>`
        case 'br': return '<br>'
      }
    })
    .join('')
}

export function renderBlocks(blocks: MdBlock[]): string {
  return blocks
    .map((b) => {
      switch (b.type) {
        case 'paragraph': return `<p>${inline(b.children)}</p>`
        case 'heading': return `<h${b.level} id="${esc(inlineToText(b.children))}">${inline(b.children)}</h${b.level}>`
        case 'code': return `<pre data-lang="${esc(b.lang ?? '')}" data-open="${b.open}"><code>${esc(b.text)}</code></pre>`
        case 'list': {
          const tag = b.ordered ? 'ol' : 'ul'
          const start = b.ordered && b.start !== undefined && b.start !== 1 ? ` start="${b.start}"` : ''
          return `<${tag}${start}>${b.items.map((item) => `<li>${renderBlocks(item)}</li>`).join('')}</${tag}>`
        }
        case 'blockquote': return `<blockquote>${renderBlocks(b.children)}</blockquote>`
        case 'hr': return '<hr>'
      }
    })
    .join('')
}

renderBlocks(parseMarkdown('## 结果\n\n**3** 条命中，见 [文档](https://agx.dev)\n\n```ts\nconst a = 1'))
// → <h2 id="结果">结果</h2><p><strong>3</strong> 条命中，见 <a href="https://agx.dev" ...>文档</a></p>
//   <pre data-lang="ts" data-open="true"><code>const a = 1</code></pre>   ← 未闭合围栏，流式中
```

在 DOM 中渲染时，同样的 `switch` 改为 `document.createElement` + `textContent` 即可，完全不需要 `innerHTML`。

### 6.7 在其他框架中使用（Svelte store 契约）

`ExperienceStore` 与 Svelte store 只差一点：Svelte 要求订阅时立即回调当前值。包一层即可，Solid（`from`）、Angular signals、Lit 等同理：

```ts
import { createTestAgent, fixtures } from '@agx-js/core'
import { createAgentExperience, createMessageListExperience, type ExperienceStore } from '@agx-js/experience'

/** Svelte store 契约：subscribe(run) 立即以当前值调用一次，返回 unsubscribe */
export function toReadable<T>(store: ExperienceStore<T>) {
  return {
    subscribe(run: (value: T) => void): () => void {
      run(store.getSnapshot())
      return store.subscribe(run)
    },
  }
}

const agent = createTestAgent()
export const status = toReadable(createAgentExperience({ agent }))
export const list = toReadable(createMessageListExperience({ agent }))

status.subscribe((a) => console.log(a.statusLabel, a.actions.map((x) => x.type)))
// → Ready ['reset']
agent.receive(fixtures.runStarted('r1'))
// → Working… ['stop', 'reset']
```

在 `.svelte` 组件中即可写 `$status.statusLabel`、`#each $list.messageIds as id` 等。

## 7. 注意事项 / FAQ

**不要在 `inputs` 中创建新对象。** `inputs` 的结果做浅比较，`[state.messages[id], { foo: 1 }]` 或 `state.runs[id]?.steps.map(...)` 每次都是新引用，会导致每次 state 变化都重新 build、快照永远不稳定（React 中可能引发无限渲染）。把计算放到 `build` 里，`inputs` 只挑引用或原始值；需要派生数组时用 core 中带缓存的 selector（如 `selectVisibleMessages`、`selectPendingInterrupts`）。

**`build` 中读取 `state`（第 4 个参数）的部分不会触发更新。** 如果模型依赖它，就必须把它放进 `inputs`。

**`subscribe` 不会立即回调。** 首次渲染请先 `getSnapshot()`（见 6.1、6.7）。

**切换语言不会刷新已有快照。** 文案在 `build` 时读取，而语言变化不属于 `inputs`；已存在的 Experience 要等相关状态变化后才会使用新文案，Composer 也要等下一次 `refresh`。建议在应用启动、创建 Experience 之前调用 `setExperienceLabels`；运行时切换语言时重建 Experience（各渲染器包通常以 key/重新挂载的方式实现）。

**`setExperienceLabels` 的部分覆盖基于 `en`。** `setExperienceLabels(zhCN)` 后再 `setExperienceLabels({ actions: { approve: '同意' } })` 会让其余文案回到英文。要在中文基础上修改，传 `{ ...zhCN, ... }`（见 6.5）。文案是全局单例，SSR 多语言并发时需注意。

**快照可能是 `undefined`。** 单实体 Experience（tool / message / interrupt / activity / generative-ui / reasoning）在实体不存在时返回 `undefined`，id 先于事件到达时很常见。

**记得 `destroy()`。** `createExperience` 在最后一个监听器退订时会自动断开；Composer 在创建时就订阅了 agent，必须调用 `destroy()`。

**Composer 的 `submit()` 不等待 run 结束**，也不会把派发错误抛给调用方——错误会进入 `state.errors`，用 `createErrorExperience` 展示。

**表单错误何时出现？** 只有 `setValue`/`touch` 过的字段、或调用过 `validate()`/`submit()` 后才出现在 `errors`；`isValid` 始终反映全部字段。

**Markdown 不是完整 CommonMark。** 不支持 HTML、图片、表格、嵌套强调等；只覆盖 LLM 常用子集。不安全链接降级为纯文本时，链接括号内的内容若含 `)`（如 `javascript:alert(1)`），多余的 `)` 会作为文本残留。

## 8. 相关文档

技术文档（内部实现）：

- [01 · 架构总览](../technical/01-architecture.md)
- [02 · 状态模型](../technical/02-state-model.md)
- [03 · 事件与 reducer](../technical/03-events-and-reducer.md)
- [05 · Store、Selector 与中间件](../technical/05-store-selectors-middleware.md)
- [07 · Experience 层](../technical/07-experience-layer.md)
- [08 · 渲染器](../technical/08-renderers.md)
- [10 · 算法（含安全 Markdown）](../technical/10-algorithms.md)
- [11 · 扩展](../technical/11-extending.md)

其他包：

- [@agx-js/core](./core.md)
- [@agx-js/protocol-agui](./protocol-agui.md)
- [@agx-js/react](./react.md)
- [@agx-js/vue](./vue.md)
- [@agx-js/web-components](./web-components.md)
- [@agx-js/devtools](./devtools.md)
- [@agx-js/theme](./theme.md)
