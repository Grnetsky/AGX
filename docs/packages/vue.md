# @agx-js/vue

> AGX 的 Vue 3 渲染器：一个插件 / Provider、一组基于 `shallowRef` 的 composables，以及一套可逐个替换的默认组件。

[[toc]]

## 概述

`@agx-js/vue` 把 AGX 的 `Agent`（状态 + 命令）和 Experience 模型（工具卡片、消息、审批……的 UI 模型）接入 Vue 3，包含三部分：

- **插件与上下文**：`AGXPlugin`（应用级）或 `AgentProvider` 组件（子树级），通过 `provide / inject` 注入 `Agent` 实例和组件覆盖表；
- **Composables**：
  - 状态类（`useAgentState`、`useMessages`、`useSharedState`……）：订阅 `AgentState` 的一个切片，返回只读 `ShallowRef`；
  - Experience 类（`useToolExperience`、`useMessageList`……）：拿到带标签、能力（`canApprove` 等）和动作的 UI 模型；
  - 控制器类（`useComposer`、`useForm`）；
  - 注册类（`useAgentTool`、`useAgentContext`）：随组件生命周期注册前端工具和上下文；
- **默认组件**：`AgentChat` 开箱即用，也可以用 `AgentMessageList`、`AGXToolCall`、`AgentInterrupt`、`AgentComposer` 等自行拼装。所有组件输出与 `@agx-js/react`、`@agx-js/web-components` 相同的 `agx-*` 类名和 `data-*` 属性，由 `@agx-js/theme` 提供样式。

组件全部用**渲染函数**（`defineComponent` + `h`）编写，不是 `.vue` 单文件组件：库本身不需要 SFC 编译器，可以在任何构建工具（甚至无构建）中使用；你自己的代码当然可以照常写 SFC。

组件只是 Experience 的薄视图，**不包含任何 Agent 业务逻辑**。同一个 `Agent` 可以同时被 Vue、React、Web Components 渲染，表现一致。

在分层结构中的位置：

```
Protocol（@agx-js/protocol-agui）   协议事件 → AGX 事件
   ▼
State（@agx-js/core）               AgentState / 命令 / 前端工具
   ▼
Experience（@agx-js/experience）    ToolExperience、MessageExperience、Composer…
   ▼
Renderer（@agx-js/vue）             ← 本包：composables + 默认组件
```

**依赖**

| 包 | 类型 | 说明 |
| --- | --- | --- |
| `@agx-js/core` | dependency | `Agent`、`AgentState`、命令、`ClientTool` 等 |
| `@agx-js/experience` | dependency | Experience 定义、Composer / Form 控制器、安全 Markdown 解析 |
| `vue` | peerDependency | `>=3.3`（使用 `toValue`、`MaybeRefOrGetter`） |

内部实现（响应式桥接、为什么用 `shallowRef`）见 [08 · 渲染器](../technical/08-renderers.md)。

## 安装

```bash
pnpm add @agx-js/core @agx-js/vue vue
# 可选：默认主题（强烈推荐，否则默认组件没有样式）
pnpm add @agx-js/theme
# 可选：连接 AG-UI 后端
pnpm add @agx-js/protocol-agui
```

在入口处引入一次样式表：

```ts
import '@agx-js/theme/agx.css'
```

默认组件的样式作用于 `.agx-root` 容器内（`AgentChat` 根节点自带 `agx-chat agx-root` 类）。单独使用 `AGXToolCall` 等组件时，请在外层包一个 `class="agx-root"` 的元素。主题变量与明暗模式见 [@agx-js/theme](./theme.md)。

## 快速开始

### 全局插件：`AGXPlugin`

```ts
// main.ts
import { createApp } from 'vue'
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'
import { AGXPlugin } from '@agx-js/vue'
import '@agx-js/theme/agx.css'
import App from './App.vue'

const agent = createAgent({
  adapter: new AGUIAdapter({ url: '/api/agui' }),
})

createApp(App).use(AGXPlugin, { agent }).mount('#app')
```

```vue
<!-- App.vue -->
<script setup lang="ts">
import { AgentChat, AgentStatus, AgentTask } from '@agx-js/vue'
</script>

<template>
  <div class="agx-root">
    <header><AgentStatus /></header>
    <AgentTask />
    <AgentChat style="height: 600px" />
  </div>
</template>
```

`AGXPlugin` **只提供上下文，不全局注册组件**，组件需要按需 `import`（或自行 `app.component('AgentChat', AgentChat)`）。

不写 SFC 时，同样的应用可以用 `h()` 写（与 `examples/playground/src/vue-app.ts` 一致）：

```ts
import { createApp, defineComponent, h } from 'vue'
import type { Agent } from '@agx-js/core'
import { AgentChat, AgentStatus, AgentTask, AGXPlugin } from '@agx-js/vue'

const App = defineComponent({
  setup: () => () => h('div', { class: 'stack' }, [h('div', { class: 'bar' }, [h(AgentStatus)]), h(AgentTask), h(AgentChat)]),
})

export function mountVue(el: HTMLElement, agent: Agent) {
  createApp(App).use(AGXPlugin, { agent }).mount(el)
}
```

### 局部 Provider：`AgentProvider`

一个页面里有多个互相独立的 Agent（多个聊天面板、对比视图……）时，用 `AgentProvider` 只给某个子树提供 Agent：

```vue
<!-- ChatPanel.vue -->
<script setup lang="ts">
import { onBeforeUnmount } from 'vue'
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'
import { AgentChat, AgentProvider } from '@agx-js/vue'

const props = defineProps<{ endpoint: string }>()

// 每个面板一个独立的 Agent 实例
const agent = createAgent({ adapter: new AGUIAdapter({ url: props.endpoint }) })
onBeforeUnmount(() => agent.destroy())
</script>

<template>
  <AgentProvider :agent="agent">
    <AgentChat />
  </AgentProvider>
</template>
```

::: warning
`AgentProvider` 只对它的**后代**生效。渲染 `AgentProvider` 的这个组件自己的 `setup` 里不能调用 `useAgent()` 等 composable（此时还注入不到）。需要在同一层访问时，直接使用你手里的 `agent` 变量。
:::

### 不需要服务端：`MockAdapter` / `createTestAgent`

`@agx-js/core` 自带内存适配器，适合原型、演示和测试。Agent 会自动产生 `RUN_STARTED` / `RUN_FINISHED`，handler 只需要发出消息、工具调用等事件：

```ts
// mock-agent.ts
import { createAgent, createTestAgent, echoHandler, fixtures, MockAdapter } from '@agx-js/core'

// 方式一：createTestAgent + echoHandler —— 原样回显用户输入（流式）
export const echoAgent = createTestAgent({ handler: echoHandler({ prefix: '你说的是：', delay: 30 }) })

// 方式二：createAgent + MockAdapter —— 脚本化回复：一段文字 + 一次工具调用
export const scriptedAgent = createAgent({
  adapter: new MockAdapter({
    handler: async ({ request, emit, sleep }) => {
      const messageId = `msg_${request.runId}`
      const events = [
        ...fixtures.text(messageId, '你好，我是一个 **Mock** 智能体。', { chunkSize: 2 }),
        ...fixtures.toolCall(`tc_${request.runId}`, 'get_weather', { city: '杭州' }, { messageId, result: { tempC: 21, summary: '多云' } }),
      ]
      for (const e of events) {
        await sleep(30)
        emit(e)
      }
    },
  }),
})
```

```vue
<!-- MockApp.vue -->
<script setup lang="ts">
import { AgentChat, AgentProvider } from '@agx-js/vue'
import { scriptedAgent } from './mock-agent'
</script>

<template>
  <AgentProvider :agent="scriptedAgent">
    <AgentChat />
  </AgentProvider>
</template>
```

`createTestAgent` 与 `createAgent({ adapter: new MockAdapter() })` 的区别：前者固定 `sessionId: 'test-session'`、默认立即标记为已连接，并暴露 `agent.mock`（可读取 `mock.runRequests` 断言发送内容）。`fixtures` 与 `MockAdapter` 的完整说明见 [@agx-js/core](./core.md)。

默认界面文案是英文，需要中文时在启动时调用一次：

```ts
import { setExperienceLabels, zhCN } from '@agx-js/experience'
setExperienceLabels(zhCN)
```

## 核心概念

### 插件 vs Provider

两者注入的是同一个上下文对象 `AGXVueContext`（键为 `AGX_KEY`）：

```ts
interface AGXVueContext {
  agent: Agent
  components: AGXVueComponents
}
```

| | `app.use(AGXPlugin, { agent, components })` | `<AgentProvider :agent :components>` |
| --- | --- | --- |
| 作用范围 | 整个应用（`app.provide`） | 组件子树（`provide`） |
| 典型场景 | 单 Agent 应用 | 多个 Agent、局部覆盖组件 |
| 嵌套 | — | 内层 Provider 覆盖外层（标准 `inject` 就近规则） |

注意：上下文在 `setup` 时**只注入一次，不是响应式的**。在 `AgentProvider` 上替换 `agent` 或 `components` prop 不会生效，需要切换时加 `:key` 强制重建子树：

```vue
<AgentProvider :key="agent.id" :agent="agent">…</AgentProvider>
```

所有 composable 都通过 `useAGXContext()` 读取上下文；找不到时抛出 `AGX: use inside <AgentProvider :agent="agent"> or install AGXPlugin`。

### 组件覆盖表与 `resolveByName`

`components` 用来替换默认组件的局部渲染：

```ts
interface AGXVueComponents {
  tools?: Record<string, Component> // 按工具名替换工具卡片，props: { experience: ToolExperience }
  ui?: Record<string, Component> // 按生成式 UI 类型替换，props: { experience: GenerativeUIExperience }
  Message?: Component // 替换整条消息，props: { experience: MessageExperience }
  Text?: Component // 替换文本段（默认是 Markdown），props: { text: string; streaming: boolean }
}
```

`tools` / `ui` 按名称匹配，匹配顺序（`resolveByName`）：

1. **精确匹配**：`map[name]`；
2. **前缀通配**：按对象键的书写顺序找第一个以 `*` 结尾且 `name` 以其前缀开头的键，例如 `'db.*'` 匹配 `db.query`、`db.delete`；
3. **全局兜底**：`map['*']`；
4. 都没有则使用默认组件。

```ts
app.use(AGXPlugin, {
  agent,
  components: {
    tools: { get_weather: WeatherCard, 'db.*': DangerousToolCard, '*': CompactTool },
    ui: { rating: RatingPicker },
  },
})
```

自定义组件需要**声明 `experience` prop**（`defineProps<{ experience: ToolExperience }>()`），否则它会作为普通 attribute 落到根元素上。

### 响应式桥接

AGX 的状态是不可变对象，每次变化替换引用。本包的桥接方式：

- `useAgentState(selector)` 用 `shallowRef` 保存选择结果，`agent.subscribe` 时重新计算，只有 `equals(prev, next)` 为假时才替换 `.value`；
- Experience composable 同样把快照放进 `shallowRef`，Experience 层自己做了记忆化，输入不变就返回同一个对象；
- 订阅在 `onScopeDispose` 时自动取消——组件卸载或 `effectScope.stop()` 时都会清理。

因此 composable 返回的值是**只读快照**：在模板中直接读，不要修改它（修改既不会触发更新，也会破坏状态）。要改变状态，调用 Experience 上的方法（`approve()`、`submit()`）或发命令（`useDispatch()`）。为什么不用 `ref` / `reactive` 见 [08 · 渲染器 §3.2](../technical/08-renderers.md#_3-2-响应式桥接)。

### `MaybeRefOrGetter` 参数

接受 ID 的 Experience composable（`useToolExperience`、`useMessageExperience`、`useInterruptExperience`、`useActivityExperience`、`useGenerativeUI`、`useToolCallList`、`useTaskExperience`）参数类型是 `MaybeRefOrGetter`：可以传字面量、`ref` 或 getter。参数变化时会销毁旧的 Experience store 并重建：

```ts
const props = defineProps<{ toolCallId: string }>()
const tool = useToolExperience(() => props.toolCallId) // 跟随 prop 变化
// useToolExperience(props.toolCallId)                 // 只取初始值，之后不再跟随
```

`useMessageList(options)`、`useActivityList(options)`、`useVisibleMessages(options)` 的参数是**普通对象**，只在调用时读取一次。

## API 参考

本包从 `src/index.ts` 导出以下全部内容：

| 分类 | 导出 |
| --- | --- |
| 插件与上下文 | `AGXPlugin`、`AgentProvider`、`provideAgent`、`useAGXContext`、`useAgent`、`AGX_KEY`、`resolveByName`、类型 `AGXVueComponents`、`AGXVueContext` |
| 状态 | `useAgentState`、`useAgentStatus`、`useConnectionStatus`、`useAgentMessages`、`useMessages`、`useVisibleMessages`、`useToolCalls`、`useRuns`、`useActivities`、`useInterrupts`、`useSession`、`useAgentErrors`、`useSharedState`、`useDispatch` |
| Experience | `useExperience`、`useToolExperience`、`useToolCallList`、`useMessageExperience`、`useMessageList`、`useInterruptExperience`、`usePendingInterrupts`、`useActivityExperience`、`useActivityList`、`useTaskExperience`、`useProgress`、`useAgentExperience`、`useErrorExperience`、`useGenerativeUI` |
| 控制器 | `useComposer`、`useForm` |
| 注册 | `useAgentTool`、`useAgentContext` |
| 组件 | `AgentChat`、`AgentMessageList`、`AgentMessage`、`MessageView`、`AgentComposer`、`AGXToolCall` / `AgentToolCall`、`AgentInterrupt` / `AgentApproval`、`AgentInterrupts`、`AgentGenerativeUI`、`AgentForm`、`AgentActivity`、`AgentTask`、`AgentReasoning`、`AgentStatus`、`AgentProgress`、`AgentErrors` / `AgentError`、`ActionButton`、`Markdown` |

### 插件与上下文

#### `AGXPlugin`

```ts
const AGXPlugin: {
  install(app: App, options: { agent: Agent; components?: AGXVueComponents }): void
}
```

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `agent` | `Agent` | 必填 | 由 `createAgent()` / `createTestAgent()` 创建 |
| `components` | `AGXVueComponents` | `{}` | 组件覆盖表 |

只做 `app.provide(AGX_KEY, { agent, components })`，不注册全局组件，也不会在 `app.unmount()` 时销毁 Agent（需要时自己调用 `agent.destroy()`）。

#### `AgentProvider`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `agent` | `Agent` | 必填 | 提供给子树的 Agent |
| `components` | `AGXVueComponents` | `{}` | 组件覆盖表 |

- **插槽**：`default`。不渲染任何包裹元素，直接输出默认插槽内容。
- 两个 prop 在 `setup` 时读取一次（见[插件 vs Provider](#插件-vs-provider)）。

#### `provideAgent(agent, components?)`

```ts
function provideAgent(agent: Agent, components?: AGXVueComponents): void
```

在你自己组件的 `setup` 中调用，效果等同于用 `AgentProvider` 包住该组件的子树（该组件自己仍然注入不到）。适合封装"带 Agent 的布局组件"：

```ts
const Workspace = defineComponent({
  props: { agent: { type: Object as PropType<Agent>, required: true } },
  setup(props, { slots }) {
    provideAgent(props.agent, { tools: { '*': CompactTool } })
    return () => h('div', { class: 'agx-root' }, slots.default?.())
  },
})
```

#### `useAGXContext()` / `useAgent()`

```ts
function useAGXContext(): AGXVueContext
function useAgent(): Agent
```

读取注入的上下文 / Agent。在 `setup`（或 `app.runWithContext`）之外调用会抛错。拿到 `Agent` 后可以使用它的全部 API（`sendMessage`、`cancel`、`retry`、`registerTool`……，见 [@agx-js/core](./core.md)）。

#### `AGX_KEY`

```ts
const AGX_KEY: InjectionKey<AGXVueContext>
```

注入键。一般不需要直接使用；测试中可以用 `mount(Comp, { global: { provide: { [AGX_KEY as symbol]: { agent, components: {} } } } })` 注入。

#### `resolveByName(map, name)`

```ts
function resolveByName<C>(map: Record<string, C> | undefined, name: string): C | undefined
```

组件覆盖表的匹配函数（精确 → 前缀 `xxx*` → `*`）。写自己的分发逻辑时可以复用：

```ts
resolveByName({ 'db.*': A, '*': B }, 'db.query') // A
resolveByName({ 'db.*': A, '*': B }, 'search') // B
resolveByName(undefined, 'x') // undefined
```

### 状态 composables

#### `useAgentState(selector, equals?)`

```ts
function useAgentState<T>(
  selector: (state: AgentState) => T,
  equals?: (a: T, b: T) => boolean, // 默认 Object.is
): Readonly<ShallowRef<T>>
```

订阅 `AgentState` 的任意切片。每次状态变化都会执行 `selector`，`equals` 判断为不相等时才更新 ref。

```ts
import { shallowEqual } from '@agx-js/core'

const title = useAgentState((s) => s.session.title)
const counts = useAgentState(
  (s) => ({ messages: s.order.messages.length, tools: s.order.toolCalls.length }),
  shallowEqual, // selector 每次返回新对象时，必须提供比较函数，否则每次状态变化都会触发更新
)
```

`AgentState` 的结构见 [02 · 状态模型](../technical/02-state-model.md)，内置记忆化 selector 见 [@agx-js/core](./core.md)。

#### 便捷状态 composables

都返回 `Readonly<ShallowRef<…>>`：

| Composable | 值类型 | 等价于 |
| --- | --- | --- |
| `useAgentStatus()` | `AgentStatus`（`'initializing' \| 'connecting' \| 'idle' \| 'running' \| 'waiting' \| 'completed' \| 'error' \| 'disconnected'`） | `s.status` |
| `useConnectionStatus()` | `ConnectionStatus`（`'disconnected' \| 'connecting' \| 'connected' \| 'error'`） | `s.connection` |
| `useAgentMessages()` / `useMessages()` | `MessageState[]`（全部，包括 tool/system） | `selectMessages` |
| `useVisibleMessages(options?)` | `MessageState[]` | `selectVisibleMessages(s, options)` |
| `useToolCalls()` | `ToolCallState[]` | `selectToolCalls` |
| `useRuns()` | `RunState[]` | `selectRuns` |
| `useActivities()` | `ActivityState[]` | `selectActivities` |
| `useInterrupts()` | `InterruptState[]`（仅 `pending`） | `selectPendingInterrupts` |
| `useSession()` | `SessionState` | `s.session` |
| `useAgentErrors()` | `AGXError[]` | `s.errors` |

`useVisibleMessages` 的 `options: VisibleMessageOptions` 为 `{ includeTool?, includeSystem?, includeHidden? }`，默认隐藏 tool / system / `metadata.hidden` 消息。

```vue
<script setup lang="ts">
import { useAgentStatus, useToolCalls } from '@agx-js/vue'
const status = useAgentStatus()
const tools = useToolCalls()
</script>

<template>
  <span :data-status="status">{{ status }} · {{ tools.length }} 次工具调用</span>
</template>
```

#### `useSharedState<T>()`

```ts
function useSharedState<T = unknown>(): Ref<T>
```

与 Agent 的共享状态（`AgentState.sharedState`，AG-UI 中的 `state`）双向绑定。返回一个**可写 `computed`**：

- 读：当前 `sharedState`；
- 写：`shared.value = next` 会派发 `{ type: 'STATE_UPDATE', state: next }`，**整体替换**共享状态，并随下一次运行发送给 Agent。

因此可以直接 `v-model="shared"`（共享状态是原始值时），但**不能** `v-model="shared.city"` 或 `shared.value.city = 'x'`——那是在原地修改只读快照，不会触发 setter。对象状态请整体替换，见[场景示例 5](#_5-共享状态与-v-model)。初始值可通过 `createAgent({ sharedState })` 设置。

#### `useDispatch()`

```ts
function useDispatch(): (command: AGXCommand) => Promise<void>
```

返回绑定到当前 Agent 的 `dispatch`。配合 `@agx-js/core` 的 `commands` 构造器使用：

```ts
import { commands } from '@agx-js/core'
import { useDispatch } from '@agx-js/vue'

const dispatch = useDispatch()
const resetSession = () => dispatch(commands.resetSession())
const dismissErrors = () => dispatch({ type: 'ERROR_DISMISS' })
```

全部 20 种命令见 [@agx-js/core](./core.md)。

### Experience composables

#### `useExperience(def, params)`

```ts
function useExperience<P, T, I extends readonly unknown[]>(
  def: ExperienceDefinition<P, T, I>,
  params: MaybeRefOrGetter<P>,
): Readonly<ShallowRef<T>>
```

把任意 Experience 定义（内置或自定义，见 [@agx-js/experience](./experience.md)）绑定为 `shallowRef`。

- `setup` 时立即创建 store 并同步得到第一个快照；
- 通过 `watch(() => JSON.stringify(toValue(params)))` 检测参数变化，变化时销毁旧 store、重建新 store。因此 `params` 应是可 JSON 序列化的普通数据（函数等不可序列化字段不参与变化检测）；
- 作用域销毁时销毁 store。

```ts
import { defineExperience } from '@agx-js/experience'
import { useExperience } from '@agx-js/vue'

// 自定义 Experience：某次运行的工具调用统计
const toolStats = defineExperience({
  name: 'tool-stats',
  inputs: (state, p: { runId?: string }) => [state.toolCalls, p.runId] as const,
  build: ([toolCalls, runId]) => {
    const list = Object.values(toolCalls).filter((t) => !runId || t.runId === runId)
    return { total: list.length, failed: list.filter((t) => t.status === 'error').length }
  },
})

const runId = ref<string>()
const stats = useExperience(toolStats, () => ({ runId: runId.value }))
```

#### 内置 Experience composables

都返回 `Readonly<ShallowRef<…>>`。各 Experience 类型的字段详见 [@agx-js/experience](./experience.md) 与 [07 · Experience 层](../technical/07-experience-layer.md)。

| Composable | 参数 | 值类型 |
| --- | --- | --- |
| `useToolExperience(toolCallId)` | `MaybeRefOrGetter<string>` | `ToolExperience \| undefined` |
| `useToolCallList(runId?)` | `MaybeRefOrGetter<string \| undefined>` | `ToolCallListExperience`（`toolCalls` / `running` / `awaitingApproval` / `failed`） |
| `useMessageExperience(messageId)` | `MaybeRefOrGetter<string>` | `MessageExperience \| undefined` |
| `useMessageList(options?)` | `VisibleMessageOptions`（非响应式） | `MessageListExperience` |
| `useInterruptExperience(interruptId)` | `MaybeRefOrGetter<string>` | `InterruptExperience \| undefined` |
| `usePendingInterrupts()` | — | `InterruptExperience[]`（全部待处理中断，含绑定到工具调用的审批） |
| `useActivityExperience(activityId)` | `MaybeRefOrGetter<string>` | `ActivityExperience \| undefined` |
| `useActivityList(options?)` | `{ runId?: string; activeOnly?: boolean; types?: string[] }`（非响应式） | `ActivityExperience[]` |
| `useTaskExperience(runId?)` | `MaybeRefOrGetter<string \| undefined>`，缺省为当前/最近一次运行 | `TaskExperience` |
| `useProgress()` | — | `ProgressExperience`（`isActive` / `isIndeterminate` / `value` / `label`） |
| `useAgentExperience()` | — | `AgentExperience`（`status`、`statusLabel`、`isBusy`、`canCancel`、`actions`、`cancel()`……） |
| `useErrorExperience()` | — | `ErrorExperience`（`errors`、`latest`、`hasErrors`、`dismissAll()`） |
| `useGenerativeUI(uiId)` | `MaybeRefOrGetter<string>` | `GenerativeUIExperience \| undefined` |

按 ID 查找的 Experience 在找不到实体时值为 `undefined`，模板中记得 `v-if`。

```vue
<script setup lang="ts">
import { useToolExperience } from '@agx-js/vue'

const props = defineProps<{ id: string }>()
const tool = useToolExperience(() => props.id)
</script>

<template>
  <div v-if="tool">
    {{ tool.title }} — {{ tool.statusLabel }}
    <button v-if="tool.canApprove" @click="tool.approve()">批准</button>
    <button v-if="tool.canReject" @click="tool.reject('不需要')">拒绝</button>
  </div>
</template>
```

### 控制器 composables

#### `useComposer(options?)`

```ts
function useComposer(options?: Omit<ComposerOptions, 'agent'>): {
  state: ShallowRef<ComposerSnapshot>
  controller: ComposerController
}
```

输入框模型（草稿、附件、能否发送 / 停止）。`options` 在调用时读取一次：

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `allowSendWhileRunning` | `boolean` | `false` | 运行中也允许发送 |
| `allowSendWhileWaiting` | `boolean` | `false` | 等待中断处理时也允许发送 |
| `placeholder` | `string` | 文案表中的默认值 | |
| `initialValue` | `string` | `''` | |
| `maxLength` | `number` | — | |
| `transform` | `(content: MessageContent[]) => MessageContent[]` | — | 发送前改写内容 |

`state.value`：`value`、`attachments`、`status`、`isRunning`、`isWaiting`、`disabled`、`canSubmit`、`canStop`、`placeholder`、`submitLabel`、`stopLabel`。

`controller`：`setValue(v)`、`addAttachment(a)`、`removeAttachment(id)`、`clear()`、`submit(): Promise<boolean>`、`stop()`、`handleKeyDown(e): boolean`（Enter 发送、Shift+Enter 换行、尊重输入法组合，返回 `true` 时应 `preventDefault()`）。作用域销毁时自动 `destroy()`。完整用法见[场景示例 6](#_6-完全自定义的聊天界面)。

#### `useForm(schema, options?)`

```ts
function useForm(
  schema: unknown,
  options?: { initialValues?: unknown; onChange?: (v: Record<string, unknown>) => void },
): { state: ShallowRef<FormSnapshot>; form: FormController }
```

无界面的表单控制器。`schema` 可以是 JSON Schema、`FormField[]` 或简写字段表（见 [@agx-js/experience](./experience.md)），只在调用时读取一次。

- `state.value`：`fields`、`values`、`errors`（仅已 touch 或已提交的字段）、`touched`、`isValid`、`isDirty`、`submitted`；
- `form`：`setValue(name, v)`、`setValues(obj)`、`touch(name)`、`validate()`、`submit()`（返回 `{ ok: true, value }` 或 `{ ok: false, errors }`，`value` 已按字段类型转换）、`reset(values?)`。

```vue
<script setup lang="ts">
import { useForm } from '@agx-js/vue'

const { state, form } = useForm({
  type: 'object',
  properties: { email: { type: 'string', format: 'email', title: '邮箱' } },
  required: ['email'],
})

function onSubmit() {
  const r = form.submit()
  if (r.ok) console.log(r.value)
}
</script>

<template>
  <form @submit.prevent="onSubmit">
    <label v-for="f in state.fields" :key="f.name">
      {{ f.label }}
      <input
        :value="state.values[f.name] ?? ''"
        @input="form.setValue(f.name, ($event.target as HTMLInputElement).value)"
        @blur="form.touch(f.name)"
      />
      <small v-if="state.errors[f.name]">{{ state.errors[f.name] }}</small>
    </label>
    <button :disabled="state.submitted && !state.isValid">提交</button>
  </form>
</template>
```

### 注册 composables

#### `useAgentTool(tool)`

```ts
function useAgentTool<Args = any, Result = unknown>(tool: ClientTool<Args, Result>): void
```

在 `setup` 时调用 `agent.registerTool(tool)`，作用域销毁时注销（只有当注册表中仍是同一个对象时才删除，所以同名工具后注册者覆盖前者、互不误删）。`tool` 对象只读取一次；handler 中通过闭包访问组件的响应式状态即可。

`ClientTool` 主要字段：`name`、`description`、`parameters`（JSON Schema）、`handler(args, ctx)`、`requiresApproval`、`approvalMessage`、`render`（渲染生成式 UI，提交值即工具结果）、`followUp`（默认 `true`，结果出来后自动续跑）、`timeout`。详见 [@agx-js/core](./core.md) 与 [04 · Agent 运行时](../technical/04-agent-runtime.md)。示例见[场景示例 3](#_3-用-composable-封装前端工具)、[场景示例 2](#_2-自定义生成式-ui)。

#### `useAgentContext(description, value)`

```ts
function useAgentContext(description: string, value: MaybeRefOrGetter<unknown>): void
```

在组件存活期间向 Agent 添加一条上下文（`{ description, value }`，随每次运行发送）。

- `value` 为字符串时原样发送，否则 `JSON.stringify`；
- `value` 可以是 ref / getter，序列化结果变化时替换旧条目；
- `description` 只读取一次；作用域销毁时移除条目。

```ts
const route = useRoute()
useAgentContext('用户当前所在页面', () => route.fullPath)
```

### 组件

下表中"读取一次"表示该 prop 只在 `setup` 时读取，之后修改不生效（需要时用 `:key` 重建组件）。

#### `AgentChat`

完整聊天界面，无 props、无插槽。

```
div.agx-chat.agx-root
├── AgentMessageList
└── div.agx-chat__footer
    ├── AgentProgress
    ├── AgentErrors
    └── AgentComposer
```

需要调整其中任一部分（例如关闭内联中断、改占位符），直接用相同结构自行拼装，见[场景示例 7](#_7-在对话框中处理中断)。

#### `AgentMessageList`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `autoScroll` | `boolean` | `true` | 新内容到达时滚动到底部；用户向上滚动（离底部 ≥ 48px）后暂停，回到底部附近恢复 |
| `includeSystem` | `boolean` | `false` | 显示 system 消息（读取一次） |
| `empty` | `string` | 文案表 `emptyList` | 空列表提示 |
| `showInterrupts` | `boolean` | `true` | 在列表末尾渲染 `AgentInterrupts` |

渲染：`div.agx-message-list[role=log][aria-live=polite][aria-busy]`，内含：空状态 `div.agx-message-list__empty`（为空且不在输入中时）→ 每条可见消息一个 `AgentMessage` → 输入中占位 `div.agx-message[data-role=assistant] > span.agx-typing` → `AgentInterrupts`。

#### `AgentMessage`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `messageId` | `string` | 必填 | 消息 ID（响应式） |

若覆盖表中有 `components.Message`，渲染 `h(Message, { experience })`；否则渲染 `MessageView`。消息不存在时不渲染。

#### `MessageView`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `experience` | `MessageExperience` | 必填 | |

默认消息视图，自定义 `Message` 组件时可以复用它（例如外面再包一层头像）。渲染：

```
div.agx-message[data-role][data-status][data-message-id]
├── div.agx-message__body
│   ├── 每个 part：
│   │   text      → div.agx-message__text > (components.Text ?? Markdown)
│   │   reasoning → AgentReasoning
│   │   tool-call → AGXToolCall
│   │   ui        → AgentGenerativeUI
│   │   activity  → AgentActivity
│   │   image     → img.agx-message__image
│   │   file      → a.agx-message__file（新窗口 + download）
│   │   data      → 不渲染
│   └── span.agx-typing（isPendingContent 时）
└── div.agx-message__actions（仅 assistant，有 retry / stop 动作时）
```

#### `AgentComposer`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `placeholder` | `string` | 文案表默认值 | 读取一次 |
| `attachments` | `boolean` | `true` | 显示附件按钮 |
| `accept` | `string` | — | 文件选择的 `accept` |
| `autofocus` | `boolean` | `false` | textarea 的 `autofocus` 属性 |
| `allowSendWhileRunning` | `boolean` | `false` | 读取一次 |

渲染 `form.agx-composer[data-status]`：附件 chip 列表 `div.agx-composer__attachments > span.agx-chip`（带移除按钮）→ `textarea.agx-composer__input` → `div.agx-composer__footer`（隐藏的 `input[type=file][multiple]` + 📎 按钮、`span.agx-composer__spacer`、运行中显示 `agx-button--danger` 停止按钮，否则显示提交按钮，`canSubmit` 为假时禁用）。

行为：Enter 发送、Shift+Enter 换行、输入法组合中不发送；选择的文件经 `fileToAttachment` 转为附件。

#### `AGXToolCall` / `AgentToolCall`

两者是同一个组件。

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `toolCallId` | `string` | — | 从 store 读取（响应式） |
| `experience` | `ToolExperience` | — | 直接传入 Experience（优先于 `toolCallId`） |
| `defaultOpen` | `boolean` | `false` | 初始是否展开 |

若 `components.tools` 匹配到工具名，渲染 `h(Custom, { experience })`。否则渲染默认卡片：

```
div.agx-tool-call[data-status][data-tool]
├── div.agx-tool-call__header[role=button][aria-expanded]   ← 点击切换展开
│   ├── span.agx-tool-call__icon      pending/running 时为 span.agx-spinner，否则 ✓ ! – ?
│   ├── span.agx-tool-call__title     title + span.agx-tool-call__name
│   ├── span.agx-tool-call__duration  运行中每秒刷新；interrupted 时不显示
│   └── span.agx-badge[data-status]   statusLabel
├── div.agx-tool-call__body（展开时）
│   ├── Arguments：pre.agx-code.agx-tool-call__args（参数流式输入中显示原文，否则格式化 JSON）
│   ├── Result：pre.agx-code.agx-tool-call__result（hasResult 时）
│   ├── div.agx-tool-call__error（有错误时）
│   └── AgentGenerativeUI（绑定了生成式 UI 时）
├── div.agx-tool-call__body > div.agx-interrupt__message（有待处理审批且有消息时）
└── div.agx-tool-call__body > div.agx-tool-call__actions（approve / reject / cancel / retry 按钮）
```

可审批（`canApprove`）或绑定了生成式 UI 时强制展开。"Arguments" / "Result" 两个小标题目前是写死的英文。

#### `AgentInterrupt` / `AgentApproval`

两者是同一个组件。

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `interruptId` | `string` | — | 从 store 读取（响应式） |
| `experience` | `InterruptExperience` | — | 直接传入（优先） |

渲染 `div.agx-interrupt[data-type][data-status][role=dialog][aria-label=title]`：`div.agx-interrupt__title` → `div.agx-interrupt__message` → 绑定工具调用时 `pre.agx-code`（`name(args)`）→ 待处理且带 schema 时嵌入 `AgentForm`（提交即 `exp.submit(value)`）→ 待处理时 `div.agx-interrupt__actions`（每个动作一个 `ActionButton`），已处理时 `div.agx-interrupt__result`（`✓ 结果` 或状态名）。

#### `AgentInterrupts`

无 props。为每个**未绑定工具调用**的待处理中断渲染一个 `AgentInterrupt`（工具审批已经显示在工具卡片里）。不渲染包裹元素。

#### `AgentGenerativeUI`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `uiId` | `string` | — | 从 store 读取（响应式） |
| `experience` | `GenerativeUIExperience` | — | 直接传入（优先） |

若 `components.ui` 匹配到 `experience.type`，渲染 `h(Custom, { experience })`。否则渲染 `div.agx-ui[data-type][data-status]`：`div.agx-ui__title`、`div.agx-ui__description`，有表单字段时渲染 `AgentForm`（`cancellable`，非 `active` 状态时只读，提交 / 取消分别调用 `exp.submit` / `exp.cancel`），否则把 `props` 以 JSON 显示在 `pre.agx-code.agx-ui__unknown` 中。

#### `AgentForm`

由 schema 生成的表单。

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `schema` | `unknown` | 必填 | JSON Schema / `FormField[]` / 简写字段表（读取一次） |
| `initialValues` | `unknown` | — | 初始值（读取一次） |
| `submitLabel` | `string` | `'Submit'` | |
| `cancelLabel` | `string` | `'Cancel'` | |
| `disabled` | `boolean` | `false` | 禁用所有输入并隐藏操作按钮 |
| `cancellable` | `boolean` | `false` | 显示取消按钮 |

| 事件 | 参数 | 触发时机 |
| --- | --- | --- |
| `submit` | `values: Record<string, unknown>` | 提交且校验通过；值已按字段类型转换（数字、布尔、JSON 等） |
| `cancel` | — | 点击取消按钮 |
| `change` | `values: Record<string, unknown>` | 任一字段值变化（未转换的原始输入值） |

渲染 `form.agx-form[novalidate]`，每个字段一个 `div.agx-field[data-type]`：`label.agx-field__label`（必填项带 `span.agx-field__required`）、输入控件 `.agx-input#agx-field-{name}[aria-invalid]`、`span.agx-field__description`、`span.agx-field__error`；末尾 `div.agx-form__actions`。

字段类型到控件：`boolean` → checkbox；`text` / `json` → textarea；`select` / `multiselect` → select；`integer` / `number` → `input[type=number]`；`datetime` → `datetime-local`；`string` → `text`；其余（`date`、`email`、`url`、`password`）同名 `input` 类型。校验错误在字段 blur 或提交后显示。

::: tip
`submit` 事件同步触发，组件不会等待你的异步处理函数。提交期间需要禁用表单时，自己维护状态并绑定 `:disabled`（见[场景示例 4](#_4-agentform-收集结构化输入)）。
:::

#### `AgentActivity`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `activityId` | `string` | — | 从 store 读取（响应式） |
| `experience` | `ActivityExperience` | — | 直接传入（优先） |

渲染 `div.agx-activity[data-type][data-status]`：`div.agx-activity__header`（活动中 `span.agx-spinner`、`span.agx-activity__title`、有进度时 `span.agx-badge` 百分比）→ 活动中 `div.agx-progress[data-indeterminate] > div.agx-progress__bar` → `div.agx-activity__message` → `ul.agx-activity__items > li[data-status]`（含 `span.agx-activity__item-detail`）。

#### `AgentTask`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `runId` | `string` | 当前 / 最近一次运行 | 响应式 |

没有任务时不渲染。否则 `div.agx-task`：`div.agx-task__header`（当前任务标题、`完成数/总数`）→ `ul.agx-task__list > li.agx-task__item[data-status]`（`span.agx-task__check`：completed 为 ✓、error 为 !、`span.agx-task__title`）。任务来源于运行步骤与 plan 类活动，见 [07 · Experience 层](../technical/07-experience-layer.md)。

#### `AgentReasoning`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `part` | 消息的 `reasoning` part | 必填 | `{ text, title?, label, isStreaming, … }` |

渲染 `details.agx-reasoning[data-streaming]`：流式输出时自动展开，结束时自动折叠；`summary` 显示 `label`（如"思考中…"/"已思考 3 秒"）与可选 `title`，正文在 `div.agx-reasoning__text`。

#### `AgentStatus`

无 props。渲染 `span.agx-status[data-status][role=status][aria-live=polite]`，内含 `span.agx-status__dot` 与 `statusLabel`。

#### `AgentProgress`

无 props。运行中才渲染 `div.agx-progress[role=progressbar][data-indeterminate][aria-label]`，`div.agx-progress__bar` 宽度为进度百分比。

#### `AgentErrors` / `AgentError`

两者是同一个组件，无 props。有错误时渲染**最近 3 条**：`div.agx-error[role=alert][data-source]`，包含 `span.agx-error__message`（`span.agx-error__code` + 消息）和 `div.agx-error__actions`（可重试时 ↻ 按钮；✕ 关闭按钮）。不渲染包裹元素。

#### `ActionButton`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `action` | `ExperienceAction` | 必填 | Experience 上 `actions` 数组的元素 |
| `size` | `string` | — | 仅识别 `'sm'` |

渲染 `button.agx-button[data-action=type]`，`intent` 为 `primary` / `danger` 时加 `agx-button--{intent}`，`size="sm"` 时加 `agx-button--sm`。点击执行 `action.run()`，执行期间禁用；`action.disabled` 为真时也禁用。自定义卡片中渲染 Experience 动作的最简单方式：

```vue
<ActionButton v-for="a in experience.actions" :key="a.type" :action="a" size="sm" />
```

#### `Markdown`

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `text` | `string` | 必填 | Markdown 源文本 |

用 `@agx-js/experience` 的安全解析器（不使用 `innerHTML`，可安全渲染流式、未闭合的内容）渲染为 VNode 片段：段落、标题、代码块（`pre[data-lang][data-open]`，未闭合时带 `data-open`）、有序 / 无序列表、引用、分隔线；行内支持代码、粗体、斜体、删除线、链接（新窗口、`rel="noopener noreferrer"`）、换行。不渲染包裹元素。算法见 [10 · 基础算法](../technical/10-algorithms.md)。

## 场景示例

以下示例的 `<script setup>` 部分均对照源码做过类型检查，并在 jsdom 中挂载运行过。

### 1. 自定义工具卡片

为 `get_weather` 写一张专用卡片，同时为 `db.*` 写一张带审批的危险操作卡片，其余工具用 `h()` 写的紧凑卡片兜底。

```vue
<!-- WeatherCard.vue -->
<script setup lang="ts">
import { computed } from 'vue'
import type { ToolExperience } from '@agx-js/experience'
import { ActionButton } from '@agx-js/vue'

const props = defineProps<{ experience: ToolExperience }>()

const args = computed(() => (props.experience.arguments ?? {}) as { city?: string })
const result = computed(() => props.experience.result as { tempC: number; summary: string } | undefined)
</script>

<template>
  <div class="agx-tool-call weather-card" :data-status="experience.status" :data-tool="experience.name">
    <div class="agx-tool-call__header">
      <span class="agx-tool-call__title">{{ args.city ?? '…' }} 天气</span>
      <span class="agx-badge" :data-status="experience.status">{{ experience.statusLabel }}</span>
    </div>
    <div class="agx-tool-call__body">
      <p v-if="experience.isStreamingArgs">正在解析参数…</p>
      <p v-else-if="experience.isRunning">查询中…</p>
      <p v-else-if="experience.hasResult && result" class="weather-result">{{ result.tempC }}°C · {{ result.summary }}</p>
      <p v-if="experience.error" class="agx-tool-call__error">{{ experience.error.message }}</p>
      <p v-if="experience.interrupt?.status === 'pending'">{{ experience.interrupt.message }}</p>
      <div v-if="experience.actions.length" class="agx-tool-call__actions">
        <ActionButton v-for="a in experience.actions" :key="a.type" :action="a" size="sm" />
      </div>
    </div>
  </div>
</template>
```

需要自定义按钮时，直接使用 `canApprove` / `approve()` / `reject(reason)` 等能力与方法：

```vue
<!-- DangerousToolCard.vue -->
<script setup lang="ts">
import { ref } from 'vue'
import type { ToolExperience } from '@agx-js/experience'

defineProps<{ experience: ToolExperience }>()
const reason = ref('')
</script>

<template>
  <div class="agx-tool-call" :data-status="experience.status">
    <div class="agx-tool-call__header">
      <span class="agx-tool-call__title">⚠️ {{ experience.title }}</span>
      <span class="agx-badge" :data-status="experience.status">{{ experience.statusLabel }}</span>
    </div>
    <pre class="agx-code">{{ experience.argumentsText }}</pre>
    <div v-if="experience.canApprove || experience.canReject" class="agx-tool-call__actions">
      <input v-model="reason" class="agx-input" placeholder="拒绝理由（可选）" />
      <button type="button" class="agx-button agx-button--danger" :disabled="!experience.canApprove" @click="experience.approve()">
        确认执行
      </button>
      <button type="button" class="agx-button" :disabled="!experience.canReject" @click="experience.reject(reason || undefined)">
        拒绝
      </button>
    </div>
    <button v-if="experience.canRetry" type="button" class="agx-button agx-button--sm" @click="experience.retry()">重试</button>
  </div>
</template>
```

注册：

```ts
import { createApp, defineComponent, h, type PropType } from 'vue'
import type { ToolExperience } from '@agx-js/experience'
import { AGXPlugin } from '@agx-js/vue'
import WeatherCard from './WeatherCard.vue'
import DangerousToolCard from './DangerousToolCard.vue'

// 用 h() 写一个兜底卡片：只显示标题和状态
const CompactTool = defineComponent({
  props: { experience: { type: Object as PropType<ToolExperience>, required: true } },
  setup: (props) => () =>
    h('div', { class: 'agx-tool-call', 'data-status': props.experience.status }, [
      h('span', { class: 'agx-tool-call__title' }, props.experience.title),
      h('span', { class: 'agx-badge', 'data-status': props.experience.status }, props.experience.statusLabel),
    ]),
})

createApp(App)
  .use(AGXPlugin, {
    agent,
    components: {
      tools: {
        get_weather: WeatherCard, // 精确匹配
        'db.*': DangerousToolCard, // 前缀匹配：db.delete、db.drop_table …
        '*': CompactTool, // 兜底：其余所有工具
      },
    },
  })
  .mount('#app')
```

`ToolExperience` 常用字段：`name`、`title`（人类可读名）、`status` / `statusLabel`、`arguments` / `argumentsText` / `isStreamingArgs`、`result` / `resultText` / `hasResult`、`error`、`duration`、`interrupt`、`ui`、`canApprove` / `canReject` / `canCancel` / `canRetry`、`actions`，以及 `approve()`、`reject(reason?)`、`cancel()`、`retry()`。完整定义见 [@agx-js/experience](./experience.md)。

### 2. 自定义生成式 UI

前端工具声明 `render` 后，Agent 调用它时不会执行 handler，而是渲染一个生成式 UI；用户提交的值成为工具结果。`render.type` 与 `components.ui` 的键对应：

```ts
// useFeedbackTool.ts
import { useAgentTool } from '@agx-js/vue'

/** 注册一个"渲染型"前端工具：智能体调用 ask_rating 时，在对话中渲染 RatingPicker。 */
export function useFeedbackTool() {
  useAgentTool<{ question?: string }>({
    name: 'ask_rating',
    description: '请用户为某个问题打 1-5 分',
    parameters: { type: 'object', properties: { question: { type: 'string' } } },
    // type 与 components.ui 中的 key 对应；props 会与工具参数合并后传给 experience.props
    render: (args) => ({ type: 'rating', props: { title: args.question, max: 5 } }),
  })
}
```

```vue
<!-- RatingPicker.vue -->
<script setup lang="ts">
import { computed, ref } from 'vue'
import type { GenerativeUIExperience } from '@agx-js/experience'

const props = defineProps<{ experience: GenerativeUIExperience }>()

const max = computed(() => Number(props.experience.props.max ?? 5))
const score = ref(0)
</script>

<template>
  <div class="agx-ui rating" :data-type="experience.type" :data-status="experience.status">
    <div class="agx-ui__title">{{ experience.title ?? '请为本次回答打分' }}</div>
    <div v-if="experience.description" class="agx-ui__description">{{ experience.description }}</div>

    <template v-if="experience.isActive">
      <div class="rating__stars">
        <button
          v-for="n in max"
          :key="n"
          type="button"
          class="agx-button agx-button--sm"
          :class="{ 'agx-button--primary': n <= score }"
          @click="score = n"
        >
          ★
        </button>
      </div>
      <div class="agx-form__actions">
        <button type="button" class="agx-button" @click="experience.cancel()">跳过</button>
        <button type="button" class="agx-button agx-button--primary" :disabled="!score" @click="experience.submit({ score })">
          提交
        </button>
      </div>
    </template>
    <p v-else class="rating__done">状态：{{ experience.status }}，结果：{{ JSON.stringify(experience.value) }}</p>
  </div>
</template>
```

```vue
<!-- FeedbackHost.vue -->
<script setup lang="ts">
import { AgentChat } from '@agx-js/vue'
import { useFeedbackTool } from './useFeedbackTool'

useFeedbackTool() // 组件挂载期间工具可用，卸载时自动注销
</script>

<template>
  <AgentChat />
</template>
```

```ts
app.use(AGXPlugin, { agent, components: { ui: { rating: RatingPicker } } })
```

- 生成式 UI 显示在对应工具卡片内（默认 `AGXToolCall` 在有 `ui` 时自动展开并渲染 `AgentGenerativeUI`）；如果你同时覆盖了该工具的卡片，需要在自定义卡片中自己渲染 `AgentGenerativeUI :ui-id="experience.ui.id"`；
- `experience.submit(v)` 把 `v` 作为工具结果，`experience.cancel()` 的工具结果为 `{ cancelled: true }`；
- `GenerativeUIExperience` 字段：`id`、`type`、`status`、`isActive`、`props`、`schema`、`fields`、`value`、`title`、`description`、`submitLabel`、`toolCallId`、`interruptId`，方法 `submit(v)`、`update(v)`、`cancel()`。

不注册自定义组件时，带 `schema` 的 UI（如 `render: { type: 'form', schema }`）会由默认 `AgentGenerativeUI` 渲染为 `AgentForm`。

### 3. 用 composable 封装前端工具

把页面能力封装成 composable：工具和上下文随组件挂载 / 卸载自动注册 / 注销。

```ts
// useTodoTools.ts
import type { Ref } from 'vue'
import { useAgentContext, useAgentTool } from '@agx-js/vue'

export interface Todo {
  id: string
  title: string
  done: boolean
}

/**
 * 把一个页面的能力暴露给智能体：
 * - add_todo：直接执行
 * - delete_todo：执行前需要用户审批
 * - 当前待办列表作为上下文随每次运行发送
 */
export function useTodoTools(todos: Ref<Todo[]>) {
  useAgentTool<{ title: string }, Todo>({
    name: 'add_todo',
    description: '新增一条待办',
    parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    handler: ({ title }) => {
      const todo = { id: crypto.randomUUID(), title, done: false }
      todos.value = [...todos.value, todo]
      return todo
    },
  })

  useAgentTool<{ id: string }, { deleted: boolean }>({
    name: 'delete_todo',
    description: '删除一条待办',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    requiresApproval: true,
    approvalMessage: ({ id }) => `确定删除「${todos.value.find((t) => t.id === id)?.title ?? id}」吗？`,
    handler: async ({ id }, ctx) => {
      ctx.reportProgress(0.5, '删除中…')
      todos.value = todos.value.filter((t) => t.id !== id)
      return { deleted: true }
    },
    timeout: 10_000,
  })

  // value 可以是 ref / getter；变化时自动替换上下文条目
  useAgentContext('用户当前的待办列表', () => todos.value)
}
```

```vue
<!-- TodoPage.vue -->
<script setup lang="ts">
import { ref } from 'vue'
import { AgentChat } from '@agx-js/vue'
import { useTodoTools, type Todo } from './useTodoTools'

const todos = ref<Todo[]>([{ id: '1', title: '写周报', done: false }])
useTodoTools(todos)
</script>

<template>
  <ul>
    <li v-for="t in todos" :key="t.id">
      <label><input v-model="t.done" type="checkbox" /> {{ t.title }}</label>
    </li>
  </ul>
  <AgentChat />
</template>
```

`requiresApproval` 的工具被调用时，Agent 会创建一个绑定到该工具调用的审批中断，默认工具卡片显示 `approvalMessage` 和"批准 / 拒绝"按钮；拒绝后工具结果为 `{ rejected: true, … }`。执行流程见 [04 · Agent 运行时](../technical/04-agent-runtime.md)。

### 4. `AgentForm` 收集结构化输入

```vue
<!-- TicketForm.vue -->
<script setup lang="ts">
import { ref } from 'vue'
import { AgentForm, useAgent } from '@agx-js/vue'

const agent = useAgent()

const schema = {
  type: 'object',
  properties: {
    title: { type: 'string', title: '标题', minLength: 4 },
    priority: { type: 'string', title: '优先级', enum: ['low', 'high'], 'x-enumNames': ['低', '高'] },
    due: { type: 'string', format: 'date', title: '截止日期' },
    notify: { type: 'boolean', title: '完成后通知我' },
  },
  required: ['title', 'priority'],
}

const preview = ref<Record<string, unknown>>({})
const sent = ref(false)

async function onSubmit(values: Record<string, unknown>) {
  sent.value = true
  await agent.sendMessage(`请帮我创建工单：${JSON.stringify(values)}`)
}
</script>

<template>
  <AgentForm
    :schema="schema"
    :initial-values="{ priority: 'low' }"
    submit-label="创建工单"
    cancel-label="取消"
    cancellable
    :disabled="sent"
    @submit="onSubmit"
    @cancel="sent = false"
    @change="preview = $event"
  />
  <pre class="agx-code">{{ preview }}</pre>
</template>
```

用 `h()` 时事件写成 `on*` props：

```ts
h(AgentForm, {
  schema,
  submitLabel: '创建工单',
  onSubmit: (values: Record<string, unknown>) => agent.sendMessage(JSON.stringify(values)),
})
```

`schema` 与 `initialValues` 只在挂载时读取；要切换表单，给组件加 `:key`。

### 5. 共享状态与 `v-model`

`useSharedState` 的写入是整体替换，所以给对象状态的每个字段包一个可写 `computed`：

```vue
<!-- SharedFilters.vue -->
<script setup lang="ts">
import { computed } from 'vue'
import { useSharedState } from '@agx-js/vue'

interface Filters {
  city: string
  unit: 'c' | 'f'
}

const shared = useSharedState<Filters | undefined>()

/** 为共享状态的某个字段生成一个可 v-model 的 computed：赋值时整体替换共享状态。 */
function field<K extends keyof Filters>(key: K, fallback: Filters[K]) {
  return computed<Filters[K]>({
    get: () => shared.value?.[key] ?? fallback,
    set: (v) => {
      shared.value = { city: '', unit: 'c', ...shared.value, [key]: v }
    },
  })
}

const city = field('city', '')
const unit = field('unit', 'c')
</script>

<template>
  <form class="filters" @submit.prevent>
    <input v-model="city" class="agx-input" placeholder="城市" />
    <select v-model="unit" class="agx-input">
      <option value="c">摄氏度</option>
      <option value="f">华氏度</option>
    </select>
    <pre class="agx-code">{{ JSON.stringify(shared, null, 2) }}</pre>
  </form>
</template>
```

共享状态是原始值时可以直接绑定：

```vue
<script setup lang="ts">
import { useSharedState } from '@agx-js/vue'

const note = useSharedState<string>()
</script>

<template>
  <textarea v-model="note" class="agx-input" />
</template>
```

Agent 端通过 `STATE_SNAPSHOT` / `STATE_DELTA` 更新状态时，上面的输入框会自动同步。只想改一小部分时，也可以发 JSON Patch：`dispatch(commands.patchState([{ op: 'replace', path: '/city', value: '上海' }]))`。

### 6. 完全自定义的聊天界面

只用 composables，不使用任何默认布局组件：

```vue
<!-- ChatMessage.vue -->
<script setup lang="ts">
import { ActionButton, AgentGenerativeUI, AgentReasoning, AGXToolCall, Markdown, useMessageExperience } from '@agx-js/vue'

const props = defineProps<{ messageId: string }>()
const message = useMessageExperience(() => props.messageId)
</script>

<template>
  <article v-if="message" class="bubble" :class="`bubble--${message.role}`" :data-status="message.status">
    <template v-for="part in message.parts" :key="part.key">
      <Markdown v-if="part.type === 'text'" :text="part.text" />
      <AgentReasoning v-else-if="part.type === 'reasoning'" :part="part" />
      <AGXToolCall v-else-if="part.type === 'tool-call'" :tool-call-id="part.toolCallId" />
      <AgentGenerativeUI v-else-if="part.type === 'ui'" :ui-id="part.uiId" />
      <img v-else-if="part.type === 'image'" :src="part.url" :alt="part.alt ?? ''" />
    </template>
    <span v-if="message.isPendingContent" class="bubble__typing">…</span>
    <footer v-if="message.isAssistant && message.actions.length">
      <ActionButton v-for="a in message.actions" :key="a.type" :action="a" size="sm" />
    </footer>
  </article>
</template>
```

```vue
<!-- CustomChat.vue -->
<script setup lang="ts">
import { useAgentExperience, useComposer, useMessageList } from '@agx-js/vue'
import ChatMessage from './ChatMessage.vue'

const list = useMessageList()
const agentExp = useAgentExperience()
const { state: composer, controller } = useComposer({ placeholder: '问点什么…', maxLength: 2000 })

function onKeydown(e: KeyboardEvent) {
  // Enter 发送、Shift+Enter 换行、输入法组合中不发送
  if (controller.handleKeyDown(e)) e.preventDefault()
}
</script>

<template>
  <section class="my-chat">
    <header>
      {{ agentExp.statusLabel }}
      <button v-if="agentExp.canCancel" type="button" @click="agentExp.cancel()">停止</button>
    </header>

    <div class="my-chat__list">
      <p v-if="list.isEmpty">{{ list.emptyLabel }}</p>
      <ChatMessage v-for="id in list.messageIds" :key="id" :message-id="id" />
      <p v-if="list.showTypingIndicator">对方正在输入…</p>
    </div>

    <form class="my-chat__composer" @submit.prevent="controller.submit()">
      <textarea
        :value="composer.value"
        :placeholder="composer.placeholder"
        @input="controller.setValue(($event.target as HTMLTextAreaElement).value)"
        @keydown="onKeydown"
      />
      <button v-if="composer.canStop" type="button" @click="controller.stop()">{{ composer.stopLabel }}</button>
      <button v-else type="submit" :disabled="!composer.canSubmit">{{ composer.submitLabel }}</button>
    </form>
  </section>
</template>
```

要点：

- 列表只拿 `messageIds`，每条消息由子组件单独订阅：流式输出时只有正在变化的那条消息重新渲染；
- `textarea` 用 `:value` + `@input` 单向绑定到控制器，不要用 `v-model` 绑定 `composer.value`（它是只读快照）；
- 模板中 `AGXToolCall` 必须用 PascalCase 原名（或使用别名 `<agent-tool-call>`），见 [FAQ](#注意事项-faq)。

### 7. 在对话框中处理中断

用原生 `<dialog>` 弹出待处理的中断：

```vue
<!-- InterruptDialog.vue -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { AgentInterrupt, usePendingInterrupts } from '@agx-js/vue'

const pending = usePendingInterrupts()
// 与工具调用绑定的审批已显示在工具卡片里，这里只弹出独立的中断（与 AgentInterrupts 的过滤规则一致）
const current = computed(() => pending.value.find((i) => !i.toolCall))

const dialog = ref<HTMLDialogElement>()
watch(
  () => current.value?.id,
  (id) => {
    const el = dialog.value
    if (!el) return
    if (id && !el.open) el.showModal()
    else if (!id && el.open) el.close()
  },
  { flush: 'post' },
)
</script>

<template>
  <dialog ref="dialog" class="agx-root interrupt-dialog" @cancel.prevent>
    <AgentInterrupt v-if="current" :key="current.id" :experience="current" />
  </dialog>
</template>
```

`AgentChat` 内部的消息列表总会内联渲染中断，所以这里用相同的结构自己拼装，并关闭 `show-interrupts`：

```vue
<!-- ChatWithDialog.vue -->
<script setup lang="ts">
import { AgentComposer, AgentErrors, AgentMessageList, AgentProgress } from '@agx-js/vue'
import InterruptDialog from './InterruptDialog.vue'
</script>

<template>
  <div class="agx-chat agx-root">
    <AgentMessageList :show-interrupts="false" empty="开始对话吧" />
    <div class="agx-chat__footer">
      <AgentProgress />
      <AgentErrors />
      <AgentComposer placeholder="输入消息，Enter 发送" />
    </div>
  </div>
  <InterruptDialog />
</template>
```

`AgentInterrupt` 会根据中断类型渲染动作按钮或表单；需要完全自定义时，改用 `current.actions`、`current.fields`、`current.approve()` / `reject()` / `submit(v)` / `resolve(v)` / `cancel()` 自己渲染。`@cancel.prevent` 阻止 Esc 关闭对话框，确保用户必须做出选择。

### 8. 集成 DevTools

`@agx-js/devtools` 的面板是框架无关的（挂在 `document.body` 下的 Shadow DOM），在 Vue 里用一个包装组件管理它的生命周期：

```vue
<!-- AgxDevtools.vue -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { mountDevtoolsPanel, type DevtoolsPanel } from '@agx-js/devtools'
import { useAgent } from '@agx-js/vue'

const props = withDefaults(defineProps<{ open?: boolean }>(), { open: false })

const agent = useAgent() // 必须在 setup 中同步调用
let panel: DevtoolsPanel | undefined

onMounted(() => {
  // 面板操作 DOM，所以放在 onMounted 中，SSR 时不会执行
  panel = mountDevtoolsPanel(agent, { open: props.open })
})
onBeforeUnmount(() => panel?.destroy())
</script>

<template>
  <slot />
</template>
```

```vue
<!-- App.vue 中只在开发环境启用 -->
<AgxDevtools v-if="isDev"><AgentChat /></AgxDevtools>
<AgentChat v-else />
```

也可以用 `createDevtools` 自己构建调试 UI，把它的订阅桥接成 `shallowRef`：

```vue
<!-- EventCounter.vue -->
<script setup lang="ts">
import { onScopeDispose, shallowRef } from 'vue'
import { createDevtools, formatTimeline } from '@agx-js/devtools'
import { useAgent } from '@agx-js/vue'

const devtools = createDevtools(useAgent(), { reduxDevtools: true, limit: 2000 })
const count = shallowRef(devtools.events.length)
const off = devtools.subscribe(() => (count.value = devtools.events.length))
onScopeDispose(() => {
  off()
  devtools.destroy()
})

function dump() {
  console.log(formatTimeline(devtools.events.map((r) => r.event), { collapseDeltas: true }))
}
function download() {
  const blob = new Blob([devtools.exportSession()], { type: 'application/json' })
  window.open(URL.createObjectURL(blob))
}
</script>

<template>
  <div class="agx-root">
    已记录 {{ count }} 个事件
    <button type="button" class="agx-button agx-button--sm" @click="dump">打印时间线</button>
    <button type="button" class="agx-button agx-button--sm" @click="download">导出会话</button>
  </div>
</template>
```

`createDevtools` 默认会连接浏览器中的 Redux DevTools 扩展。完整 API（时间回溯 `jumpTo`、`replayer()`、`importSession`）见 [@agx-js/devtools](./devtools.md)。

## 注意事项 / FAQ

**在 `setup` 之外使用 composable？**
所有 composable 都依赖 `inject`（需要组件上下文）和 `onScopeDispose`（需要活跃的 effect scope）。在组件外（路由守卫、Pinia store、普通模块）有两种做法：

- 直接使用 `Agent` 实例的 API：`agent.getState()`、`agent.subscribe()`、`agent.dispatch()`，或 `createExperience(agent, def, params)`（见 [@agx-js/experience](./experience.md)）；
- 借用应用上下文并自己管理作用域（Vue ≥ 3.3）：

```ts
import { effectScope } from 'vue'
import { useAgentStatus } from '@agx-js/vue'

const scope = effectScope()
const status = app.runWithContext(() => scope.run(() => useAgentStatus()))!
// …不再需要时
scope.stop() // 取消订阅
```

另外，composable 必须在 `setup` 中**同步**调用，不要放在 `await` 之后或事件回调里。

**为什么返回值是只读的、深层修改无效？**
值是不可变状态的 `shallowRef` 快照（见[响应式桥接](#响应式桥接)）。不要把它们传给 `reactive()` / `ref()` 或在模板中 `v-model` 其内部字段。需要可编辑副本时先拷贝：`const draft = ref(structuredClone(toRaw(tool.value?.arguments)))`。

**为什么 prop 改了组件没变化？**
`AgentProvider` 的 `agent` / `components`、`AgentForm` 的 `schema` / `initialValues`、`AgentComposer` 的 `placeholder` / `allowSendWhileRunning`、`AgentMessageList` 的 `includeSystem` 都只在创建时读取，修改后用 `:key` 重建组件。按 ID 查找的 prop（`toolCallId`、`messageId`、`interruptId`、`activityId`、`uiId`、`runId`）是响应式的。

**模板里 `<agx-tool-call>` 不生效？**
`AGXToolCall` 的 kebab-case 形式会被解析为 `AgxToolCall`，与导出名不匹配。模板中请写 `<AGXToolCall>`，或使用别名 `AgentToolCall`（`<AgentToolCall>` / `<agent-tool-call>` 都可以）。其余组件名没有这个问题。

**自定义组件里的 `experience` 是 `undefined`？**
覆盖组件通过 prop `experience` 接收数据，必须用 `defineProps` 声明；`components.Text` 收到的是 `text` 和 `streaming` 两个 prop。

**SSR / Nuxt**
- 组件可以在服务端渲染（计时器、滚动等 DOM 操作都在 `onMounted` / 事件中执行），但 composable 在 `setup` 中就会订阅 Agent，而服务端不会卸载组件，订阅不会被自动清理。每个请求应创建**独立的** Agent，渲染完成后调用 `agent.destroy()`；绝不要在服务端模块作用域共享同一个 Agent（会跨请求泄露会话）。
- 更简单的做法是只在客户端运行 AGX：Nuxt 中在 `plugins/agx.client.ts` 里 `nuxtApp.vueApp.use(AGXPlugin, { agent })`，并把聊天组件包在 `<ClientOnly>` 中。
- 用 `createAgent({ initialState })` 可以把服务端拿到的会话状态注入客户端；持久化见 [@agx-js/core](./core.md) 的 `persistenceMiddleware`。

**流式输出时更新太频繁？**
创建 Agent 时传 `notify: (flush) => requestAnimationFrame(flush)`，把一帧内的多次状态变化合并为一次通知（playground 就是这样做的）。自定义 `useAgentState` 的 selector 如果每次返回新对象，记得传 `shallowEqual` 等比较函数。

**界面文案是英文？**
调用 `setExperienceLabels(zhCN)`（或传入部分覆盖）。注意 `AgentForm` 的默认按钮（`Submit` / `Cancel`）与工具卡片中的 `Arguments` / `Result` 小标题目前不走文案表：前者可用 `submit-label` / `cancel-label` 覆盖，后者需要自定义工具卡片。

**多个 Agent 共存？**
每个 `AgentProvider` 一个 Agent；它们的组件覆盖表互相独立。`useAgentTool` / `useAgentContext` 注册到最近的 Provider 对应的 Agent。

**如何测试？**
用 `@vue/test-utils` + jsdom，把被测组件包在 `AgentProvider` 中，用 `createTestAgent()` 与 `fixtures` 驱动状态：

```ts
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createTestAgent, fixtures } from '@agx-js/core'
import { AgentProvider, AGXToolCall } from '@agx-js/vue'

const agent = createTestAgent()
agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'search_web', { q: 'agx' }, { result: 'ok' })])
const w = mount(defineComponent({ setup: () => () => h(AgentProvider, { agent }, { default: () => h(AGXToolCall, { toolCallId: 't1' }) }) }))
await nextTick()
expect(w.find('.agx-tool-call').attributes('data-status')).toBe('completed')
```

更多测试工具见 [09 · DevTools、Replay 与测试](../technical/09-devtools-replay-testing.md)。

## 相关文档

- 技术文档：[01 · 架构总览](../technical/01-architecture.md)、[02 · 状态模型](../technical/02-state-model.md)、[04 · Agent 运行时](../technical/04-agent-runtime.md)、[05 · Store、Selector 与 Middleware](../technical/05-store-selectors-middleware.md)、[07 · Experience 层](../technical/07-experience-layer.md)、[08 · 渲染器](../technical/08-renderers.md)、[09 · DevTools、Replay 与测试](../technical/09-devtools-replay-testing.md)、[11 · 扩展指南](../technical/11-extending.md)、[12 · 设计取舍与已知限制](../technical/12-design-decisions.md)
- 包文档：[@agx-js/core](./core.md)、[@agx-js/protocol-agui](./protocol-agui.md)、[@agx-js/experience](./experience.md)、[@agx-js/react](./react.md)、[@agx-js/web-components](./web-components.md)、[@agx-js/devtools](./devtools.md)、[@agx-js/theme](./theme.md)
- 设计规范：[spec.md](../spec.md)
