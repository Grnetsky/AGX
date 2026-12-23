---
layout: home

hero:
  name: AGX
  text: Agent Experience Layer
  tagline: Agent 能力只实现一次，UI 可以实现很多次。把 Agent 协议、状态和交互逻辑从 UI 框架中解耦。
  image:
    src: /logo.svg
    alt: AGX
  actions:
    - theme: brand
      text: 快速开始
      link: /guide/getting-started
    - theme: alt
      text: 在线演示
      link: /guide/playground
    - theme: alt
      text: 包文档
      link: /packages/

features:
  - icon: 🔌
    title: 协议无关
    details: 内置 AG-UI 1.x 适配器（HTTP + SSE、任意异步流、@ag-ui/client），也可以几十行代码接入自定义协议。
  - icon: 🧠
    title: 纯函数状态核心
    details: 事件驱动 + 纯 reducer + 结构共享。浏览器、Node、React Native、SSR 都能运行，天然支持回放和时间回溯。
  - icon: 🧩
    title: Headless Experience
    details: 工具调用、消息、审批、表单、任务、进度……都被建模成和框架无关的 Experience，状态与操作一应俱全。
  - icon: 🎨
    title: 三套渲染器
    details: React、Vue 3、Web Components 共享同一套 Experience 和 DOM 结构，按工具名替换任意组件。
  - icon: 🙋
    title: 人在回路（HITL）
    details: 前端工具、执行前审批、Agent 中断与恢复、生成式表单，一条命令就能处理。
  - icon: 🔍
    title: DevTools 与测试
    details: 事件时间线、状态检查器、会话导出与回放、Redux DevTools 桥接；无 UI 测试工具 createTestAgent。
---

## 一眼看懂

下面是一个**真实运行**的 AGX 实例：浏览器内的演示 Agent 发出 AG-UI 事件，AGX 把它们归约成状态，由 `@agx-js/vue` 的默认组件渲染。右侧是同一时刻流过 AGX 的事件。

<ClientOnly>
  <LiveDemo />
</ClientOnly>

## 分层架构

<div class="layer-stack">
  <div><b>Renderer</b><span><code>@agx-js/react</code> · <code>@agx-js/vue</code> · <code>@agx-js/web-components</code> — 把 Experience 画出来</span></div>
  <div><b>Experience</b><span><code>@agx-js/experience</code> — State → 可直接渲染的交互模型（状态、文案、可用操作）</span></div>
  <div><b>State</b><span><code>@agx-js/core</code> — 事件 → 纯 reducer → 规范化的 AgentState；命令、中间件、前端工具</span></div>
  <div><b>Protocol</b><span><code>@agx-js/protocol-agui</code> — AG-UI 事件 ⇄ AGX 事件</span></div>
  <div><b>Agent</b><span>任意后端：LangGraph、CrewAI、Mastra、自研服务……</span></div>
</div>

## 最小示例

::: code-group

```ts [agent.ts]
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

export const agent = createAgent({
  adapter: new AGUIAdapter({ url: '/api/agui' }),
})
await agent.connect()
```

```tsx [React]
import '@agx-js/theme/agx.css'
import { AgentProvider, AgentChat } from '@agx-js/react'

export const App = () => (
  <AgentProvider agent={agent}>
    <AgentChat />
  </AgentProvider>
)
```

```vue [Vue]
<script setup lang="ts">
import '@agx-js/theme/agx.css'
import { AgentProvider, AgentChat } from '@agx-js/vue'
import { agent } from './agent'
</script>

<template>
  <AgentProvider :agent="agent">
    <AgentChat />
  </AgentProvider>
</template>
```

```html [Web Components]
<link rel="stylesheet" href="/node_modules/@agx-js/theme/agx.css" />
<agx-provider id="p"><agx-chat></agx-chat></agx-provider>
<script type="module">
  import { defineAGXElements } from '@agx-js/web-components'
  import { agent } from './agent.js'
  defineAGXElements()
  document.getElementById('p').agent = agent
</script>
```

:::
