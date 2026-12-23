# 快速开始

## 1. 安装

根据你使用的 UI 技术选择渲染器：

::: code-group

```bash [React]
pnpm add @agx-js/core @agx-js/protocol-agui @agx-js/react @agx-js/theme
```

```bash [Vue]
pnpm add @agx-js/core @agx-js/protocol-agui @agx-js/vue @agx-js/theme
```

```bash [Web Components]
pnpm add @agx-js/core @agx-js/protocol-agui @agx-js/web-components @agx-js/theme
```

:::

`@agx-js/experience` 会作为渲染器的依赖自动安装；只有直接使用 headless Experience 时才需要显式安装。

## 2. 创建 Agent

`createAgent` 创建一个 Agent 运行时，`adapter` 决定它如何与后端通信。连接 AG-UI 后端时使用 `AGUIAdapter`：

```ts
// agent.ts
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

export const agent = createAgent({
  adapter: new AGUIAdapter({ url: '/api/agui' }),
})

void agent.connect()
```

::: tip 还没有后端？
有两种方式可以不依赖后端：

- 运行仓库自带的零依赖 AG-UI 服务：`pnpm dev:server`（监听 `:8787`），然后把 `url` 改成 `http://localhost:8787/api/agui`。
- 用 `AGUIStreamAdapter` 在浏览器里直接运行一个返回 AG-UI 事件的函数，[在线演示](./playground.md)就是这样做的：

```ts
import { AGUIStreamAdapter } from '@agx-js/protocol-agui'

const adapter = new AGUIStreamAdapter({
  async *run(input) {
    yield { type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId }
    yield { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }
    yield { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: '你好，我是 AGX！' }
    yield { type: 'TEXT_MESSAGE_END', messageId: 'm1' }
    yield { type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId }
  },
})
```
:::

## 3. 渲染界面

::: code-group

```tsx [React]
import '@agx-js/theme/agx.css'
import { AgentProvider, AgentChat } from '@agx-js/react'
import { agent } from './agent'

export function App() {
  return (
    <AgentProvider agent={agent}>
      <AgentChat />
    </AgentProvider>
  )
}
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

```ts [Vue（全局插件）]
import '@agx-js/theme/agx.css'
import { createApp } from 'vue'
import { AGXPlugin } from '@agx-js/vue'
import { agent } from './agent'
import App from './App.vue'

// 之后任何组件里都可以直接使用 <AgentChat /> 等组件和 useXxx() composables
createApp(App).use(AGXPlugin, { agent }).mount('#app')
```

```html [Web Components]
<!doctype html>
<html>
  <head>
    <link rel="stylesheet" href="./node_modules/@agx-js/theme/agx.css" />
  </head>
  <body>
    <agx-provider id="p">
      <agx-chat></agx-chat>
    </agx-provider>
    <script type="module">
      import { defineAGXElements } from '@agx-js/web-components'
      import { agent } from './agent.js'
      defineAGXElements()
      document.getElementById('p').agent = agent
    </script>
  </body>
</html>
```

:::

`AgentChat` 是一个开箱即用的完整聊天界面：消息列表（含推理块、工具卡片、审批、生成式表单）、进度条、错误提示和输入框。

## 4. 与 Agent 交互

UI 通过**命令**驱动 Agent。默认组件内部就是这样做的，你也可以在任何地方直接调用：

```ts
await agent.sendMessage('你好')                                     // 发送消息并开始一次 Run
await agent.dispatch({ type: 'RUN_CANCEL' })                        // 取消当前 Run
await agent.dispatch({ type: 'RUN_RETRY' })                         // 重试
await agent.dispatch({ type: 'TOOL_APPROVE', toolCallId: 'call_1' }) // 审批工具调用
```

读取状态：

```ts
agent.getState().status            // 'idle' | 'running' | 'waiting' | ...
agent.subscribe((state) => {
  console.log(Object.keys(state.messages).length)
})
```

## 5. 下一步

- 理解数据流：[核心概念](./concepts.md)
- 让 Agent 调用浏览器里的函数：[前端工具与人工审批](./frontend-tools.md)
- 按工具名定制卡片：[自定义工具调用 UI](./custom-tool-ui.md)
- 完整 API：[包文档](../packages/)
