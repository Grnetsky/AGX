# 在线演示

这里运行的是仓库里的 [`examples/shared/demo-agent.mjs`](https://github.com/Grnetsky/AGX/blob/main/examples/shared/demo-agent.mjs)：一个脚本化 Agent，输出**真实的 AG-UI 事件**。它通过 `AGUIStreamAdapter` 直接在浏览器里运行，链路和连接真实后端时完全一样：

```
demo-agent (AG-UI 事件) → AGUIStreamAdapter → AGX 事件 → reducer → AgentState → Experience → @agx-js/vue 组件
```

点击上方按钮，或者直接在输入框里聊天：

<ClientOnly>
  <LiveDemo height="600px" />
</ClientOnly>

## 每个按钮演示了什么

| 按钮 | 演示的能力 | 相关文档 |
|---|---|---|
| 🔍 搜索 | 推理块（reasoning）、步骤（steps）、活动进度（activity）、后端工具调用 + 结果、流式 Markdown | [core](../packages/core.md) · [experience](../packages/experience.md) |
| 🗑️ 删除（需审批） | 后端发起中断（interrupt），用户点“允许/拒绝”后通过 `resume` 继续同一个 Run | [前端工具与人工审批](./frontend-tools.md) |
| 📝 表单 | 生成式 UI：Agent 下发表单 schema，AGX 渲染、校验并把结果回传 | [experience · form](../packages/experience.md) |
| 🌤️ 前端工具 | Agent 调用在**浏览器中执行**的 `get_weather` 工具，带进度上报，执行完自动续跑 | [前端工具与人工审批](./frontend-tools.md) |
| 📋 计划 | 任务计划活动（task），实时更新每一步的状态 | [experience · task](../packages/experience.md) |
| 💥 报错 | Run 出错，错误提示与“重试”操作 | [core · 错误模型](../packages/core.md) |
| 💬 普通对话 | 推理 + 流式 Markdown 文本 | — |

## 演示的源码

这个组件本身就是 AGX 的一个使用示例（`docs/.vitepress/components/`）：

::: code-group

```ts [demo-agent.ts]
import { createAgent } from '@agx-js/core'
import { AGUIStreamAdapter } from '@agx-js/protocol-agui'
import { runDemoAgent } from '../../../examples/shared/demo-agent.mjs'

export function createDemoAgent(sessionId: string) {
  const agent = createAgent({
    // 任何返回 AG-UI 事件异步迭代器的函数都可以作为传输层
    adapter: new AGUIStreamAdapter({ run: (input, signal) => runDemoAgent(input, signal) }),
    sessionId,
    // 把高频流式更新合并为每帧一次渲染
    notify: (flush) => requestAnimationFrame(flush),
  })

  agent.registerTool<{ city: string }>({
    name: 'get_weather',
    description: '查询城市天气（在浏览器中执行）',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    handler: async ({ city }, ctx) => {
      ctx.reportProgress(0.5, `正在查询 ${city} 的天气…`)
      return { city, temperature: 21, condition: '晴' }
    },
  })
  return agent
}
```

```vue [LiveDemo.vue（节选）]
<script setup lang="ts">
import { onMounted, onBeforeUnmount, shallowRef } from 'vue'
import { AgentProvider, AgentChat, AgentStatus, AgentTask } from '@agx-js/vue'
import { createDemoAgent } from './demo-agent'

const agent = shallowRef()
let off
onMounted(() => {
  const a = createDemoAgent('docs-demo')
  off = a.onEvent((e) => console.log(e.type, e)) // 右侧的事件流就是这样来的
  void a.connect()
  agent.value = a
})
onBeforeUnmount(() => { off?.(); agent.value?.destroy() })
</script>

<template>
  <AgentProvider v-if="agent" :agent="agent">
    <AgentStatus />
    <AgentTask />
    <AgentChat />
  </AgentProvider>
</template>
```

:::

## 本地运行完整 Playground

仓库里还有一个更完整的 Playground：**同一个 Agent 实例**同时由 React、Vue、Web Components 三套渲染器渲染，并带有 DevTools 面板。

```bash
pnpm install
pnpm dev:playground          # 浏览器内运行演示 Agent
pnpm dev:server              # 可选：零依赖的 AG-UI SSE 服务（:8787），在 Playground 中切换 Transport 为 http
```

支持深链接：`?prompt=搜索%20AG-UI&lang=zh&theme=dark`。
