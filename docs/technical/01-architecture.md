# 01 · 架构总览

## 1. 一句话

AGX 把 Agent 前端拆成四步单向流水线：

```
Protocol ──► State ──► Experience ──► Renderer
(协议事件)   (AgentState)  (UI 模型)     (React/Vue/WC)
```

每一步只依赖前一步的**输出数据**，不依赖它的实现。所以换协议只改第一步，换 UI 框架只改最后一步。

## 2. 分层与包

```
┌────────────────────────────────────────────────────────────┐
│ UI Layer        @agx-js/react   @agx-js/vue   @agx-js/web-components │  渲染：把 Experience 变成 DOM
├────────────────────────────────────────────────────────────┤
│ Experience      @agx-js/experience                             │  推导：State → 可直接渲染的模型
├────────────────────────────────────────────────────────────┤
│ State           @agx-js/core (reducer / store / selectors)     │  状态：事件 → 不可变状态树
├────────────────────────────────────────────────────────────┤
│ Protocol        @agx-js/protocol-agui (+ core/adapter 接口)    │  协议：线上格式 ⇄ AGX 事件/请求
├────────────────────────────────────────────────────────────┤
│ Runtime         你的 Agent 服务（LangGraph、Mastra、自研…）   │  不归 AGX 管
└────────────────────────────────────────────────────────────┘

横切：@agx-js/devtools（观察 core）  @agx-js/theme（只有 CSS）
```

依赖关系严格向下，没有环：

```
theme (无依赖)
core (无依赖)
 ├── protocol-agui
 ├── devtools
 └── experience
      ├── react          (peer: react)
      ├── vue            (peer: vue)
      └── web-components (无框架依赖)
```

`@agx-js/core` 没有任何运行时依赖，也不引用 DOM、`window`、`localStorage` 等平台 API（持久化的 storage 由调用方注入），所以能在 Browser、Node、React Native、SSR 里运行。构建后在纯 Node 中跑过 ESM 和 CJS 两种格式。

## 3. 核心对象

| 对象 | 所在 | 职责 |
|---|---|---|
| `Agent` | core/agent.ts | 运行时中枢。持有 Store，接收事件，处理命令，执行前端工具，管理 Run |
| `AgentState` | core/state.ts | 唯一数据源。纯数据、可序列化、不可变 |
| `agentReducer` | core/reducer.ts | `(state, event) → state`，纯函数 |
| `AgentProtocolAdapter` | core/adapter.ts | 协议适配接口：`connect / disconnect / send / subscribe` |
| `ExperienceDefinition` | experience/base.ts | `inputs(state) → build(inputs) → 模型`，带记忆化 |
| 渲染组件 | react / vue / wc | 订阅 Experience，输出统一的 `agx-*` DOM 结构 |

## 4. 两条数据流

AGX 只有两个方向的流动，方向不同、性质不同：

```
           事件 Event（已经发生的事实）
Agent ─────────────────────────────────────► AGX ──► State ──► UI
  ▲                                                             │
  │        命令 Command（用户想做的事）                            │
  └──────────── Adapter ◄──── Agent 运行时 ◄────────────────────┘
```

- **事件**描述事实：“工具调用开始了”“收到一段文本”。事件进入 reducer，只改状态，不产生副作用。
- **命令**描述意图：“发送消息”“批准这个工具”。命令由 `Agent` 处理，可能产生网络请求，并且通常会**再生成事件**来更新状态。

这种拆分让状态变化**只有一个入口**（reducer），因此事件日志可以完整复现状态，这是 Replay、DevTools、快照测试的基础。

## 5. 完整链路：一次“搜索”对话

以用户在 React 输入框里输入 `search AG-UI` 并回车为例，逐步追踪数据（括号里是负责的代码）。

**① UI → Composer 控制器**

```
<textarea onKeyDown>            (react/components.tsx: AgentComposer)
  → controller.handleKeyDown    (experience/composer.ts)
    判断 Enter、非 Shift、非 IME 输入法组字中
  → controller.submit()
    拼装 content: [{type:'text', text:'search AG-UI'}]，清空草稿
  → agent.dispatch({ type:'MESSAGE_SEND', payload:{ content } })
```

**② 命令 → 乐观更新**

```
Agent.dispatch                  (core/agent.ts)
  → 中间件 onCommand 链
  → handleCommand → cmdMessageSend
    → receive(MESSAGE_ADDED, status:'pending')   用户消息立即出现在界面上
    → startRun()
```

**③ 发起 Run**

```
startRun                        (core/agent.ts)
  ensureConnected()             未连接则自动 connect
  生成 runId，组装 RunRequest：历史消息、工具调用、共享状态、前端工具定义、上下文
  → receive(RUN_STARTED)        reducer 把 pending 的用户消息“认领”到这个 run
  → adapter.send(request)       返回的 Promise 在流结束时 resolve
```

**④ 协议层**

```
AGUIAdapter.run                 (protocol-agui/adapter.ts)
  buildRunAgentInput(request)   (serializer.ts) AGX 消息 → AG-UI 消息
  fetch POST → text/event-stream
  readSSE                       (sse.ts) 字节流 → SSE 消息
  JSON.parse → AG-UI 事件
  translator.translate(event)   (translator.ts) AG-UI 事件 → 0..n 个 AGX 事件
  this.emit(agxEvent)           → Agent.receive
```

**⑤ 事件 → 状态**

```
Agent.receive                   入队；如果正在处理则只入队（防重入）
  → 中间件 onEvent 链
  → applyEvent
      preprocess                如果工具名是已注册的前端工具，标记 origin:'client'
      reducer(prev, event)      产生新状态（结构共享）
      eventLog.push             用于 Replay / DevTools
      store.setState            通知订阅者（同步或按帧批量）
      middleware.onStateChange
      runEffects                副作用：前端工具执行、自动续跑…
```

服务端这一轮会依次发来：`RUN_STARTED → STATE_SNAPSHOT → STEP_STARTED → REASONING_* → TEXT_MESSAGE_START → TOOL_CALL_START/ARGS/END → ACTIVITY_SNAPSHOT×4 → TOOL_CALL_RESULT → … → RUN_FINISHED`，共 92 个协议事件。每个都会走一遍上面的流程。

**⑥ 状态 → Experience**

```
store 通知
  → ExperienceStore 重新计算 inputs，浅比较
    inputs 没变：返回同一个对象引用，组件不重渲染
    inputs 变了：build 新的 ToolExperience / MessageExperience …
```

**⑦ Experience → DOM**

```
useSyncExternalStore 拿到新快照 (react/hooks.ts)
  → <AGXToolCall> 读取 exp.status / exp.actions 渲染
```

Vue 和 Web Components 订阅的是**同一个 Agent、同一份 State、同一套 Experience Definition**，所以三栏 UI 的内容完全一致。

**⑧ 收尾**

流结束 → `adapter.send` 的 Promise resolve → 如果 run 还在 running 状态，`Agent` 补发 `RUN_FINISHED`（防止服务端忘发）→ reducer 的 `settleRun` 把残留的 streaming 消息、未完成的工具调用、活动都收尾 → 状态推导为 `completed`。

## 6. 为什么是这样的分层

| 问题 | 如果直接在组件里处理协议 | AGX 的做法 |
|---|---|---|
| 换框架 | 重写全部逻辑 | 只换渲染层，逻辑在 core + experience |
| 协议升级 | 改遍所有组件 | 只改 translator |
| 测试 | 需要渲染组件、mock 网络 | 直接 `receive(events)` 断言状态 |
| 调试 | 状态散落在各组件 | 单一状态树 + 事件日志，可回放 |
| “能不能取消/重试” | 每个组件自己判断 | Experience 统一给出 `canCancel` / `canRetry` |

下一篇：[02 · 状态模型](02-state-model.md)
