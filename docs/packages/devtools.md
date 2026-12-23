# @agx-js/devtools

> 事件时间线、状态检查器、Session → Run 树、时间回溯回放、Redux DevTools 桥接，以及一个开箱即用的浮动调试面板。

## 1. 概述

AGX 的状态完全由事件日志经 reducer 折叠而成（`state = events.reduce(reducer, initial)`）。`@agx-js/devtools` 利用这一点，在不侵入业务代码的前提下：

| 能力 | 入口 |
|---|---|
| 记录每个事件及其前后状态、每个命令 | `createDevtools(agent)` |
| 单个事件造成的状态差异（JSON Patch） | `devtools.diff(index)` |
| 在记录上做时间回溯（不影响真实 agent） | `devtools.replayer()` |
| 把历史状态推回真实 agent（界面随之变化） | `devtools.jumpTo(index)` |
| 导出 / 导入会话，用于 bug 报告和测试复现 | `exportSession()` / `importSession(json)` |
| Redux DevTools 浏览器扩展桥接 | `createDevtools` 自动连接 |
| 可读的时间线文本、Session 树 | `formatTimeline` / `buildStateTree` / `formatStateTree` |
| 浮动面板（Shadow DOM 隔离） | `mountDevtoolsPanel(agent)` |

时间线与树的工具函数是纯函数，可在 Node、测试和任何 UI 框架中使用；只有 `mountDevtoolsPanel` 需要 DOM。实现原理见 [09 · DevTools、Replay 与测试](../technical/09-devtools-replay-testing.md)。

## 2. 安装

```bash
pnpm add @agx-js/devtools
# 或 npm i @agx-js/devtools / yarn add @agx-js/devtools
```

- 依赖：`@agx-js/core`（会被自动安装；应与应用中使用的 core 为同一份）。
- 无框架依赖，`sideEffects: false`，可被 tree-shake。
- 产物同时提供 ESM 与 CJS。

## 3. 快速开始

```ts
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'
import { mountDevtoolsPanel, formatTimeline } from '@agx-js/devtools'

const agent = createAgent({ adapter: new AGUIAdapter({ url: '/api/agui' }) })
await agent.connect()

// 页面左下角出现 “AGX” 按钮，点击展开面板
const panel = mountDevtoolsPanel(agent)

// 面板内部的记录器同样可以用代码访问
panel.devtools.subscribe(() => {
  console.log(`已记录 ${panel.devtools.events.length} 个事件`)
})

await agent.sendMessage('你好')
console.log(formatTimeline(panel.devtools.events.map((r) => r.event)))
// 14:21:01 RUN_STARTED
//
// 14:21:02 MESSAGE_STARTED
//           └── assistant
//
// 14:21:02 MESSAGE_CONTENT ×12
//           └── 你好！有什么可以帮你？
// ...
```

面板有四个标签页：

| 标签 | 内容 |
|---|---|
| Timeline | 事件 + 命令（`⇢` 行）时间线；点击事件行在下方显示 `{ event, diff }` |
| State | 当前状态的语法高亮 JSON |
| Tree | Session → Run → Message / Tool Call / Activity / Interrupt / Step 树 |
| Replay | 滑块查看任意位置的状态树；**Apply** 把该状态应用到真实 agent；**Live** 回到实时 |

头部还有 agent 状态徽标、清空日志（⌫）和导出会话（⤓，下载 `agx-session-<时间戳>.json`）按钮。

## 4. 核心概念

### 4.1 记录（RecordedEvent / RecordedCommand）

`createDevtools` 通过 `agent.onEvent` 与 `agent.onCommand` 订阅。每个**经过中间件并已被 reducer 处理**的事件被记录为：

```ts
{ index, event, state, prevState, receivedAt }
```

- `index` 从 0 开始单调递增，**超出 `limit` 被裁剪后也不会重排**，因此 `diff(i)` / `jumpTo(i)` 使用的是 `index` 而不是数组下标。
- `state` / `prevState` 是不可变状态的**引用**，记录没有复制成本。
- 只记录 `createDevtools` 调用**之后**的事件；之前的状态作为第一条记录的 `prevState`，也就是导出 / 回放的初始状态。

命令（UI → agent，如 `SEND_MESSAGE`、`CANCEL_RUN`）记录为 `{ command, at, afterEventIndex }`，`afterEventIndex` 是命令发出时最后一个事件的 `index`（尚无事件时为 `-1`），时间线据此把命令插在正确位置。

### 4.2 两种时间回溯

| | `devtools.replayer()` | `devtools.jumpTo(i)` |
|---|---|---|
| 作用对象 | 一个独立的 `Replayer`，只计算状态 | 真实 agent（通过 `agent.restore`） |
| 界面 | 不变 | 立即变化 |
| 副作用 | 无 | 产生一个 `SESSION_RESTORED` 事件，**它也会被记录**进时间线 |

### 4.3 时间线合并

`buildTimeline` 默认把**连续的、同一目标**（同一 `messageId` / `toolCallId` / `reasoningId`）的增量事件 `MESSAGE_CONTENT`、`TOOL_CALL_ARGS`、`REASONING_CONTENT` 合并为一条，`count` 表示合并的事件数，`summary` 为拼接后的内容（截断到 60 字符）。

### 4.4 Session 树

`buildStateTree(state)` 基于 core 的 `buildSessionTree`，把状态转为通用的 `TreeNode`：Session 下先列出不属于任何 run 的消息（orphan messages），再列出根 run；每个 run 下依次是 Step、Message / Tool Result、Tool Call、Activity、Interrupt，最后是子 run（按 `parentRunId` 嵌套）。

## 5. API 参考

`src/index.ts` 导出 `timeline.ts`、`devtools.ts`、`panel.ts` 的全部内容，下表为全部公共导出。

| 导出 | 类型 | 所在文件 |
|---|---|---|
| `createDevtools` | 函数 | devtools.ts |
| `AGXDevtools`、`DevtoolsOptions`、`RecordedEvent`、`RecordedCommand` | 类型 | devtools.ts |
| `mountDevtoolsPanel` | 函数 | panel.ts |
| `DevtoolsPanel`、`DevtoolsPanelOptions` | 类型 | panel.ts |
| `buildTimeline`、`formatTimeline`、`formatTime`、`summarizeEvent` | 函数 | timeline.ts |
| `buildStateTree`、`formatStateTree` | 函数 | timeline.ts |
| `TimelineEntry`、`TreeNode` | 类型 | timeline.ts |

### 5.1 `createDevtools(agent, options?)`

```ts
function createDevtools(agent: Agent, options?: DevtoolsOptions): AGXDevtools
```

开始记录 `agent` 的事件和命令；检测到 Redux DevTools 扩展时自动连接。

**`DevtoolsOptions`**

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `limit` | `number` | `5000` | 事件与命令各自最多保留的条数，超出时丢弃最早的 |
| `reduxDevtools` | `boolean` | `true` | 是否连接 `globalThis.__REDUX_DEVTOOLS_EXTENSION__`（仅当扩展存在时生效） |
| `name` | `string` | `` `AGX ${sessionId}` `` | 在 Redux DevTools 中显示的实例名；仅用于 Redux 桥接 |

**返回 `AGXDevtools`**

| 成员 | 签名 | 说明 |
|---|---|---|
| `agent` | `readonly Agent` | 被记录的 agent |
| `events` | `readonly RecordedEvent[]` | 已记录的事件（getter，每次返回最新数组） |
| `commands` | `readonly RecordedCommand[]` | 已记录的命令 |
| `subscribe` | `(listener: () => void) => () => void` | 记录新事件 / 命令或 `clear()` 时触发；返回取消函数 |
| `diff` | `(index: number) => JsonPatchOperation[]` | `index` 对应事件造成的状态变化（`prevState` → `state`）。比较前把 `version` 和 `session.updatedAt` 置 0 以去除噪音；找不到该 `index` 返回 `[]` |
| `replayer` | `() => Replayer` | 用已记录事件创建 core 的 `Replayer`，初始状态为第一条记录的 `prevState`；不影响真实 agent |
| `jumpTo` | `(index: number) => void` | 用 `agent.restore(record.state)` 把该事件之后的状态应用到真实 agent；找不到则忽略 |
| `clear` | `() => void` | 清空事件与命令，并以当前状态作为新的起点；触发 `subscribe` |
| `exportSession` | `() => string` | 导出 JSON 字符串（格式见下） |
| `importSession` | `(json: string) => Replayer` | 解析导出的 JSON 并返回 `Replayer`（位置 0）；**不会**修改本实例的记录，也不会回放命令 |
| `destroy` | `() => void` | 取消对 agent 的订阅、断开 Redux DevTools、清空监听器 |

**`RecordedEvent`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `index` | `number` | 单调递增序号 |
| `event` | `AGXEvent` | 规范化后的事件 |
| `state` | `AgentState` | 事件处理后的状态 |
| `prevState` | `AgentState` | 事件处理前的状态 |
| `receivedAt` | `number` | 记录时刻（`Date.now()`），不是 reducer 耗时 |

**`RecordedCommand`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `command` | `AGXCommand` | 命令对象 |
| `at` | `number` | 记录时刻（`Date.now()`） |
| `afterEventIndex` | `number` | 发出命令时最后一个事件的 `index`；没有事件时为 `-1` |

**导出格式**（`exportSession()` 的 JSON）

```ts
{
  version: 1,
  exportedAt: string,           // ISO 时间
  initialState?: AgentState,    // 第一条记录的 prevState；无事件时缺省
  events: AGXEvent[],           // 经 serializeEventLog 处理（去掉错误对象中的 cause）
  commands: AGXCommand[],       // 仅供参考，importSession 不使用
}
```

**Redux DevTools 桥接行为**

- 连接时 `init(agent.getState())`。
- 每个事件以 `{ type, payload, runId, source }` 作为 action 发送；每个命令以 `{ type: '⇢ ' + command.type, command }` 发送。
- 在扩展中点击 *Jump* 时（`DISPATCH` + `JUMP_TO_STATE` / `JUMP_TO_ACTION`），把扩展给出的状态 `JSON.parse` 后交给 `agent.restore`。

### 5.2 `mountDevtoolsPanel(agent, options?)`

```ts
function mountDevtoolsPanel(agent: Agent, options?: DevtoolsPanelOptions): DevtoolsPanel
```

创建 `<div data-agx-devtools>` 宿主，追加到容器，并在其 open Shadow Root 中渲染浮动按钮与面板。需要 DOM 环境。

**`DevtoolsPanelOptions`**

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `container` | `HTMLElement` | `document.body` | 宿主元素追加到的位置（面板本身是 `position: fixed`） |
| `open` | `boolean` | `false` | 挂载后是否立即展开 |
| `devtools` | `AGXDevtools` | 内部调用 `createDevtools(agent)` | 复用已有记录器。传入时 `destroy()` **不会**销毁它 |

**返回 `DevtoolsPanel`**

| 成员 | 签名 | 说明 |
|---|---|---|
| `devtools` | `AGXDevtools` | 面板使用的记录器 |
| `open` | `() => void` | 展开并立即渲染 |
| `close` | `() => void` | 收起（收起时不渲染） |
| `toggle` | `() => void` | 切换展开状态（等同点击 “AGX” 按钮） |
| `destroy` | `() => void` | 取消订阅、移除宿主元素；若记录器由面板创建则一并销毁 |

行为细节：

- 按钮固定在**左下角**（`left: 16px; bottom: 16px`），`z-index` 为 `2147483000+`。
- 事件与状态变化触发的重绘节流为 100ms；Replay 标签页不自动刷新，避免拖动时被打断。
- 面板配色为内置深色，不受 `@agx-js/theme` 与宿主页面样式影响。
- 内部的记录器使用默认选项，即 Redux 桥接默认开启；如需自定义选项请自行 `createDevtools` 后通过 `devtools` 传入。

### 5.3 时间线函数

#### `buildTimeline(events, options?)`

```ts
function buildTimeline(events: readonly AGXEvent[], options?: { collapseDeltas?: boolean }): TimelineEntry[]
```

| 选项 | 默认值 | 说明 |
|---|---|---|
| `collapseDeltas` | `true` | 合并连续、同一目标的增量事件（见 4.3） |

**`TimelineEntry`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `seq` | `number \| undefined` | 事件序号（来自 agent 事件日志） |
| `time` | `string` | `HH:mm:ss`（本地时区） |
| `timestamp` | `number` | 事件时间戳 |
| `type` | `string` | 事件类型 |
| `source` | `AGXEvent['source']` | 事件来源（如 `agent` / `user` / `system`） |
| `runId` | `string \| undefined` | 所属 run |
| `summary` | `string \| undefined` | 一行摘要，见 `summarizeEvent` |
| `count` | `number` | 合并的事件数，未合并为 `1` |
| `event` | `AGXEvent` | 该条目的**第一个**事件 |

#### `formatTimeline(events, options?)`

```ts
function formatTimeline(events: readonly AGXEvent[], options?: { collapseDeltas?: boolean }): string
```

纯文本时间线。每条为 `HH:mm:ss TYPE`（合并时追加 ` ×N`），有摘要时下一行为 10 个空格 + `└── 摘要`；条目之间用空行分隔。

#### `formatTime(ts)`

```ts
function formatTime(ts: number): string   // 'HH:mm:ss'，本地时区
```

#### `summarizeEvent(event)`

```ts
function summarizeEvent(e: AGXEvent): string | undefined
```

| 事件类型 | 摘要 |
|---|---|
| `TOOL_CALL_STARTED` | 工具名 |
| `TOOL_CALL_RESULT` | 结果（字符串或 JSON），截断 |
| `TOOL_CALL_ERROR` | 错误消息 |
| `MESSAGE_STARTED` | 角色（默认 `assistant`） |
| `MESSAGE_CONTENT` / `REASONING_CONTENT` / `TOOL_CALL_ARGS` | 增量文本，截断 |
| `MESSAGE_ADDED` | `角色: 内容预览`（非文本内容显示为 `[type]`） |
| `RUN_ERROR` / `ERROR` | `code: message` |
| `STEP_STARTED` / `STEP_FINISHED` | 步骤名 |
| `INTERRUPT_REQUESTED` | `类型(默认 approval): 消息` |
| `INTERRUPT_RESOLVED` | 结果 JSON，截断 |
| `ACTIVITY_STARTED` | `activityType · title` |
| `UI_RENDER` | UI 类型 |
| `CUSTOM` | 自定义事件名 |
| `CONNECTION_CHANGED` | 连接状态 |
| 其它 | `undefined` |

截断规则：空白折叠为单个空格，超过 60 字符时截为 59 字符 + `…`。

### 5.4 Session 树函数

#### `buildStateTree(state)`

```ts
function buildStateTree(state: AgentState): TreeNode
```

**`TreeNode`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `label` | `string` | 显示文本，如 `Session s1`、`Run r1`、`Message (user)`、`Tool Call search`、`Tool Result t1`、`Activity 标题`、`Interrupt approval`、`Step plan` |
| `kind` | `'session' \| 'run' \| 'message' \| 'tool-call' \| 'tool-result' \| 'activity' \| 'interrupt' \| 'step'` | 节点类型（`role: 'tool'` 的消息为 `tool-result`） |
| `status` | `string \| undefined` | 对应实体的状态 |
| `id` | `string \| undefined` | 对应实体的 id（Step 节点无 id） |
| `children` | `TreeNode[]` | 子节点 |

#### `formatStateTree(node, prefix?, isLast?, isRoot?)`

```ts
function formatStateTree(node: TreeNode, prefix?: string, isLast?: boolean, isRoot?: boolean): string
```

ASCII 渲染；后三个参数用于递归，调用时只需传 `node`。

```
Session test-session [completed]
└── Run r1 [completed]
     ├── Message (assistant) [completed]
     └── Tool Call search [completed]
```

## 6. 场景示例

### 6.1 只在开发环境挂载面板

动态导入可让生产包完全不包含 devtools 代码：

```ts
import type { Agent } from '@agx-js/core'

export async function setupDevtools(agent: Agent) {
  if (process.env.NODE_ENV === 'production') return
  const { mountDevtoolsPanel } = await import('@agx-js/devtools')
  const panel = mountDevtoolsPanel(agent)
  // HMR / 卸载时清理
  return () => panel.destroy()
}
```

在 Vite 中可把条件写成 `import.meta.env.DEV`。SSR 场景请确保只在浏览器端调用（面板依赖 `document`）。

### 6.2 导出会话并离线回放

```ts
import { createDevtools } from '@agx-js/devtools'
import type { Agent } from '@agx-js/core'

declare const agent: Agent
const dt = createDevtools(agent, { reduxDevtools: false })

// 用户点击“反馈问题”时，把会话附在报告里
async function reportBug() {
  await fetch('/api/bug-report', { method: 'POST', body: dt.exportSession() })
}

// 开发者本地：加载 JSON 并逐步回放
function inspect(json: string) {
  const replayer = dt.importSession(json)
  replayer.subscribe((state, position) => {
    console.log(position, state.status, Object.keys(state.messages).length)
  })
  void replayer.play({ speed: 4, maxDelay: 300 }) // 按原始时间间隔 4 倍速播放
}
```

`importSession` 返回的是 core 的 `Replayer`，支持 `step` / `back` / `seek` / `reset` / `play` / `pause` / `subscribe`，详见 [core 文档](./core.md) 与 [09 · Replay](../technical/09-devtools-replay-testing.md)。

### 6.3 时间回溯：查看 diff、跳回历史状态

```ts
import { createDevtools } from '@agx-js/devtools'
import type { Agent } from '@agx-js/core'

declare const agent: Agent
const dt = createDevtools(agent)

// 1) 每个事件改了什么
dt.subscribe(() => {
  const last = dt.events[dt.events.length - 1]
  if (last) console.log(last.index, last.event.type, dt.diff(last.index))
})
// 例：RUN_STARTED → [{ op: 'add', path: '/runs/r1', ... }, { op: 'replace', path: '/status', value: 'running' }, ...]

// 2) 只计算历史状态，不动界面
const r = dt.replayer()
const middle = r.seek(Math.floor(r.events.length / 2))
console.log(middle.status)

// 3) 把某个历史状态应用到真实界面
const target = dt.events.find((e) => e.event.type === 'MESSAGE_END')
if (target) dt.jumpTo(target.index)
```

注意 `jumpTo` 原样恢复历史状态，包括 `status: 'running'`、`streaming` 中的消息等，此时 agent 并没有真正在运行。调试结束后可用 `dispatch({ type: 'SESSION_RESET' })` 或再次 `jumpTo` 到最后一条记录。

### 6.4 Redux DevTools 桥接

安装 [Redux DevTools](https://github.com/reduxjs/redux-devtools) 浏览器扩展后，无需额外代码即可在扩展中看到 action 列表、状态树和 diff：

```ts
import { createDevtools, mountDevtoolsPanel } from '@agx-js/devtools'
import type { Agent } from '@agx-js/core'

declare const agent: Agent

// 自定义实例名与上限；面板复用同一个记录器，避免在扩展中出现两个连接
const dt = createDevtools(agent, { name: 'Support Bot', limit: 2000 })
mountDevtoolsPanel(agent, { devtools: dt })
```

- 事件显示为 `RUN_STARTED`、`MESSAGE_CONTENT` 等；命令显示为 `⇢ SEND_MESSAGE` 等。
- 在扩展中 Jump 到某个 action 会恢复对应状态（同样会产生一条 `SESSION_RESTORED`）。
- 不想连接时传 `{ reduxDevtools: false }`。

### 6.5 基于时间线数据构建自定义检查器

```ts
import { buildTimeline, type AGXDevtools } from '@agx-js/devtools'

/** 只显示工具调用与错误的迷你面板 */
export function mountMiniInspector(dt: AGXDevtools, host: HTMLElement): () => void {
  const render = () => {
    const rows = buildTimeline(dt.events.map((r) => r.event)).filter(
      (e) => e.type.startsWith('TOOL_CALL') || e.type.endsWith('ERROR'),
    )
    host.replaceChildren(
      ...rows.map((e) => {
        const li = document.createElement('li')
        li.textContent = `${e.time} ${e.type}${e.count > 1 ? ` ×${e.count}` : ''} ${e.summary ?? ''}`
        return li
      }),
    )
  }
  render()
  return dt.subscribe(render) // 返回取消函数
}
```

同理可以用 `buildStateTree(agent.getState())` 遍历 `TreeNode`，按 `kind` / `status` 渲染自己的树视图。

### 6.6 在测试中复现导出的会话

把用户导出的 JSON 放进测试夹具，即可在没有网络和 UI 的情况下重建现场：

```ts
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { createTestAgent, parseEventLog, replayEvents, type AgentState } from '@agx-js/core'

interface ExportedSession {
  version: 1
  exportedAt: string
  initialState?: AgentState
  events: unknown[]
  commands: unknown[]
}

describe('bug #123', () => {
  const session = JSON.parse(readFileSync('fixtures/agx-session-123.json', 'utf8')) as ExportedSession
  const events = parseEventLog(JSON.stringify(session.events))

  it('最终状态中工具调用应已完成', () => {
    // 纯 reducer 回放，最快
    const state = replayEvents(events, { initialState: session.initialState })
    expect(state.toolCalls['t1']?.status).toBe('completed')
  })

  it('在真实 Agent 运行时中复现', () => {
    // 喂给测试 agent，可以继续驱动渲染器测试
    const agent = createTestAgent({ initialState: session.initialState })
    agent.receive(events)
    expect(agent.getState().toolCalls['t1']?.status).toBe('completed')
  })
})
```

## 7. 注意事项 / FAQ

- **只记录创建之后的事件。** 想完整记录请在 `agent.connect()` / 首次发送消息之前调用 `createDevtools` 或 `mountDevtoolsPanel`。完整的历史日志可通过 `agent.getEventLog()` 获取（受 `eventLogLimit` 限制，默认 10000）。
- **`index` 不是数组下标。** 达到 `limit` 后旧记录被丢弃，`events[0].index` 可能大于 0；`diff` / `jumpTo` 都按 `index` 查找。
- **`jumpTo` 和面板的 Apply 会产生新事件。** 恢复通过 `SESSION_RESTORED` 事件完成，它会出现在时间线中；`restore` 会保留当前的 `connection` 与 `version`。
- **`importSession` 不修改记录器。** 它只返回 `Replayer`；导出的 `commands` 不会被重放。
- **同时使用面板和 `createDevtools`** 时，请把记录器通过 `devtools` 选项传给面板，否则会订阅两次、连接两次 Redux DevTools。
- **生产环境。** 记录器保存最多 `limit` 个状态引用（结构共享，开销不大），但仍建议仅在开发环境启用，或调低 `limit`。
- **diff 为什么没有 `version`？** 比较前 `version` 与 `session.updatedAt` 被置 0，以免每个事件都出现无意义的变化。
- **面板主题。** 面板在 Shadow DOM 中使用固定深色样式，不读取 `--agx-*` 变量。

## 8. 相关文档

- [09 · DevTools、Replay 与测试](../technical/09-devtools-replay-testing.md) — 记录器、时间线、面板的实现原理
- [08 · 渲染器](../technical/08-renderers.md) — 面板为什么用 Shadow DOM
- [@agx-js/core](./core.md) — `Agent`、`Replayer`、`replayEvents`、`createTestAgent`、`fixtures`
- [@agx-js/protocol-agui](./protocol-agui.md)
- [@agx-js/experience](./experience.md)
- [@agx-js/react](./react.md) · [@agx-js/vue](./vue.md) · [@agx-js/web-components](./web-components.md)
- [@agx-js/theme](./theme.md)
