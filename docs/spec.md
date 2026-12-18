# AGX — Agent Experience Layer

> **AGX 是一个基于 AG-UI 协议的 Agent 前端体验层。**
>
> 核心目标：**解耦 Agent 协议与 UI 实现，让同一套 Agent 状态、事件和交互能力可以被 React、Vue、Web Components 等不同 UI 技术栈复用。**

---

## 1. 背景

随着 Agent 应用逐渐从简单的 Chat UI 演变为复杂的 Agent Interface，前端需要处理越来越多的 Agent 状态和交互：

- Agent 消息流
- Tool Call / Tool Result
- Agent 状态
- Thinking / Reasoning
- Human-in-the-loop
- Interrupt
- Task / Workflow
- Generative UI
- 文件上传
- 表单交互
- Tool 执行进度
- Agent 状态恢复
- 多 Agent 协作
- Session / Thread

传统实现通常直接将这些逻辑写在 React / Vue 组件内部：

```text
Agent
  ↓
AG-UI
  ↓
React Component
  ↓
DOM
```

导致协议层、状态管理、业务逻辑和 UI 强耦合。

例如：

```ts
function Chat() {
  const [messages, setMessages] = useState([])
  const [toolCalls, setToolCalls] = useState([])
  const [running, setRunning] = useState(false)

  // AG-UI event handling
  // state management
  // rendering
  // interaction
}
```

最终导致：

- React 与 Agent Runtime 强耦合
- Vue 无法复用
- Web Components 无法复用
- UI 状态难以测试
- Agent 协议升级影响大量 UI 代码
- 相同 Agent 能力需要重复实现多个组件

因此需要一个独立的 **Agent Experience Layer**。

---

# 2. 设计目标

AGX 的核心目标：

> **Protocol → State → Experience → Renderer**

而不是：

> **Protocol → React Component**

整体架构：

```text
                 Agent Runtime
                      │
                      │
                  AG-UI Events
                      │
                      ▼
              ┌─────────────────┐
              │    AGX Core      │
              │                 │
              │ Event Processing│
              │ State Management│
              │ Agent Runtime   │
              │ Interaction     │
              └────────┬────────┘
                       │
                  Framework
                  Independent
                       │
          ┌────────────┼────────────┐
          ▼            ▼            ▼
       React         Vue       Web Components
          │            │            │
          ▼            ▼            ▼
       Renderer      Renderer     Renderer
          │            │            │
          ▼            ▼            ▼
          UI           UI           UI
```

---

# 3. 非目标

AGX 不负责：

1. Agent 本身的推理
2. LLM 调用
3. Tool Runtime
4. Vector Database
5. RAG
6. Prompt Engineering
7. Agent Workflow Engine

这些属于 Agent Runtime。

AGX 只负责：

> **如何将 Agent Runtime 暴露出来的状态和事件转化为前端可交互的 Agent Experience。**

---

# 4. 核心设计原则

## 4.1 Protocol 与 UI 解耦

AGX Core 不允许依赖：

```text
React
Vue
DOM
Browser
CSS
```

核心包应该可以在：

```text
Browser
Node.js
React Native
Electron
SSR
```

等环境运行。

---

## 4.2 State 与 Renderer 解耦

AGX Core 维护：

```text
Agent State
```

UI 层只负责：

```text
Render State
```

例如：

```ts
const state = agentStore.getState()

{
  messages: [],
  runs: [],
  toolCalls: [],
  activities: [],
  interrupts: [],
  status: "running"
}
```

React：

```tsx
<AgentMessageList />
```

Vue：

```vue
<AgentMessageList />
```

两者读取的是同一个 AGX State。

---

## 4.3 Event-driven

AGX 的核心采用事件驱动模型。

```text
AG-UI Event
      ↓
Event Processor
      ↓
State Mutation
      ↓
State Change
      ↓
Renderer
```

例如：

```text
RUN_STARTED
    ↓
MESSAGE_STARTED
    ↓
MESSAGE_CONTENT
    ↓
TOOL_CALL_STARTED
    ↓
TOOL_CALL_ARGS
    ↓
TOOL_CALL_END
    ↓
MESSAGE_END
    ↓
RUN_FINISHED
```

AGX 不应该让 UI 直接解析原始协议事件。

---

# 5. 分层架构

AGX 分为五层。

```text
┌──────────────────────────────────────┐
│              UI Layer                │
│ React / Vue / Web Components         │
├──────────────────────────────────────┤
│           Experience Layer           │
│ Chat / Tool / Task / HITL / Form     │
├──────────────────────────────────────┤
│              State Layer             │
│ Agent State / Session / Activity     │
├──────────────────────────────────────┤
│             Protocol Layer           │
│ AG-UI Event Adapter                  │
├──────────────────────────────────────┤
│              Runtime                 │
│ Agent / LLM / Tools / Workflow       │
└──────────────────────────────────────┘
```

---

# 6. AGX Core

核心包：

```text
@agx-js/core
```

负责：

- AG-UI Event 接收
- Event 标准化
- State 管理
- Session 管理
- Run 管理
- Tool Call 状态
- Message 状态
- Activity 状态
- Interrupt 状态
- Event Subscription
- Action Dispatch

---

# 7. 核心数据模型

## 7.1 AgentState

```ts
interface AgentState {
  session: SessionState

  runs: Record<string, RunState>

  messages: Record<string, MessageState>

  toolCalls: Record<string, ToolCallState>

  activities: Record<string, ActivityState>

  interrupts: Record<string, InterruptState>

  status: AgentStatus
}
```

---

## 7.2 Session

```ts
interface SessionState {
  id: string

  status:
    | 'idle'
    | 'running'
    | 'completed'
    | 'error'

  metadata?: Record<string, unknown>
}
```

---

## 7.3 Message

```ts
interface MessageState {
  id: string

  role:
    | 'user'
    | 'assistant'
    | 'system'
    | 'tool'

  content: MessageContent[]

  status:
    | 'pending'
    | 'streaming'
    | 'completed'
    | 'error'

  metadata?: Record<string, unknown>
}
```

---

## 7.4 Tool Call

```ts
interface ToolCallState {
  id: string

  name: string

  arguments?: unknown

  result?: unknown

  status:
    | 'pending'
    | 'running'
    | 'completed'
    | 'error'
    | 'interrupted'

  error?: {
    message: string
    code?: string
  }
}
```

---

# 8. Event 系统

AGX 不直接将 AG-UI Event 暴露给 UI。

建立：

```text
AG-UI Event
      ↓
AGX Event
```

例如：

```ts
interface AGXEvent {
  type: string

  timestamp: number

  sessionId?: string

  runId?: string

  source: 'agent' | 'user' | 'system'

  payload: unknown
}
```

这样未来即使协议发生变化：

```text
AG-UI
A2A
MCP
自定义 Agent Protocol
```

也可以通过 Adapter 接入 AGX。

---

# 9. Adapter Architecture

```text
                AG-UI
                  │
                  ▼
           AGUIAdapter
                  │
                  ▼
                AGX
                  ▲
                  │
           A2A Adapter
                  │
                  ▼
                 A2A
```

接口：

```ts
interface AgentProtocolAdapter {
  connect(): Promise<void>

  disconnect(): Promise<void>

  send(input: unknown): Promise<void>

  subscribe(
    listener: (event: AGXEvent) => void
  ): () => void
}
```

第一阶段只实现：

```text
AGUIAdapter
```

未来可以扩展其他协议。

---

# 10. Experience Layer

这是 AGX 与普通状态管理库最大的区别。

AGX 不只是：

```text
Event → State
```

还提供：

```text
State → Experience Model
```

例如：

```text
ToolCall
    ↓
Tool Experience
    ├── pending
    ├── running
    ├── result
    ├── error
    └── approval
```

对应：

```ts
interface ToolExperience {
  toolCall: ToolCallState

  canApprove: boolean

  canCancel: boolean

  canRetry: boolean

  actions: ToolAction[]
}
```

这样 UI 不需要自己理解 Agent 业务状态。

---

# 11. Experience Components

AGX 提供与 UI Framework 无关的组件模型：

```text
AgentExperience
├── Message
├── MessageList
├── Composer
├── ToolCall
├── ToolResult
├── Activity
├── Reasoning
├── Interrupt
├── Approval
├── Task
├── Progress
├── Form
└── GenerativeUI
```

这些不是 React Component。

而是：

> **Experience Definition**

例如：

```ts
const toolExperience = createToolExperience({
  toolCallId: 'tool_123'
})
```

得到：

```ts
{
  status: 'running',

  name: 'search',

  actions: [
    {
      type: 'cancel'
    }
  ]
}
```

---

# 12. Renderer

Renderer 将 Experience 映射成具体 UI。

```text
Experience
     │
     ├──────────────┐
     ▼              ▼
 React Renderer   Vue Renderer
     │              │
     ▼              ▼
 React DOM        Vue DOM
```

React：

```tsx
<AGXToolCall
  experience={toolExperience}
/>
```

Vue：

```vue
<AGXToolCall
  :experience="toolExperience"
/>
```

核心逻辑完全一致。

---

# 13. Headless First

AGX 应采用：

> **Headless First**

原则。

核心包不提供默认 UI。

例如：

```ts
import { createAgent } from '@agx-js/core'

const agent = createAgent({
  adapter
})

agent.subscribe(state => {
  console.log(state)
})
```

UI 是可选的：

```text
@agx-js/react
@agx-js/vue
@agx-js/web-components
```

---

# 14. React

```text
@agx-js/react
```

负责：

```text
React Hooks
React Components
React Context
React Renderer
```

例如：

```tsx
<AgentProvider agent={agent}>

  <AgentMessageList />

  <AgentComposer />

</AgentProvider>
```

Hooks：

```ts
const messages = useAgentMessages()

const toolCalls = useToolCalls()

const status = useAgentStatus()
```

---

# 15. Vue

```text
@agx-js/vue
```

例如：

```vue
<AgentProvider :agent="agent">

  <AgentMessageList />

  <AgentComposer />

</AgentProvider>
```

Composition API：

```ts
const messages = useAgentMessages()

const toolCalls = useToolCalls()

const status = useAgentStatus()
```

---

# 16. Web Components

为了实现真正的跨框架能力，可以提供：

```text
@agx-js/web-components
```

例如：

```html
<agx-message-list></agx-message-list>

<agx-composer></agx-composer>

<agx-tool-call></agx-tool-call>
```

这样 AGX 可以被：

```text
React
Vue
Svelte
Angular
原生 Web
低代码平台
```

直接使用。

---

# 17. Generative UI

AGX 应把 Generative UI 作为一级能力。

Agent 可以返回：

```json
{
  "type": "form",
  "id": "user-form",
  "schema": {
    "name": "string",
    "age": "number"
  }
}
```

AGX：

```text
Agent
  ↓
AG-UI
  ↓
AGX
  ↓
Experience
  ↓
Renderer
  ↓
Form
```

不同 UI Framework 可以使用相同的 Schema。

---

# 18. Human-in-the-loop

HITL 是 AGX 的核心能力之一。

例如 Agent：

```text
Tool Call
    ↓
需要人工确认
    ↓
Interrupt
```

AGX State：

```ts
{
  interrupt: {
    id: 'interrupt_1',

    type: 'approval',

    message: '是否执行删除操作？',

    actions: [
      'approve',
      'reject'
    ]
  }
}
```

UI：

```text
┌───────────────────────────┐
│ Agent 请求执行操作         │
│                           │
│ 是否继续？                 │
│                           │
│ [拒绝]       [允许]        │
└───────────────────────────┘
```

用户操作最终转换成：

```text
UI Action
    ↓
AGX Command
    ↓
Protocol Adapter
    ↓
Agent Runtime
```

---

# 19. Command 系统

Event 是：

```text
Agent → AGX
```

Command 是：

```text
UI → AGX → Agent
```

例如：

```ts
agent.dispatch({
  type: 'MESSAGE_SEND',
  payload: {
    content: '你好'
  }
})
```

Tool：

```ts
agent.dispatch({
  type: 'TOOL_CANCEL',
  toolCallId
})
```

HITL：

```ts
agent.dispatch({
  type: 'INTERRUPT_RESOLVE',
  interruptId,
  result: 'approved'
})
```

因此形成：

```text
             Event
Agent ─────────────────→ AGX
                         │
Agent ←─────────────────┤
             Command     │
                         ▼
                        UI
```

---

# 20. Store

AGX Core 应提供自己的 Store，但不要强绑定 Redux / Zustand 等第三方状态管理库。

```ts
interface AgentStore {
  getState(): AgentState

  subscribe(
    listener: (state: AgentState) => void
  ): () => void

  dispatch(command: AGXCommand): void
}
```

React / Vue Renderer 自己负责适配框架响应式机制。

---

# 21. Middleware

AGX 可以提供 Middleware：

```text
Event
 ↓
Middleware
 ↓
Reducer
 ↓
State
```

例如：

```ts
agent.use(loggingMiddleware)

agent.use(metricsMiddleware)

agent.use(persistenceMiddleware)
```

典型 Middleware：

```text
Logging
Persistence
Telemetry
Error Handling
Replay
DevTools
```

---

# 22. DevTools

未来可以提供：

```text
@agx-js/devtools
```

类似 Redux DevTools。

可以查看：

```text
Session
 ├── Run
 │    ├── Message
 │    ├── Tool Call
 │    ├── Tool Result
 │    └── Activity
 │
 └── Interrupt
```

并支持：

```text
Event Timeline
State Inspector
Event Replay
Tool Call Inspector
Session Replay
```

例如：

```text
14:21:01 RUN_STARTED

14:21:02 MESSAGE_STARTED

14:21:03 TOOL_CALL_STARTED
          └── search

14:21:04 TOOL_CALL_END

14:21:05 MESSAGE_END

14:21:05 RUN_FINISHED
```

---

# 23. Package Structure

推荐 Monorepo：

```text
agx/
├── packages/
│
├── core/
│   ├── event
│   ├── state
│   ├── store
│   ├── command
│   ├── middleware
│   └── agent
│
├── protocol-agui/
│
├── experience/
│   ├── message
│   ├── tool
│   ├── task
│   ├── activity
│   ├── interrupt
│   └── generative-ui
│
├── react/
│
├── vue/
│
├── web-components/
│
├── devtools/
│
└── theme/
```

---

# 24. 推荐 npm 包

最终可以形成：

```text
@agx-js/core

@agx-js/protocol-agui

@agx-js/experience

@agx-js/react

@agx-js/vue

@agx-js/web-components

@agx-js/devtools

@agx-js/theme
```

最小使用：

```ts
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'
```

React：

```ts
import { AgentProvider } from '@agx-js/react'
```

---

# 25. 最小 API

目标是让最简单的使用方式只有几行代码：

```ts
const agent = createAgent({
  adapter: new AGUIAdapter({
    url: '/api/agui'
  })
})

await agent.connect()
```

React：

```tsx
<AgentProvider agent={agent}>
  <AgentMessageList />
  <AgentComposer />
</AgentProvider>
```

Vue：

```vue
<AgentProvider :agent="agent">
  <AgentMessageList />
  <AgentComposer />
</AgentProvider>
```

---

# 26. 生命周期

AGX Agent 生命周期：

```text
create
  ↓
initialize
  ↓
connect
  ↓
idle
  ↓
running
  ↓
waiting
  ↓
running
  ↓
completed
  ↓
idle
```

异常：

```text
running
   ↓
error
   ↓
retry
   ↓
running
```

---

# 27. Session / Run 模型

需要明确区分：

```text
Session
   │
   ├── Run 1
   │    ├── Message
   │    └── Tool Call
   │
   ├── Run 2
   │    ├── Message
   │    └── Tool Call
   │
   └── Run 3
```

其中：

### Session

代表长期 Agent 会话。

### Run

代表一次 Agent 执行。

### Message

代表对话内容。

### Tool Call

代表 Agent 调用工具。

这个模型非常重要，因为未来：

```text
Session Replay
历史恢复
Run 重试
Tool Retry
多 Run 并行
```

都依赖这个层次结构。

---

# 28. Streaming

AGX 必须原生支持 Streaming。

例如：

```text
MESSAGE_STARTED
      ↓
MESSAGE_CONTENT
      ↓
MESSAGE_CONTENT
      ↓
MESSAGE_CONTENT
      ↓
MESSAGE_FINISHED
```

UI 不应该自己拼接：

```ts
content += chunk
```

而应该由 Core 维护：

```ts
MessageState.content
```

UI 只订阅 State。

---

# 29. Error Model

所有错误统一进入 AGX：

```ts
interface AGXError {
  code: string

  message: string

  source:
    | 'protocol'
    | 'agent'
    | 'tool'
    | 'network'
    | 'ui'

  recoverable: boolean

  cause?: unknown
}
```

UI 可以根据：

```ts
recoverable
```

决定是否显示：

```text
[重试]
```

---

# 30. 可测试性

AGX Core 必须可以完全脱离 UI 测试。

例如：

```ts
const agent = createTestAgent()

agent.receive({
  type: 'TOOL_CALL_STARTED',
  ...
})

expect(agent.getState().toolCalls).toEqual(...)
```

甚至可以实现：

```text
Event Fixture
     ↓
AGX Core
     ↓
State Snapshot
```

用于回归测试。

---

# 31. Replay

由于 AGX 是 Event-driven，因此天然可以支持 Replay：

```text
Event 1
Event 2
Event 3
Event 4
...
```

重新执行：

```text
Event Log
   ↓
Reducer
   ↓
State
```

从而实现：

- Debug
- Session Replay
- Bug Reproduction
- DevTools
- 状态恢复

---

# 32. 与 AG-UI 的关系

AGX 不替代 AG-UI。

两者关系：

```text
AG-UI
    │
    │ Protocol
    ▼
AGX
    │
    │ Experience
    ▼
React / Vue / Web Components
```

AG-UI 解决：

> **Agent 与前端如何通信？**

AGX 解决：

> **前端如何理解、管理和呈现 Agent？**

因此：

```text
AG-UI = Agent UI Protocol

AGX = Agent Experience Layer
```

---

# 33. 核心价值

AGX 最重要的不是提供几个 Chat Component。

而是建立一个标准中间层：

```text
                 Agent Runtime
                       │
                       ▼
                  AG-UI Protocol
                       │
                       ▼
                 ┌─────────────┐
                 │     AGX     │
                 │             │
                 │ State       │
                 │ Event       │
                 │ Command     │
                 │ Experience  │
                 └──────┬──────┘
                        │
          ┌─────────────┼─────────────┐
          ▼             ▼             ▼
        React          Vue       Web Components
```

因此：

> **Agent 能力只实现一次，UI 可以实现多次。**

---

# 34. MVP

第一阶段不建议一次做完整生态。

MVP 只实现：

```text
@agx-js/core
@agx-js/protocol-agui
@agx-js/react
```

能力：

```text
✓ AG-UI Connection
✓ Event Processing
✓ Agent State
✓ Session
✓ Run
✓ Message
✓ Tool Call
✓ Streaming
✓ Error
✓ Command
✓ React Renderer
```

第一版 API：

```ts
createAgent()

agent.connect()

agent.subscribe()

agent.dispatch()

useAgent()

useMessages()

useToolCalls()

useAgentStatus()
```

---

# 35. 第二阶段

增加：

```text
Vue
Web Components
HITL
Interrupt
Activity
Task
Generative UI
Middleware
Persistence
```

---

# 36. 第三阶段

建立完整 Agent UI Runtime：

```text
@agx-js/devtools
@agx-js/theme
@agx-js/generative-ui
@agx-js/agent-runtime
```

并支持：

```text
Event Replay
Session Replay
State Persistence
Multi Agent
Agent Collaboration
Dynamic UI
Tool Marketplace
```

---

# 37. 最终定位

AGX 不应该被定位成：

> 一个 AG-UI React 组件库。

而应该定位成：

> **一个面向 Agent 应用的前端体验基础设施。**

英文：

> **AGX is an agent experience layer that decouples agent protocols, state, and interaction logic from UI frameworks.**

核心理念：

```text
Protocol
   ↓
State
   ↓
Experience
   ↓
Renderer
```

而不是：

```text
Protocol
   ↓
React Component
```

这也是 AGX 与普通 Agent Chat UI Component Library 最大的区别。