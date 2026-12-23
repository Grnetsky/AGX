# @agx-js/react

> AGX 的 React 渲染器：一个 Provider、一组基于 `useSyncExternalStore` 的 hooks，以及一套可逐个替换的默认组件。

[[toc]]

## 概述

`@agx-js/react` 把 AGX 的 `Agent`（状态 + 命令）和 Experience 模型（工具卡片、消息、审批……的 UI 模型）接入 React，包含三部分：

- **Provider 与上下文**：`AgentProvider` 把 `Agent` 实例和组件覆盖表注入组件树；
- **Hooks**：
  - 状态 hooks（`useAgentState`、`useMessages`……）：订阅 `AgentState` 的一个切片；
  - Experience hooks（`useToolExperience`、`useMessageList`……）：拿到带标签、能力（`canApprove` 等）和动作的 UI 模型；
  - 控制器 hooks（`useComposer`、`useForm`）；
  - 注册类 hooks（`useAgentTool`、`useAgentContext`）；
- **默认组件**：`AgentChat` 开箱即用，也可以用 `AgentMessageList`、`AGXToolCall`、`AgentInterrupt`、`AgentComposer` 等组件自行拼装。所有组件都输出 `agx-*` 类名，由 `@agx-js/theme` 提供样式。

组件只是 Experience 的薄视图，**不包含任何 Agent 业务逻辑**。同一个 `Agent` 可以同时被 React、Vue、Web Components 渲染，表现一致。

在分层结构中的位置：

```
Protocol（@agx-js/protocol-agui）   协议事件 → AGX 事件
   ▼
State（@agx-js/core）               AgentState / 命令 / 前端工具
   ▼
Experience（@agx-js/experience）    ToolExperience、MessageExperience、Composer…
   ▼
Renderer（@agx-js/react）           ← 本包：hooks + 默认组件
```

**依赖**

| 包 | 类型 | 说明 |
| --- | --- | --- |
| `@agx-js/core` | dependency | `Agent`、`AgentState`、命令、`ClientTool` 等 |
| `@agx-js/experience` | dependency | Experience 定义、Composer / Form 控制器、安全 Markdown 解析 |
| `react` | peerDependency | `>=18`（依赖 `useSyncExternalStore`） |

包为 ESM + CJS 双格式，`sideEffects: false`，自带类型声明。

## 安装

```bash
pnpm add @agx-js/react @agx-js/core
# 可选：默认主题（强烈推荐，否则默认组件没有样式）
pnpm add @agx-js/theme
# 可选：连接 AG-UI 后端
pnpm add @agx-js/protocol-agui
```

在应用入口引入主题 CSS（只需一次）：

```ts
import '@agx-js/theme/agx.css'
```

主题通过 CSS 变量（`--agx-accent`、`--agx-bg`……）定制。在祖先元素上设置 `data-agx-theme="dark"`（或 `"light"`）可强制切换明暗模式，未设置时跟随系统。详见 [theme.md](./theme.md)。

> 界面文案（"Send"、"Approve"、"Needs approval"……）来自 Experience 层。切换中文：
>
> ```ts
> import { setExperienceLabels, zhCN } from '@agx-js/experience'
> setExperienceLabels(zhCN)
> ```

## 快速开始

### 连接 AG-UI 后端

```tsx
// main.tsx
import '@agx-js/theme/agx.css'
import { createRoot } from 'react-dom/client'
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'
import { AgentChat, AgentProvider, AgentStatus } from '@agx-js/react'

const agent = createAgent({
  adapter: new AGUIAdapter({ url: '/api/agui' }),
  // 流式高频更新合并为每帧一次通知
  notify: (flush) => requestAnimationFrame(flush),
})

function App() {
  return (
    <AgentProvider agent={agent}>
      <header>
        <AgentStatus />
      </header>
      <AgentChat composer={{ autoFocus: true, placeholder: '问点什么…' }} />
    </AgentProvider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
```

`agent` 应在组件外部创建（或用 `useState(() => createAgent(...))` 保证只创建一次）。`createAgent` 默认 `autoConnect: true`，第一次发送消息时自动连接。

### 不需要服务端：MockAdapter

`MockAdapter` 用一个 handler 函数模拟 Agent，适合原型、演示、Storybook 与测试：

```tsx
import '@agx-js/theme/agx.css'
import { createRoot } from 'react-dom/client'
import { createAgent, MockAdapter, fixtures, type MockHandler } from '@agx-js/core'
import { AgentChat, AgentProvider } from '@agx-js/react'

// 一个脚本化的“假 Agent”：思考 → 调用工具 → 流式回复
const handler: MockHandler = async ({ request, emit, sleep }) => {
  const last = request.messages[request.messages.length - 1]
  const question = last?.content.map((p) => (p.type === 'text' ? p.text : '')).join('') ?? ''
  const messageId = `msg_${request.runId}`

  for (const ev of fixtures.reasoning(`rs_${request.runId}`, '先查一下资料再回答。', { messageId })) {
    emit(ev)
    await sleep(40)
  }
  for (const ev of fixtures.toolCall(`tc_${request.runId}`, 'search_web', { q: question }, { messageId })) emit(ev)
  await sleep(600)
  for (const ev of fixtures.toolResult(`tc_${request.runId}`, { hits: 3 })) emit(ev)
  for (const ev of fixtures.text(messageId, `关于 **${question}**，我找到了 3 条结果。`, { chunkSize: 4 })) {
    emit(ev)
    await sleep(30)
  }
}

const agent = createAgent({ adapter: new MockAdapter({ handler }) })

createRoot(document.getElementById('root')!).render(
  <AgentProvider agent={agent}>
    <AgentChat />
  </AgentProvider>,
)
```

更短的写法是 `createTestAgent`（`Agent` + `MockAdapter`，创建后即处于已连接状态，并通过 `agent.mock` 暴露 adapter）：

```tsx
import { createTestAgent, echoHandler } from '@agx-js/core'
import { AgentChat, AgentProvider } from '@agx-js/react'

const agent = createTestAgent({ handler: echoHandler({ prefix: '你说：', delay: 40 }) })

export function Demo() {
  return (
    <AgentProvider agent={agent}>
      <AgentChat />
    </AgentProvider>
  )
}
```

## 核心概念

### Provider 与上下文

所有 hooks 和组件都通过 React Context 读取 `agent` 与 `components`，因此必须位于 `AgentProvider` 之内，否则抛出：

```
AGX: hooks and components must be used inside <AgentProvider agent={agent}>
```

一个页面可以有多个 Provider（多个 Agent），各自的子树互不影响。Provider 的 context value 以 `[agent, components]` 为依赖做了 memo，因此 **`components` 对象应保持引用稳定**（定义在模块顶层或使用 `useMemo`），否则每次父组件渲染都会让所有消费者重渲染。

### 组件覆盖表 AGXComponents

`AgentProvider` 的 `components` 属性按需替换默认渲染，未提供的部分回退到默认组件：

| 键 | 类型 | 作用 | 匹配键 |
| --- | --- | --- | --- |
| `tools` | `Record<string, ComponentType<ToolRendererProps>>` | 替换某类工具调用的卡片 | 工具名 `ToolExperience.name` |
| `ui` | `Record<string, ComponentType<UIRendererProps>>` | 渲染生成式 UI | UI 类型 `GenerativeUIExperience.type` |
| `Message` | `ComponentType<MessageRendererProps>` | 替换整条消息 | — |
| `Text` | ``ComponentType<{ text: string; streaming: boolean }>`` | 替换文本片段的渲染（默认是内置安全 Markdown） | — |

`tools` 和 `ui` 通过 `resolveByName(map, name)` 查找，规则如下：

1. **精确匹配**：`map[name]` 存在即返回；
2. **通配符**：按对象键的**声明顺序**遍历所有以 `*` 结尾的键，`name` 以去掉 `*` 后的前缀开头即命中。例如 `'db.*'` 匹配 `db.query`、`db.insert`，但不匹配 `db`（前缀包含 `.`）；
3. **兜底**：`map['*']`。

::: warning 键的声明顺序
`'*'` 本身也以 `*` 结尾，前缀为空字符串，能匹配任何名字。因此在第 2 步中，如果 `'*'` 声明在 `'db.*'` **之前**，它会先命中，`'db.*'` 永远不会生效。请把 `'*'` 放在最后：

```ts
tools: { search_web: SearchCard, 'db.*': DbCard, '*': FallbackCard } // ✅
tools: { '*': FallbackCard, 'db.*': DbCard }                          // ❌ db.query 命中 FallbackCard
```
:::

自定义组件收到的 props 只有一个 `experience`，即对应的 Experience 模型。字段说明见 [experience.md](./experience.md)，下面的 [场景示例](#场景示例) 中也有完整用法。

### 订阅与重渲染

- **状态 hooks** 基于 `useAgentState(selector, equals)`：每次状态变化时执行 selector，只有结果在 `equals`（默认 `Object.is`）意义下改变时才重渲染。core 的 reducer 采用结构共享，内置 selector 都做了记忆化，所以 `useMessages()` 等 hook 只在对应集合真正变化时更新。
- **Experience hooks** 基于 `useExperience(def, params)`：Experience 只在其 `inputs` 浅比较发生变化时重建模型并通知订阅者。`params` 用 `JSON.stringify` 作为依赖，传内联对象是安全的。
- **组件粒度**：`AgentMessage` 用 `memo` 包裹，每条消息各自订阅自己的 `MessageExperience`；流式输出时只有正在输出的那条消息会重渲染。`AgentMessageList` 额外订阅 `state.version`，以便在内容增长时触发自动滚动。
- 高频流式场景建议在 `createAgent` 中设置 `notify: (flush) => requestAnimationFrame(flush)`，把一帧内的多次更新合并为一次通知。

实现细节见 [08 · 渲染器 §2](../technical/08-renderers.md)。

### Headless hooks 与默认组件

| 你需要 | 使用 |
| --- | --- |
| 尽快出一个能用的聊天界面 | `AgentChat` |
| 默认样式，但调整布局 | `AgentMessageList`、`AgentComposer`、`AgentStatus`、`AgentTask`…… 自行组合 |
| 只替换某几类工具卡片 / 生成式 UI | `components.tools` / `components.ui` |
| 完全自定义 UI | `useMessageList`、`useMessageExperience`、`useComposer`、`useToolExperience`、`usePendingInterrupts`…… |

两种方式可以混用，例如在自定义消息气泡里直接使用 `AGXToolCall` 和 `Markdown`。

## API 参考

`@agx-js/react` 的全部导出：

| 分类 | 导出 |
| --- | --- |
| Provider / 上下文 | `AgentProvider`、`useAgent`、`useAGXContext`、`useAGXComponents`、`resolveByName` |
| 类型 | `AgentProviderProps`、`AGXComponents`、`ToolRendererProps`、`UIRendererProps`、`MessageRendererProps`、`AGXToolCallProps`、`AgentFormProps`、`AgentMessageListProps`、`AgentComposerProps` |
| 状态 hooks | `useAgentState`、`useAgentStatus`、`useConnectionStatus`、`useAgentMessages` / `useMessages`、`useVisibleMessages`、`useMessage`、`useToolCalls`、`useToolCall`、`useRuns`、`useActivities`、`useInterrupts`、`useSession`、`useAgentErrors`、`useSharedState`、`useDispatch` |
| Experience hooks | `useExperience`、`useToolExperience`、`useToolCallList`、`useMessageExperience`、`useMessageList`、`useInterruptExperience`、`usePendingInterrupts`、`useActivityExperience`、`useActivityList`、`useReasoning`、`useTaskExperience`、`useProgress`、`useAgentExperience`、`useErrorExperience`、`useGenerativeUI` |
| 控制器 hooks | `useComposer`、`useForm` |
| 注册 / 工具 hooks | `useAgentTool`、`useAgentContext`、`useTicker` |
| 组件 | `AgentChat`、`AgentMessageList`、`AgentMessage`、`MessageView`、`AgentComposer`、`AGXToolCall` / `AgentToolCall`、`AgentInterrupt` / `AgentApproval`、`AgentInterrupts`、`AgentGenerativeUI`、`AgentForm`、`AgentActivity`、`AgentTask`、`AgentReasoning`、`AgentStatus`、`AgentProgress`、`AgentErrors` / `AgentError`、`ActionButton`、`ActionBar`、`Markdown` |

### Provider 与上下文

#### `AgentProvider`

```ts
interface AgentProviderProps {
  agent: Agent
  components?: AGXComponents
  children?: ReactNode
}
```

| 属性 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `agent` | `Agent` | — | 必填。由 `createAgent` / `createTestAgent` 创建 |
| `components` | `AGXComponents` | `{}` | 组件覆盖表，见 [组件覆盖表](#组件覆盖表-agxcomponents) |
| `children` | `ReactNode` | — | |

`AgentProvider` 不渲染任何 DOM，也不会主动连接、销毁 `agent`，生命周期由你管理（需要时自行调用 `agent.connect()` / `agent.destroy()`）。

#### 类型：`AGXComponents` 与渲染器 props

```ts
interface ToolRendererProps { experience: ToolExperience }
interface UIRendererProps { experience: GenerativeUIExperience }
interface MessageRendererProps { experience: MessageExperience }

interface AGXComponents {
  tools?: Record<string, ComponentType<ToolRendererProps>>
  ui?: Record<string, ComponentType<UIRendererProps>>
  Message?: ComponentType<MessageRendererProps>
  Text?: ComponentType<{ text: string; streaming: boolean }>
}
```

#### `useAgent()`

```ts
function useAgent(): Agent
```

返回 context 中的 `Agent` 实例，可用于调用 `agent.sendMessage()`、`agent.cancel()`、`agent.registerTool()` 等命令式 API（见 [core.md](./core.md)）。

#### `useAGXContext()` / `useAGXComponents()`

```ts
function useAGXContext(): { agent: Agent; components: AGXComponents }
function useAGXComponents(): AGXComponents
```

分别返回完整的 context value 和组件覆盖表（未传时为 `{}`）。在 Provider 外调用时抛错。编写需要遵守覆盖表的自定义容器组件时会用到。

#### `resolveByName(map, name)`

```ts
function resolveByName<C>(map: Record<string, C> | undefined, name: string): C | undefined
```

默认组件查找 `tools` / `ui` 覆盖时使用的匹配函数，规则见 [组件覆盖表](#组件覆盖表-agxcomponents)。

```ts
resolveByName({ search_web: A, 'db.*': B, '*': C }, 'db.query') // B
resolveByName({ search_web: A }, 'other')                       // undefined
```

### 状态 hooks

都基于 `useAgentState`，返回值直接来自 `AgentState`（类型定义见 [core.md](./core.md)）。

#### `useAgentState(selector, equals?)`

```ts
function useAgentState<T>(selector: (state: AgentState) => T, equals?: (a: T, b: T) => boolean): T
```

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `selector` | `(state: AgentState) => T` | — | 选取状态切片。可以内联，hook 内部用 ref 保存最新的 selector |
| `equals` | `(a: T, b: T) => boolean` | `Object.is` | 判定“值未变”的比较函数。值未变时返回旧引用，组件不重渲染 |

selector 返回新对象时必须配合 `shallowEqual`（来自 `@agx-js/core`）使用，否则每次状态变化都会重渲染：

```tsx
import { shallowEqual, type AgentState } from '@agx-js/core'
import { useAgentState } from '@agx-js/react'

export function RunSummary() {
  const { status, count } = useAgentState(
    (s: AgentState) => ({ status: s.status, count: s.order.messages.length }),
    shallowEqual,
  )
  return (
    <span>
      {status} · {count}
    </span>
  )
}
```

#### 便捷状态 hooks

| Hook | 返回 | 说明 |
| --- | --- | --- |
| `useAgentStatus()` | `AgentStatus` | `'initializing' \| 'connecting' \| 'idle' \| 'running' \| 'waiting' \| 'completed' \| 'error' \| 'disconnected'` |
| `useConnectionStatus()` | `ConnectionStatus` | `'disconnected' \| 'connecting' \| 'connected' \| 'error'` |
| `useAgentMessages()` / `useMessages()` | `MessageState[]` | 所有消息（含 tool / system / hidden），按顺序排列。两者是同一函数 |
| `useVisibleMessages(options?)` | `MessageState[]` | 用于展示的消息。`options: { includeTool?, includeSystem?, includeHidden? }`，默认全部为 `false`，即隐藏 tool、system 消息和 `metadata.hidden` 为真的消息 |
| `useMessage(messageId)` | `MessageState \| undefined` | 单条消息 |
| `useToolCalls()` | `ToolCallState[]` | 所有工具调用 |
| `useToolCall(toolCallId)` | `ToolCallState \| undefined` | 单个工具调用 |
| `useRuns()` | `RunState[]` | 所有 run |
| `useActivities()` | `ActivityState[]` | 所有活动 |
| `useInterrupts()` | `InterruptState[]` | **待处理**（`status === 'pending'`）的中断 |
| `useSession()` | `SessionState` | 会话信息 |
| `useAgentErrors()` | `AGXError[]` | 错误列表（含已产生的全部错误，被 dismiss 的除外） |

```tsx
function Header() {
  const status = useAgentStatus()
  const connection = useConnectionStatus()
  return <span data-status={status}>{connection === 'connected' ? '在线' : '离线'}</span>
}
```

#### `useSharedState<T>()`

```ts
function useSharedState<T = unknown>(): [T, (next: T | ((prev: T) => T)) => void]
```

读取 Agent 的共享状态（`state.sharedState`，来自 AG-UI `STATE_SNAPSHOT` / `STATE_DELTA`）。setter 接收新值或更新函数（参数为调用时的最新值），派发 `{ type: 'STATE_UPDATE', state }` 命令，并在下一次 run 中把新状态同步给 Agent。完整示例见 [场景 5](#_5-与-agent-共享状态-usesharedstate)。

#### `useDispatch()`

```ts
function useDispatch(): (command: AGXCommand) => Promise<void>
```

返回一个引用稳定的 `agent.dispatch`。可以配合 `@agx-js/core` 的 `commands` 构造器使用：

```tsx
import { commands } from '@agx-js/core'
import { useDispatch } from '@agx-js/react'

export function NewChatButton() {
  const dispatch = useDispatch()
  return <button onClick={() => dispatch(commands.resetSession())}>新对话</button>
}
```

### Experience hooks

Experience hooks 返回 `@agx-js/experience` 中定义的 UI 模型。模型的快照在相关输入变化前保持引用稳定。各模型的字段详见 [experience.md](./experience.md)。

#### `useExperience(def, params)`

```ts
function useExperience<P, T, I extends readonly unknown[]>(def: ExperienceDefinition<P, T, I>, params: P): T
```

把任意 `ExperienceDefinition`（包括你自己用 `defineExperience` 写的）绑定为 React 值。`agent`、`def` 或 `JSON.stringify(params)` 变化时会重建 store，组件卸载时销毁。**`def` 应定义在模块顶层。**

```tsx
import type { AgentState } from '@agx-js/core'
import { defineExperience } from '@agx-js/experience'
import { useExperience } from '@agx-js/react'

const tokenUsage = defineExperience({
  name: 'token-usage',
  inputs: (s: AgentState, _p: void) => [s.sharedState] as const,
  build: ([shared]) => {
    const usage = (shared as { usage?: { input: number; output: number } } | undefined)?.usage
    return { total: usage ? usage.input + usage.output : 0 }
  },
})

export function TokenUsage() {
  const { total } = useExperience(tokenUsage, undefined)
  return <span>{total} tokens</span>
}
```

#### 内置 Experience hooks

| Hook | 返回 | 说明 |
| --- | --- | --- |
| `useToolExperience(toolCallId)` | `ToolExperience \| undefined` | 工具卡片模型：`title`、`statusLabel`、`isRunning`、`isStreamingArgs`、`result`、`duration`、`canApprove`/`canReject`/`canCancel`/`canRetry`、`actions`，以及 `approve()`、`reject(reason?)`、`cancel()`、`retry()` |
| `useToolCallList(runId?)` | `ToolCallListExperience` | `{ toolCalls, running, awaitingApproval, failed }`；传 `runId` 时只统计该 run |
| `useMessageExperience(messageId)` | `MessageExperience \| undefined` | 消息模型：`role`、`isUser`、`isStreaming`、`isPendingContent`、`text`、`parts`、`actions`（retry / stop） |
| `useMessageList(options?)` | `MessageListExperience` | `{ messages, messageIds, isEmpty, isRunning, isWaiting, showTypingIndicator, emptyLabel }`；`options` 同 `useVisibleMessages` |
| `useInterruptExperience(interruptId)` | `InterruptExperience \| undefined` | 中断模型：`title`、`message`、`isPending`、`isApproval`、`fields`、`actions`，以及 `approve()`、`reject()`、`submit(v)`、`resolve(v)`、`cancel()` |
| `usePendingInterrupts()` | `InterruptExperience[]` | 所有待处理中断 |
| `useActivityExperience(activityId)` | `ActivityExperience \| undefined` | 活动模型：`title`、`isActive`、`progress`/`progressPercent`、`message`、`items` |
| `useActivityList(options?)` | `ActivityExperience[]` | `options: { runId?: string; activeOnly?: boolean; types?: string[] }` |
| `useReasoning(messageId, reasoningId)` | `ReasoningExperience \| undefined` | 推理块：`text`、`title`、`isStreaming`、`durationMs`、`label`（如 "Thought for 3s"） |
| `useTaskExperience(runId?)` | `TaskExperience` | 任务清单：`tasks`、`current`、`completedCount`、`totalCount`、`progress`、`isActive`；默认取最近一次 run |
| `useProgress()` | `ProgressExperience` | 全局进度：`{ isActive, isIndeterminate, value?, label? }` |
| `useAgentExperience()` | `AgentExperience` | Agent 总体状态：`statusLabel`、`isRunning`、`isBusy`、`pendingInterruptCount`、`canCancel`、`canRetry`、`actions`，以及 `cancel()`、`retry()`、`reset()` |
| `useErrorExperience()` | `ErrorExperience` | `{ errors, latest, hasErrors, dismissAll() }`，每个错误带 `canRetry`、`retry()`、`dismiss()` |
| `useGenerativeUI(uiId)` | `GenerativeUIExperience \| undefined` | 生成式 UI 模型：`type`、`props`、`fields`、`value`、`isActive`，以及 `submit(v)`、`update(v)`、`cancel()` |

```tsx
import { useToolCallList } from '@agx-js/react'

export function ToolCounter() {
  const { running, awaitingApproval, failed } = useToolCallList()
  return (
    <span>
      运行 {running.length} / 待审批 {awaitingApproval.length} / 失败 {failed.length}
    </span>
  )
}
```

### 控制器 hooks

#### `useComposer(options?)`

```ts
function useComposer(options?: Omit<ComposerOptions, 'agent'>): ComposerSnapshot & { controller: ComposerController }
```

为当前组件实例创建一个输入框控制器（卸载时销毁）。控制器只在**首次渲染时**读取 `options`，之后修改不会生效。

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `allowSendWhileRunning` | `boolean` | `false` | run 进行中是否允许发送 |
| `allowSendWhileWaiting` | `boolean` | `false` | 等待中断处理时是否允许发送 |
| `placeholder` | `string` | 文案 `composer.placeholder` | 空闲时的占位文字（运行中 / 等待中显示内置文案） |
| `initialValue` | `string` | `''` | 初始草稿 |
| `maxLength` | `number` | — | 超出部分会被截断 |
| `transform` | `(content: MessageContent[]) => MessageContent[]` | — | 发送前改写消息内容 |

返回快照字段：`value`、`attachments`、`status`、`isRunning`、`isWaiting`、`disabled`、`canSubmit`、`canStop`、`placeholder`、`submitLabel`、`stopLabel`，以及 `controller`：

| 方法 | 说明 |
| --- | --- |
| `setValue(value)` | 更新草稿 |
| `addAttachment(a)` / `removeAttachment(id)` | 管理附件（`fileToAttachment(file)` 可把 `File` 转成附件） |
| `clear()` | 清空草稿与附件 |
| `submit(): Promise<boolean>` | 发送草稿（图片附件转为 `image` 内容，其余转为 `file`），不满足 `canSubmit` 时返回 `false` |
| `stop()` | 取消当前 run |
| `handleKeyDown(e): boolean` | Enter 发送、Shift+Enter 换行、尊重输入法组合输入；返回 `true` 时调用方应 `preventDefault()` |

用法见 [场景 6](#_6-用-headless-hooks-构建完全自定义的聊天界面)。

#### `useForm(schema, options?)`

```ts
function useForm(
  schema: unknown,
  options?: { initialValues?: unknown; onChange?: (v: Record<string, unknown>) => void },
): FormSnapshot & { form: FormController }
```

schema 驱动的表单控制器。`schema` 可以是简写（`{ name: 'string', age: 'int' }`）、JSON Schema 或 `FormField[]`，支持的格式见 [experience.md](./experience.md)。控制器以 `JSON.stringify(schema)` 为依赖，schema 内容变化时重建；`initialValues` 只在创建时读取，`onChange` 始终调用最新的函数。

返回 `fields`、`values`、`errors`、`touched`、`isValid`、`isDirty`、`submitted`，以及 `form`（`setValue`、`setValues`、`touch`、`validate`、`submit()`、`reset`）。`form.submit()` 先校验，成功时返回 `{ ok: true, value }`，其中 `value` 已按字段类型转换（例如数字字符串转成 number）。

```tsx
import { useForm } from '@agx-js/react'

export function CustomForm() {
  const { fields, values, errors, isValid, form } = useForm({ email: 'email', age: 'int' })
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const r = form.submit()
        if (r.ok) console.log(r.value)
      }}
    >
      {fields.map((f) => (
        <label key={f.name}>
          {f.label}
          <input value={String(values[f.name] ?? '')} onChange={(e) => form.setValue(f.name, e.target.value)} onBlur={() => form.touch(f.name)} />
          {errors[f.name]}
        </label>
      ))}
      <button disabled={!isValid}>OK</button>
    </form>
  )
}
```

### 注册与工具 hooks

#### `useAgentTool(tool)`

```ts
function useAgentTool<Args = any, Result = unknown>(tool: ClientTool<Args, Result>): void
```

组件挂载期间注册一个前端工具，卸载时注销，注销后不再出现在发给 Agent 的工具列表中。

- `handler` 总是调用**最新一次渲染**传入的函数，不需要 `useCallback`；
- 只有 `name`、`description`、`parameters`（按 JSON 比较）、是否存在 `handler` / `render` 变化时才会重新注册。**注意**：`requiresApproval`、`approvalMessage`、`render`、`followUp`、`timeout` 取的是注册时的值，之后修改不会生效，除非上述依赖之一也发生变化。

`ClientTool` 的字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | `string` | 工具名 |
| `description` | `string` | 发送给 Agent 的说明 |
| `parameters` | `Record<string, unknown>` | 参数的 JSON Schema |
| `handler` | `(args, ctx) => Result \| Promise<Result>` | 在浏览器中执行；`ctx` 提供 `signal`、`toolCallId`、`toolCall`、`getState()`、`reportProgress(p, msg?)`。省略时工具会等待 `TOOL_RESULT` 命令（例如由 UI 提交） |
| `requiresApproval` | `boolean \| (args) => boolean` | 执行前要求人工审批 |
| `approvalMessage` | `string \| (args) => string` | 审批提示文字 |
| `render` | `ToolRenderSpec \| (args) => ToolRenderSpec` | 渲染生成式 UI（`{ type, schema?, props? }`），用户提交的值作为工具结果 |
| `followUp` | `boolean` | 拿到结果后是否自动继续 run，默认 `true` |
| `timeout` | `number` | handler 超时（ms） |

见 [场景 3](#_3-前端工具-useagenttool)。

#### `useAgentContext(description, value)`

```ts
function useAgentContext(description: string, value: unknown): void
```

挂载期间向 Agent 添加一条上下文（`agent.addContext`），每次 run 都会随请求发送。非字符串的 `value` 会被 `JSON.stringify` 序列化；`description` 或序列化结果变化时先移除旧条目再添加新条目。

#### `useTicker(active, ms?)`

```ts
function useTicker(active: boolean, ms?: number): number // ms 默认 1000
```

`active` 为真时每 `ms` 毫秒触发一次重渲染，返回当前时间戳（`Date.now()`）。用于显示运行中工具的实时耗时，默认工具卡片也使用它。

### 组件

所有默认组件都必须放在 `AgentProvider` 内。下文的“DOM”列出根元素、关键类名和 `data-*` 属性，便于编写样式和测试选择器。完整的类名约定见 [08 · 渲染器 §1](../technical/08-renderers.md)。

#### `AgentChat`

开箱即用的完整聊天布局：消息列表 + 进度条 + 错误 + 输入框。

| 属性 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `className` | `string` | — | 追加到根元素 |
| `messageList` | `AgentMessageListProps` | — | 透传给 `AgentMessageList` |
| `composer` | `AgentComposerProps` | — | 透传给 `AgentComposer` |

DOM：

```html
<div class="agx-chat agx-root">
  <div class="agx-message-list">…</div>       <!-- AgentMessageList -->
  <div class="agx-chat__footer">
    <!-- AgentProgress、AgentErrors、AgentComposer -->
  </div>
</div>
```

`agx-root` 是主题的作用域类；在 `AgentChat` 之外单独使用组件时，主题按各组件自身的根类名（如 `.agx-message-list`、`.agx-composer`）生效。

#### `AgentMessageList`

| 属性 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `className` | `string` | — | |
| `autoScroll` | `boolean` | `true` | 内容变化时自动滚到底部 |
| `includeSystem` | `boolean` | `false` | 是否显示 system 消息 |
| `empty` | `ReactNode` | 文案 `emptyList`（"Start a conversation"） | 无消息时显示的内容 |
| `showInterrupts` | `boolean` | `true` | 在列表末尾渲染 `AgentInterrupts`（与工具调用无关的独立中断） |

DOM：`<div class="agx-message-list" role="log" aria-live="polite" aria-busy={isRunning}>`。子元素依次为：

- 空态 `.agx-message-list__empty`（仅在没有消息且不显示“正在输入”时出现）；
- 每条消息一个 `AgentMessage`；
- “正在输入”指示器 `<div class="agx-message" data-role="assistant"><span class="agx-typing">`，在 run 已开始、但助手尚无输出时出现；
- 独立中断。

行为：

- **自动滚动**：每次渲染后（包括流式内容增长）滚到底部，**前提是用户当前就在底部附近**（距离底部 < 48px）。用户向上翻看历史时不会被拉回，滚回底部后恢复跟随。
- 列表会在每次状态版本变化时重渲染，但已有的 `AgentMessage` 被 `memo` 包裹，不会因此重渲染。

#### `AgentMessage`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `messageId` | `string` | 必填 |
| `className` | `string` | 传给默认的 `MessageView`（使用 `components.Message` 时忽略） |

`memo` 组件。消息不存在时渲染 `null`；提供了 `components.Message` 时渲染 `<Message experience={…} />`，否则渲染 `MessageView`。

#### `MessageView`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `experience` | `MessageExperience` | 必填 |
| `className` | `string` | |

默认的消息视图，适合在自定义 `Message` 里复用。DOM：

```html
<div class="agx-message" data-role="user|assistant|…" data-status="…" data-message-id="…">
  <div class="agx-message__body">…parts…</div>
  <div class="agx-message__actions">…</div>  <!-- 仅助手消息，且有动作时 -->
</div>
```

各类 `part` 的渲染方式：

| part.type | 渲染 |
| --- | --- |
| `text` | `<div class="agx-message__text">` 包裹 `components.Text`（收到 `text` 与 `streaming`）或 `Markdown` |
| `reasoning` | `AgentReasoning` |
| `tool-call` | `AGXToolCall`（遵循 `components.tools`） |
| `ui` | `AgentGenerativeUI`（遵循 `components.ui`） |
| `activity` | `AgentActivity` |
| `image` | `<img class="agx-message__image">` |
| `file` | `<a class="agx-message__file" download>`，新窗口打开 |
| `data` | 不渲染 |

流式开始但尚无内容（`isPendingContent`）时显示 `.agx-typing` 指示器。助手消息的动作栏包含 Retry（最新一条消息且 run 已结束）或 Stop（正在流式输出），均为小号 `ActionButton`。

#### `AgentComposer`

| 属性 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `className` | `string` | — | |
| `placeholder` | `string` | 文案 `composer.placeholder` | 空闲时的占位文字 |
| `attachments` | `boolean` | `true` | 显示附件按钮 |
| `accept` | `string` | — | 文件选择框的 `accept` |
| `autoFocus` | `boolean` | — | |
| `allowSendWhileRunning` | `boolean` | `false` | run 进行中允许发送 |

DOM：`<form class="agx-composer" data-status={agentStatus}>`，包含：

- 附件 chip 区 `.agx-composer__attachments > .agx-chip`，每个 chip 带一个移除按钮；
- `<textarea class="agx-composer__input" rows="1">`；
- 底栏 `.agx-composer__footer`：附件按钮、`.agx-composer__spacer`，以及发送按钮或停止按钮。

行为：

- Enter 发送，Shift+Enter 换行，输入法组合输入期间按 Enter 不会发送；
- 发送按钮在 `canSubmit` 为假时禁用。`canSubmit` 为真需要同时满足：草稿或附件非空、未被运行/等待状态阻塞、Agent 不处于 `connecting`；
- run 进行中，发送按钮替换为 `agx-button--danger` 样式的停止按钮（派发 `RUN_CANCEL`）；
- 选中的文件经 `fileToAttachment` 读成 base64 附件。

`placeholder`、`allowSendWhileRunning` 只在挂载时读取（见 `useComposer`）。

#### `AGXToolCall` / `AgentToolCall`

```ts
interface AGXToolCallProps {
  toolCallId?: string
  experience?: ToolExperience
  defaultOpen?: boolean
  className?: string
}
```

| 属性 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `toolCallId` | `string` | — | 按 id 订阅（与 `experience` 二选一） |
| `experience` | `ToolExperience` | — | 直接传入现成的模型，优先级更高 |
| `defaultOpen` | `boolean` | `false` | 初始是否展开 |
| `className` | `string` | — | |

如果 `components.tools` 中有匹配项，渲染 `<Custom experience={…} />`（`className` / `defaultOpen` 不再生效）。否则渲染默认卡片：

```html
<div class="agx-tool-call" data-status="pending|running|completed|error|cancelled|interrupted" data-tool="search_web">
  <div class="agx-tool-call__header" role="button" aria-expanded>
    <span class="agx-tool-call__icon">…</span>          <!-- 运行中为 .agx-spinner，其余为 ✓ ! – ? -->
    <span class="agx-tool-call__title">Search web<span class="agx-tool-call__name">search_web</span></span>
    <span class="agx-tool-call__duration">1.2s</span>
    <span class="agx-badge" data-status="…">Completed</span>
  </div>
  <div class="agx-tool-call__body">
    <pre class="agx-code agx-tool-call__args">…</pre>
    <pre class="agx-code agx-tool-call__result">…</pre>
    <div class="agx-tool-call__error">…</div>
    <!-- 关联的生成式 UI -->
  </div>
  <div class="agx-tool-call__body"><div class="agx-interrupt__message">…</div></div>  <!-- 待处理中断的提示 -->
  <div class="agx-tool-call__body"><div class="agx-tool-call__actions">…</div></div>  <!-- 动作按钮 -->
</div>
```

行为：

- **折叠**：默认折叠，点击头部切换。**需要审批**（`canApprove`）或**带有生成式 UI** 时强制展开。
- **参数**：参数仍在流式传输时显示原始文本，结束后显示格式化的 JSON。
- **耗时**：运行中通过 `useTicker` 每秒刷新实时耗时，结束后显示最终耗时（< 1000ms 显示 `ms`，否则显示一位小数的 `s`）；`interrupted` 状态下不显示。
- **动作**：按 `ToolExperience.actions` 渲染小号按钮。等待审批时显示 Reject / Approve，运行中显示 Cancel，失败或取消后（run 已结束）显示 Retry。

#### `AgentInterrupt` / `AgentApproval`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `interruptId` | `string` | 按 id 订阅（与 `experience` 二选一） |
| `experience` | `InterruptExperience` | 直接传入模型，优先 |
| `className` | `string` | |

DOM：`<div class="agx-interrupt" data-type data-status role="dialog" aria-label={title}>`，依次包含：

- `.agx-interrupt__title`；
- `.agx-interrupt__message`；
- 关联工具调用的 `<pre class="agx-code">name(args)</pre>`；
- 有 schema 且待处理时渲染 `AgentForm`，提交即 `submit(value)`；
- 待处理时显示动作栏 `.agx-interrupt__actions`，否则显示结果 `.agx-interrupt__result`（`resolved` 时为 `✓ 结果`，其余显示状态）。

`AgentApproval` 是同一组件的别名。

#### `AgentInterrupts`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `className` | `string` | 传给每个 `AgentInterrupt` |

渲染所有**未关联工具调用**的待处理中断（关联工具调用的中断已经在工具卡片内联显示）。`AgentMessageList` 默认已包含它。

#### `AgentGenerativeUI`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `uiId` | `string` | 按 id 订阅（与 `experience` 二选一） |
| `experience` | `GenerativeUIExperience` | 直接传入模型，优先 |

先按 `experience.type` 在 `components.ui` 中查找自定义组件，找不到时渲染默认视图：

```html
<div class="agx-ui" data-type="form" data-status="active|submitted|cancelled">
  <div class="agx-ui__title">…</div>          <!-- props.title -->
  <div class="agx-ui__description">…</div>    <!-- props.description 或 props.message -->
  <form class="agx-form">…</form>              <!-- 有 fields 时；非 active 状态下只读 -->
  <pre class="agx-code agx-ui__unknown">…</pre> <!-- 无 fields 时显示 props 的 JSON -->
</div>
```

默认表单以 `props.submitLabel` 作为提交按钮文字，提交派发 `UI_SUBMIT`，取消派发 `UI_CANCEL`。**没有 schema 的自定义类型（如 `chart`）必须在 `components.ui` 中注册**，否则只会显示 JSON。

#### `AgentForm`

```ts
interface AgentFormProps {
  schema: unknown
  initialValues?: unknown
  submitLabel?: string
  cancelLabel?: string
  disabled?: boolean
  onSubmit(value: Record<string, unknown>): void | Promise<void>
  onCancel?(): void
  onChange?(value: Record<string, unknown>): void
  className?: string
}
```

| 属性 | 默认值 | 说明 |
| --- | --- | --- |
| `schema` | — | 简写 / JSON Schema / `FormField[]` |
| `initialValues` | — | 初始值（只在创建时读取） |
| `submitLabel` | `'Submit'` | |
| `cancelLabel` | `'Cancel'` | 只在提供 `onCancel` 时显示取消按钮 |
| `disabled` | `false` | 禁用所有字段并**隐藏按钮** |
| `onSubmit` | — | 校验通过后以转换后的值调用；返回 Promise 时，等待期间禁用表单 |
| `onCancel` | — | |
| `onChange` | — | 每次值变化时调用 |
| `className` | — | |

DOM：`<form class="agx-form" novalidate>`，每个字段为 `<div class="agx-field" data-type>`，包含：

- `.agx-field__label`，必填字段带 `.agx-field__required`；
- 输入控件 `.agx-input`，`id` 为 `agx-field-{name}`；
- `.agx-field__description` 与 `.agx-field__error`。

按钮位于 `.agx-form__actions`。字段类型与控件的对应关系：

| 字段类型 | 控件 |
| --- | --- |
| `boolean` | checkbox |
| `text`、`json` | textarea |
| `select` | select |
| `multiselect` | `select multiple` |
| `number`、`integer` | `input type="number"`，`integer` 的步长为 1 |
| `datetime` | `datetime-local` |
| 其余（`string` / `date` / `email` / `url` / `password`） | 同名 input |

```tsx
<AgentForm
  schema={{ rating: 'integer', comment: 'text' }}
  submitLabel="提交反馈"
  onSubmit={async (v) => {
    await fetch('/feedback', { method: 'POST', body: JSON.stringify(v) })
  }}
/>
```

#### `AgentActivity`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `activityId` | `string` | 与 `experience` 二选一 |
| `experience` | `ActivityExperience` | 优先 |

DOM：`<div class="agx-activity" data-type data-status>`，包含：

- 头部 `.agx-activity__header`：活跃时带 spinner，`.agx-activity__title`，有进度时显示百分比徽标；
- 活跃时显示 `.agx-progress`，进度未知时带 `data-indeterminate`；
- `.agx-activity__message`；
- 条目列表 `.agx-activity__items > li[data-status]`。

#### `AgentTask`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `runId` | `string` | 默认取最近一次 run |
| `className` | `string` | |

没有任务时渲染 `null`。DOM：`<div class="agx-task">`，包含：

- 头部 `.agx-task__header`：当前任务标题与 `completed/total`；
- 列表 `.agx-task__list > li.agx-task__item[data-status]`，每项含 `.agx-task__check`（完成为 ✓，出错为 !）和 `.agx-task__title`。

#### `AgentReasoning`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `part` | ``Extract<MessagePart, { type: 'reasoning' }>`` | 来自 `MessageExperience.parts` |

DOM：`<details class="agx-reasoning" data-streaming>`，`<summary>` 显示标签（如 "Thinking…" / "Thought for 3s"，有标题时追加 `· 标题`），正文为 `.agx-reasoning__text`。**流式时自动展开，结束后自动折叠**，用户也可以手动切换。

#### `AgentStatus`

| 属性 | 类型 |
| --- | --- |
| `className` | `string` |

DOM：`<span class="agx-status" data-status={status} role="status" aria-live="polite"><span class="agx-status__dot" />{statusLabel}</span>`。

#### `AgentProgress`

| 属性 | 类型 |
| --- | --- |
| `className` | `string` |

不活跃时渲染 `null`。DOM：`<div class="agx-progress" role="progressbar" data-indeterminate aria-valuenow aria-label>`，内部 `.agx-progress__bar` 的宽度为进度百分比。

#### `AgentErrors` / `AgentError`

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `className` | `string` | 加在**每个**错误元素上 |

只显示最近 3 条错误。每条错误为 `<div class="agx-error" role="alert" data-source>`，包含：

- `.agx-error__message`，其中 `.agx-error__code` 显示错误码；
- 可重试时显示 ↻ 按钮；
- 关闭按钮 ✕（派发 `ERROR_DISMISS`）。

`AgentError` 是别名。

#### `ActionButton` / `ActionBar`

```ts
function ActionButton(props: { action: ExperienceAction; size?: 'sm' }): JSX.Element
function ActionBar(props: { actions: ExperienceAction[]; className: string; size?: 'sm' }): JSX.Element | null
```

把 Experience 提供的 `ExperienceAction`（`{ type, label, intent, disabled?, run() }`）渲染为按钮：

- `ActionButton` 的类名为 `agx-button`；`intent` 不为 `default` 时追加 `agx-button--primary` / `agx-button--danger`，`size="sm"` 时追加 `agx-button--sm`，并带有 `data-action={type}`。
- **点击后在 `run()` 的 Promise 完成前保持禁用**，防止重复提交；`action.disabled` 为真时同样禁用。
- `ActionBar` 在 `actions` 为空时渲染 `null`，否则渲染 `<div className={className}>` 包裹的一组按钮。注意 `className` 是**必填**的。

#### `Markdown`

```ts
const Markdown: React.MemoExoticComponent<(props: { text: string; streaming?: boolean }) => JSX.Element>
```

内置的安全 Markdown 渲染器，也是消息文本的默认渲染方式：

- 用 `@agx-js/experience` 的 `parseMarkdown` 解析，**不使用 `innerHTML`**，模型输出的 HTML 会作为纯文本显示；
- 支持段落、标题、代码块（`<pre data-lang>`，未闭合时带 `data-open`）、有序/无序列表、引用、分割线、行内代码、粗体、斜体、删除线、链接（`target="_blank" rel="noopener noreferrer"`）和换行；
- 解析结果按 `text` 记忆化。`streaming` 参数被接受但当前未使用。

## 场景示例

以下示例均可直接复制使用（类型检查通过，并已在 jsdom 中渲染验证）。

### 1. 自定义工具卡片

使用 `ToolExperience` 的字段与动作，并用 `useTicker` 显示实时耗时。

```tsx
import type { ToolExperience } from '@agx-js/experience'
import type { Agent } from '@agx-js/core'
import { ActionBar, AgentChat, AgentProvider, useTicker, type AGXComponents, type ToolRendererProps } from '@agx-js/react'

interface SearchArgs {
  q?: string
}
interface SearchResult {
  items?: Array<{ title: string; url: string }>
}

function formatMs(ms: number) {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function SearchWebCard({ experience: tool }: ToolRendererProps) {
  // 仅在运行中每 500ms 重渲染一次，用于显示实时耗时
  const now = useTicker(tool.isRunning, 500)
  const elapsed = tool.duration ?? (tool.isRunning ? now - tool.toolCall.startedAt : undefined)
  const args = (tool.arguments ?? {}) as SearchArgs
  const result = tool.result as SearchResult | undefined

  return (
    <div className="agx-tool-call search-card" data-status={tool.status}>
      <div className="agx-tool-call__header">
        <span className="agx-tool-call__title">🔍 搜索：{tool.isStreamingArgs ? tool.argumentsText : args.q}</span>
        {elapsed !== undefined && <span className="agx-tool-call__duration">{formatMs(elapsed)}</span>}
        <span className="agx-badge" data-status={tool.status}>
          {tool.statusLabel}
        </span>
      </div>

      {result?.items && (
        <ul>
          {result.items.map((it) => (
            <li key={it.url}>
              <a href={it.url} target="_blank" rel="noreferrer">
                {it.title}
              </a>
            </li>
          ))}
        </ul>
      )}
      {tool.error && <p className="agx-tool-call__error">{tool.error.message}</p>}

      {/* 方式一：直接复用 Experience 提供的 actions（审批/拒绝/取消/重试按需出现） */}
      <ActionBar actions={tool.actions} className="agx-tool-call__actions" size="sm" />
    </div>
  )
}

/** 方式二：自己画审批按钮，调用 Experience 上的方法 */
export function DangerousToolCard({ experience: tool }: { experience: ToolExperience }) {
  if (!tool.canApprove) return <div>{tool.title}：{tool.statusLabel}</div>
  return (
    <div role="alertdialog">
      <p>{tool.interrupt?.message ?? `是否允许执行 ${tool.title}？`}</p>
      <pre>{tool.argumentsText}</pre>
      <button onClick={() => tool.reject('用户拒绝')}>拒绝</button>
      <button onClick={() => tool.approve()} disabled={!tool.canApprove}>
        允许
      </button>
    </div>
  )
}

// 组件映射放在模块顶层，保持引用稳定；'*' 兜底项要放在最后
const components: AGXComponents = {
  tools: {
    search_web: SearchWebCard,
    'fs.*': DangerousToolCard, // fs.delete / fs.write ...
  },
}

export function App({ agent }: { agent: Agent }) {
  return (
    <AgentProvider agent={agent} components={components}>
      <AgentChat />
    </AgentProvider>
  )
}
```

`tool.approve()` 派发 `TOOL_APPROVE`；工具挂着待处理中断时，该命令会同时解决中断，run 自动继续。

### 2. 自定义生成式 UI 组件

Agent 发出 `UI_RENDER`（AG-UI 中通常是自定义事件），`type` 为 `chart` / `rating`：

```tsx
import { useState } from 'react'
import type { Agent } from '@agx-js/core'
import { AgentChat, AgentProvider, type AGXComponents, type UIRendererProps } from '@agx-js/react'

interface ChartProps {
  title?: string
  data?: Array<{ label: string; value: number }>
}

/** 只读展示型组件 */
function BarChart({ experience: ui }: UIRendererProps) {
  const { title, data = [] } = ui.props as ChartProps
  const max = Math.max(1, ...data.map((d) => d.value))
  return (
    <figure className="agx-ui" data-type={ui.type} data-status={ui.status}>
      {title && <figcaption>{title}</figcaption>}
      {data.map((d) => (
        <div key={d.label} style={{ display: 'flex', gap: 8 }}>
          <span style={{ width: 80 }}>{d.label}</span>
          <span style={{ background: 'var(--agx-accent)', width: `${(d.value / max) * 100}%` }} />
          <span>{d.value}</span>
        </div>
      ))}
    </figure>
  )
}

/** 交互式组件：提交的值通过 UI_SUBMIT 回传给 Agent */
function RatingPicker({ experience: ui }: UIRendererProps) {
  const [score, setScore] = useState<number>((ui.value as number | undefined) ?? 0)
  if (!ui.isActive) return <p>已评分：{String(ui.value)} / 5</p>
  return (
    <div className="agx-ui">
      {ui.title && <div className="agx-ui__title">{ui.title}</div>}
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} aria-pressed={n === score} onClick={() => setScore(n)}>
          {'★'.repeat(n)}
        </button>
      ))}
      <button className="agx-button agx-button--primary" disabled={!score} onClick={() => ui.submit(score)}>
        {ui.submitLabel ?? '提交'}
      </button>
      <button className="agx-button" onClick={() => ui.cancel()}>
        跳过
      </button>
    </div>
  )
}

const components: AGXComponents = { ui: { chart: BarChart, rating: RatingPicker } }

export function App({ agent }: { agent: Agent }) {
  return (
    <AgentProvider agent={agent} components={components}>
      <AgentChat />
    </AgentProvider>
  )
}
```

提交后 `ui.status` 变为 `'submitted'`，`ui.value` 为提交值，`isActive` 变为 `false`。

### 3. 前端工具 useAgentTool

```tsx
import { useNavigate } from 'react-router-dom' // 或你的路由库
import { useAgentContext, useAgentTool } from '@agx-js/react'

interface CartItem {
  sku: string
  qty: number
}

export function CartTools({ cart, onAdd }: { cart: CartItem[]; onAdd(item: CartItem): void }) {
  const navigate = useNavigate()

  // 1) 普通前端工具：handler 在浏览器执行，返回值作为工具结果，run 自动继续
  useAgentTool<{ sku: string; qty?: number }, { ok: boolean; cartSize: number }>({
    name: 'add_to_cart',
    description: '把商品加入购物车',
    parameters: {
      type: 'object',
      properties: { sku: { type: 'string' }, qty: { type: 'integer', minimum: 1 } },
      required: ['sku'],
    },
    // handler 总是使用最新闭包（cart / onAdd），无需 useCallback
    handler: async ({ sku, qty = 1 }, ctx) => {
      ctx.reportProgress(0.5, `正在添加 ${sku}…`)
      onAdd({ sku, qty })
      return { ok: true, cartSize: cart.length + 1 }
    },
  })

  // 2) 需要人工审批的工具：卡片会显示 Reject / Approve
  useAgentTool<{ path: string }>({
    name: 'navigate',
    description: '跳转到应用内页面',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    requiresApproval: (args) => !args.path.startsWith('/products'),
    approvalMessage: (args) => `允许 Agent 跳转到 ${args.path} 吗？`,
    handler: ({ path }) => {
      navigate(path)
      return 'ok'
    },
  })

  // 3) 无 handler + render：渲染一个表单，用户提交的值即为工具结果
  useAgentTool({
    name: 'ask_shipping_address',
    description: '向用户询问收货地址',
    render: {
      type: 'form',
      props: { title: '收货地址', submitLabel: '确认' },
      schema: { name: 'string', phone: 'string', address: 'text' },
    },
  })

  return null
}
```

把 `CartTools` 放进 `AgentProvider` 子树即可；组件卸载后这些工具会自动注销。

### 4. 把应用状态告诉 Agent useAgentContext

```tsx
import { useAgentContext } from '@agx-js/react'

export function PageContext({ user, selection }: { user: { id: string; plan: string }; selection: string[] }) {
  useAgentContext('当前用户', user)              // 对象会被 JSON.stringify
  useAgentContext('选中的文档 ID', selection)
  useAgentContext('当前页面', location.pathname)  // 字符串原样发送
  return null
}
```

每次 run 的请求都会携带这些上下文；值变化时自动替换，组件卸载时移除。

### 5. 与 Agent 共享状态 useSharedState

Agent 通过 `STATE_SNAPSHOT` / `STATE_DELTA` 推送计划，用户勾选后通过 `STATE_UPDATE` 同步回去：

```tsx
import { useSharedState } from '@agx-js/react'

interface Plan {
  steps: Array<{ id: string; title: string; done: boolean }>
}

export function PlanEditor() {
  const [plan, setPlan] = useSharedState<Plan | undefined>()
  if (!plan?.steps) return null
  return (
    <ul>
      {plan.steps.map((s) => (
        <li key={s.id}>
          <label>
            <input
              type="checkbox"
              checked={s.done}
              onChange={() =>
                setPlan((prev) => ({
                  steps: (prev?.steps ?? []).map((x) => (x.id === s.id ? { ...x, done: !x.done } : x)),
                }))
              }
            />
            {s.title}
          </label>
        </li>
      ))}
    </ul>
  )
}
```

### 6. 用 headless hooks 构建完全自定义的聊天界面

不使用任何默认布局组件，只用 hooks；工具卡片和生成式 UI 仍复用默认组件（同样遵循 `components` 覆盖表）。

```tsx
import { memo } from 'react'
import {
  ActionButton,
  AgentGenerativeUI,
  AGXToolCall,
  Markdown,
  useAgentExperience,
  useComposer,
  useMessageExperience,
  useMessageList,
} from '@agx-js/react'

const Bubble = memo(function Bubble({ id }: { id: string }) {
  const m = useMessageExperience(id)
  if (!m) return null
  return (
    <div className={m.isUser ? 'bubble bubble--me' : 'bubble'}>
      {m.parts.map((p) => {
        switch (p.type) {
          case 'text':
            return <Markdown key={p.key} text={p.text} />
          case 'reasoning':
            return (
              <details key={p.key} open={p.isStreaming}>
                <summary>{p.label}</summary>
                {p.text}
              </details>
            )
          case 'tool-call':
            return <AGXToolCall key={p.key} toolCallId={p.toolCallId} />
          case 'ui':
            return <AgentGenerativeUI key={p.key} uiId={p.uiId} />
          default:
            return null
        }
      })}
      {m.isPendingContent && <span className="dots">…</span>}
      {m.actions.map((a) => (
        <ActionButton key={a.type} action={a} size="sm" />
      ))}
    </div>
  )
})

function Composer() {
  const c = useComposer({ placeholder: '输入消息，Enter 发送' })
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void c.controller.submit()
      }}
    >
      <textarea
        value={c.value}
        placeholder={c.placeholder}
        onChange={(e) => c.controller.setValue(e.target.value)}
        onKeyDown={(e) => {
          if (c.controller.handleKeyDown({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing })) e.preventDefault()
        }}
      />
      {c.canStop ? (
        <button type="button" onClick={() => c.controller.stop()}>
          {c.stopLabel}
        </button>
      ) : (
        <button type="submit" disabled={!c.canSubmit}>
          {c.submitLabel}
        </button>
      )}
    </form>
  )
}

export function MyChat() {
  const list = useMessageList()
  const agent = useAgentExperience()
  return (
    <section className="my-chat">
      <header>
        {agent.statusLabel}
        {agent.canCancel && <button onClick={() => agent.cancel()}>停止</button>}
      </header>
      <main>
        {list.isEmpty && <p>{list.emptyLabel}</p>}
        {list.messageIds.map((id) => (
          <Bubble key={id} id={id} />
        ))}
        {list.showTypingIndicator && <p>对方正在输入…</p>}
      </main>
      <Composer />
    </section>
  )
}
```

要点：列表只订阅 `messageIds`，每个 `Bubble` 用 `memo` 包裹并订阅自己的消息，流式输出时只有一个气泡重渲染。

### 7. 自定义 Message / Text 渲染器

```tsx
import type { Agent } from '@agx-js/core'
import { AgentChat, AgentProvider, Markdown, MessageView, type AGXComponents, type MessageRendererProps } from '@agx-js/react'

/** 替换文本渲染：流式输出时在末尾追加光标 */
function StreamingText({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <>
      <Markdown text={text} />
      {streaming && <span className="cursor">▍</span>}
    </>
  )
}

/** 替换整条消息：加头像和时间，正文仍复用默认的 MessageView */
function MessageWithAvatar({ experience: m }: MessageRendererProps) {
  return (
    <div className="row" data-role={m.role}>
      <img className="avatar" src={m.isUser ? '/me.png' : '/bot.png'} alt="" />
      <div>
        <time>{new Date(m.createdAt).toLocaleTimeString()}</time>
        <MessageView experience={m} />
      </div>
    </div>
  )
}

const components: AGXComponents = { Text: StreamingText, Message: MessageWithAvatar }

export function App({ agent }: { agent: Agent }) {
  return (
    <AgentProvider agent={agent} components={components}>
      <AgentChat />
    </AgentProvider>
  )
}
```

`Text` 只影响 `MessageView` 中的文本片段。如果自定义 `Message` 没有复用 `MessageView`，`Text` 不会生效。想接入其他 Markdown 库（如 `react-markdown` + 代码高亮）时，替换 `Text` 即可。

### 8. 在模态框中处理中断与审批

```tsx
import { useEffect, useRef } from 'react'
import { AgentInterrupt, usePendingInterrupts } from '@agx-js/react'

/** 把所有待处理的中断（含工具审批）集中显示在一个模态框里 */
export function InterruptModal() {
  const pending = usePendingInterrupts()
  const ref = useRef<HTMLDialogElement>(null)
  const current = pending[0]

  useEffect(() => {
    const dlg = ref.current
    if (!dlg) return
    if (current && !dlg.open) dlg.showModal()
    if (!current && dlg.open) dlg.close()
  }, [current])

  return (
    <dialog ref={ref} className="agx-root" onCancel={(e) => e.preventDefault()}>
      {current && (
        <>
          {pending.length > 1 && <small>还有 {pending.length - 1} 个待处理</small>}
          {/* 直接传 experience：渲染标题、消息、工具参数、表单与按钮 */}
          <AgentInterrupt experience={current} />
        </>
      )}
    </dialog>
  )
}

/** 也可以完全自绘 */
export function ApprovalBar() {
  const pending = usePendingInterrupts()
  return (
    <>
      {pending
        .filter((i) => i.isApproval)
        .map((i) => (
          <div key={i.id} role="alert">
            {i.title}：{i.message}
            <button onClick={() => i.reject()}>拒绝</button>
            <button onClick={() => i.approve()}>同意</button>
          </div>
        ))}
    </>
  )
}
```

使用模态框时，可以通过 `<AgentChat messageList={{ showInterrupts: false }} />` 关闭列表内的独立中断，避免重复显示。工具卡片内联的审批按钮不受该选项影响；如果只想在模态框中审批，可以为这些工具注册自定义卡片。

### 9. 集成 Devtools

```tsx
import { useEffect } from 'react'
import { mountDevtoolsPanel } from '@agx-js/devtools'
import { useAgent } from '@agx-js/react'

/** 开发环境下挂载 AGX 调试面板，卸载时清理 */
export function AGXDevtools({ open = false }: { open?: boolean }) {
  const agent = useAgent()
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return
    const panel = mountDevtoolsPanel(agent, { open })
    return () => panel.destroy()
  }, [agent, open])
  return null
}
```

```tsx
<AgentProvider agent={agent}>
  <AgentChat />
  <AGXDevtools />
</AgentProvider>
```

面板提供事件时间线、状态 diff、时间旅行和会话导出；`createDevtools(agent, { reduxDevtools: true })` 可以只接入 Redux DevTools 扩展而不显示面板。详见 [devtools.md](./devtools.md)。

## 注意事项 / FAQ

**Q：报错 `AGX: hooks and components must be used inside <AgentProvider agent={agent}>`？**
在 Provider 之外调用了 hook 或渲染了组件。常见原因有：

- 在渲染 `AgentProvider` 的同一个组件里直接调用 hook（应把 hook 移到子组件）；
- 通过 Portal 或另一个 `createRoot` 渲染的子树没有包裹 Provider。注意 React Portal 会继承 context，但独立的 root 不会。

**Q：支持 SSR / React Server Components 吗？**
hooks 都用 `useSyncExternalStore` 实现，并把客户端快照同时作为服务端快照，可以在服务端渲染出当前状态（例如用 `createAgent({ initialState })` 恢复的会话）。需要注意：

- 组件和 hooks 都依赖 context 与 hooks，必须在客户端组件中使用（Next.js App Router 中需要 `'use client'`）；
- 在服务端为**每个请求**创建独立的 `Agent`，不要在模块顶层共享；
- `useComposer` 在创建控制器时就订阅了 agent，而服务端不会执行 effect 清理，因此服务端渲染 `AgentComposer` 后应丢弃该 agent；
- `AgentMessageList` 使用了 `useLayoutEffect`，在 React 18 的服务端渲染中会打印警告（React 19 不会）。

最简单的做法是只在客户端渲染聊天区域。

**Q：StrictMode 下有什么问题？**
`useAgentTool`、`useAgentContext` 和 Experience hooks 在 StrictMode 的“挂载 → 卸载 → 再挂载”下工作正常。**已知问题**：`useComposer`（以及使用它的 `AgentComposer` / `AgentChat`）在开发模式的 StrictMode 下，第一次模拟卸载时会调用 `controller.destroy()`，取消对 Agent 状态的订阅。由于控制器由 `useMemo` 缓存、不会重建，之后 Agent 状态变化（开始或结束 run）不再刷新输入框，表现为 run 进行中**不显示停止按钮**。输入文字时快照会按当前状态重新计算，所以 `canSubmit` 仍然正确。该问题只影响开发环境（生产构建不会双重执行 effect）。如果需要在开发时验证停止按钮，可以暂时把聊天区域移出 `StrictMode`。

**Q：性能建议？**

- 流式场景在 `createAgent` 中设置 `notify: (flush) => requestAnimationFrame(flush)`；
- `components` 覆盖表、`useExperience` 的 `def` 都放在模块顶层；
- 自定义 selector 返回新对象 / 数组时，给 `useAgentState` 传 `shallowEqual`；
- 自定义列表时，父组件只订阅 id 列表（`useMessageList().messageIds`），子项用 `memo` 包裹并各自订阅（见 [场景 6](#_6-用-headless-hooks-构建完全自定义的聊天界面)）；
- `useTicker` 只在需要时激活（`active = tool.isRunning`）。

**Q：如何切换 / 重置会话？**
派发 `SESSION_RESET`：`useDispatch()(commands.resetSession())`，或调用 `useAgentExperience().reset()`。要切换到另一个 `Agent` 实例，直接修改 `AgentProvider` 的 `agent` 属性即可，所有 hooks 会重新订阅，composer 与 Experience store 会重建。

**Q：按钮文案如何本地化？**
文案来自 `@agx-js/experience` 的 labels：`setExperienceLabels(zhCN)`，或传入部分覆盖，例如 `setExperienceLabels({ actions: { send: '发送' } })`。请在首次渲染之前调用；之后修改的文案只在对应 Experience 重新计算时生效。

**Q：为什么自定义的生成式 UI 类型只显示一段 JSON？**
默认的 `AgentGenerativeUI` 只会为带 schema 的 UI 渲染表单；其余类型需要在 `components.ui` 中注册组件（见 [场景 2](#_2-自定义生成式-ui-组件)）。

## 相关文档

- 技术文档
  - [01 · 架构总览](../technical/01-architecture.md)
  - [02 · 状态模型](../technical/02-state-model.md)
  - [04 · Agent 运行时](../technical/04-agent-runtime.md)（前端工具、审批、自动续跑）
  - [07 · Experience 层](../technical/07-experience-layer.md)
  - [08 · 渲染器](../technical/08-renderers.md)（React / Vue / Web Components 实现细节、DOM 约定）
  - [09 · Devtools、回放与测试](../technical/09-devtools-replay-testing.md)
  - [11 · 扩展指南](../technical/11-extending.md)
- 包文档
  - [@agx-js/core](./core.md)
  - [@agx-js/protocol-agui](./protocol-agui.md)
  - [@agx-js/experience](./experience.md)
  - [@agx-js/vue](./vue.md)
  - [@agx-js/web-components](./web-components.md)
  - [@agx-js/devtools](./devtools.md)
  - [@agx-js/theme](./theme.md)
