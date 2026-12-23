# 包文档总览

AGX 由 8 个包组成，全部发布在 `@agx-js` 作用域下。每篇文档都包含：概述、安装、快速开始、核心概念、**完整 API 参考**、场景示例和注意事项。文档中的示例代码都对照源码做过类型检查，大部分还实际运行过。

## 选择需要的包

| 我想要… | 安装 |
|---|---|
| 在 React 应用里接入 AG-UI 后端 | `@agx-js/core` `@agx-js/protocol-agui` `@agx-js/react` `@agx-js/theme` |
| 在 Vue 3 应用里接入 | `@agx-js/core` `@agx-js/protocol-agui` `@agx-js/vue` `@agx-js/theme` |
| 在纯 HTML / Angular / Svelte / 低代码平台里使用 | `@agx-js/core` `@agx-js/protocol-agui` `@agx-js/web-components` `@agx-js/theme` |
| 完全自己写 UI，只要状态和交互逻辑 | `@agx-js/core` `@agx-js/experience`（+ 协议适配器） |
| 接入非 AG-UI 的自定义协议 | `@agx-js/core`，自己实现 Adapter |
| 在 Node 中运行 Agent 前端逻辑 / 写测试 | `@agx-js/core` |
| 调试、回放会话 | 额外加上 `@agx-js/devtools` |

## 全部包

### 基础层

| 包 | 说明 | 依赖 |
|---|---|---|
| [@agx-js/core](./core.md) | 框架无关的运行时：AGX 事件（47 种）、纯 reducer、Store、命令（20 种）、中间件、前端工具、HITL、回放、测试工具 | 无 |
| [@agx-js/protocol-agui](./protocol-agui.md) | AG-UI 1.x 适配器：`AGUIAdapter`（HTTP + SSE）、`AGUIStreamAdapter`（任意异步流）、`AGUIClientAdapter`（`@ag-ui/client`） | core |
| [@agx-js/experience](./experience.md) | Headless 交互模型：工具、消息、中断、表单、输入框、活动、任务、进度、错误、生成式 UI；i18n 文案；安全 Markdown | core |

### 渲染层

| 包 | 说明 | 依赖 |
|---|---|---|
| [@agx-js/react](./react.md) | 基于 `useSyncExternalStore` 的 Hooks + 默认组件 | core、experience，peer `react >= 18` |
| [@agx-js/vue](./vue.md) | Composables + 默认组件（渲染函数实现，无需 SFC 编译） | core、experience，peer `vue >= 3.3` |
| [@agx-js/web-components](./web-components.md) | `<agx-chat>` 等 16 个自定义元素，自带轻量 vdom，零第三方依赖 | core、experience |

### 工具

| 包 | 说明 | 依赖 |
|---|---|---|
| [@agx-js/devtools](./devtools.md) | 事件时间线、状态检查器、Session → Run 树、时间回溯、会话导入导出、Redux DevTools 桥接、开箱即用的面板 | core |
| [@agx-js/theme](./theme.md) | 所有渲染器共用的 `agx-*` 样式表，CSS 变量，明暗主题 | 无 |

## 版本与构建

- 所有包同时提供 ESM 和 CJS 两种格式，并附带类型声明。
- 当前版本 `0.1.0`。

## 与“实现原理”的区别

- **包文档**（本节）回答“怎么用”：API、参数、默认值、示例。
- **[实现原理](../technical/)** 回答“怎么实现的、为什么这样设计”，适合想读源码或参与开发的读者。
