# 介绍

**AGX（Agent Experience Layer）是一个 Agent 体验层**：它位于 Agent 后端和 UI 框架之间，把“Agent 协议、状态、交互逻辑”从 UI 中解耦出来。

> Protocol → State → Experience → Renderer。Agent 能力只实现一次，UI 可以实现很多次。

## 为什么需要 AGX

做一个 Agent 前端，真正难的往往不是“画一个聊天框”，而是这些事情：

- 解析流式协议事件（文本增量、工具参数增量、推理、活动、状态补丁……）
- 维护一份一致的状态：哪个 Run 在跑、哪个工具在等待审批、哪条消息还在流式输出
- 处理交互：取消、重试、审批 / 拒绝、中断恢复、生成式表单提交、前端工具执行后自动续跑
- 在不同框架（React / Vue / 原生页面 / 低代码平台）里重复实现上面这一切

AGX 把这些逻辑一次性实现在**和框架无关**的层里，渲染器只负责“把状态画出来”。

## 它由哪些包组成

| 包 | 作用 |
|---|---|
| [`@agx-js/core`](../packages/core.md) | 框架无关的运行时：AGX 事件、纯 reducer、Store、命令、中间件、前端工具、HITL、回放、测试工具 |
| [`@agx-js/protocol-agui`](../packages/protocol-agui.md) | AG-UI 1.x 协议适配器：HTTP + SSE、任意异步流、`@ag-ui/client` 桥接 |
| [`@agx-js/experience`](../packages/experience.md) | State → Experience 模型（工具、消息、中断、表单、输入框、活动、任务、进度、错误、生成式 UI），i18n 文案，安全 Markdown |
| [`@agx-js/react`](../packages/react.md) | React Hooks + 默认组件 |
| [`@agx-js/vue`](../packages/vue.md) | Vue 3 Composables + 默认组件 |
| [`@agx-js/web-components`](../packages/web-components.md) | `<agx-chat>` 等自定义元素，适用于任意框架或纯 HTML |
| [`@agx-js/devtools`](../packages/devtools.md) | 事件时间线、状态检查器、时间回溯、Redux DevTools 桥接 |
| [`@agx-js/theme`](../packages/theme.md) | 所有渲染器共用的样式表与 CSS 变量，支持明暗主题 |

## 依赖关系

```
                 @agx-js/core
               ↗      ↑       ↖
protocol-agui    experience    devtools
               ↗      ↑       ↖
          react      vue      web-components        (+ theme：纯 CSS，无依赖)
```

- `core` 没有任何运行时依赖，可以在浏览器、Node、React Native、SSR 中运行。
- 渲染器只依赖 `core` 和 `experience`；它们之间互相独立，**同一个 Agent 实例可以同时被三套渲染器渲染**。

## 适用场景

- 接入 AG-UI 兼容的后端（LangGraph、CrewAI、Mastra、Pydantic AI 等），快速得到一个完整的 Agent 界面
- 需要在多个技术栈（如 React 主站 + Vue 后台 + 低代码平台）中复用同一套 Agent 交互
- 想要完全自定义 UI，但不想自己处理协议和状态 —— 使用 headless 的 Experience 或 Hooks
- 需要可测试、可回放的 Agent 前端 —— 事件日志即全部状态

## 下一步

- [快速开始](./getting-started.md)：5 分钟跑起来
- [核心概念](./concepts.md)：事件、命令、状态、Experience
- [在线演示](./playground.md)：在浏览器里直接体验
