# AGX 技术文档

这套文档面向**想读懂 AGX 实现**的人，解释每一层“怎么做的、为什么这么做”。设计目标与产品定位见 [`../spec.md`](../spec.md)，使用入门见仓库根目录 [`README.md`](../../README.md)。

## 阅读路线

建议按顺序读。前三篇是理解全局的基础，后面可以按兴趣跳读。

| # | 文档 | 你会学到 |
|---|---|---|
| 01 | [架构总览](01-architecture.md) | 五层结构、包依赖、一次对话从按下回车到屏幕更新的完整链路 |
| 02 | [状态模型](02-state-model.md) | `AgentState` 的规范化结构、Session/Run/Message/ToolCall 关系、状态推导规则 |
| 03 | [事件与 Reducer](03-events-and-reducer.md) | AGX 事件体系、纯函数 reducer、结构共享、每类事件的处理细节 |
| 04 | [Agent 运行时](04-agent-runtime.md) | 事件队列、命令处理、Run 生命周期、取消/重试、前端工具、HITL、自动续跑 |
| 05 | [Store、Selector 与 Middleware](05-store-selectors-middleware.md) | 通知调度、记忆化 selector、洋葱模型中间件、内置中间件 |
| 06 | [AG-UI 协议适配](06-protocol-agui.md) | 事件翻译器、RunAgentInput 序列化、SSE 解析、重试/超时/取消 |
| 07 | [Experience 层](07-experience-layer.md) | Experience Definition 模式、各个 Experience 的推导逻辑、Composer/Form 控制器、i18n |
| 08 | [渲染器](08-renderers.md) | React / Vue / Web Components 如何接入同一套 Experience，自研 vdom 的协调算法 |
| 09 | [DevTools、Replay 与测试](09-devtools-replay-testing.md) | 事件日志、时间回溯、会话导出、`createTestAgent` 与 fixtures |
| 10 | [基础算法](10-algorithms.md) | 流式 JSON 容错解析、不可变 JSON Patch、SSE 解析器、安全 Markdown |
| 11 | [扩展指南](11-extending.md) | 写自定义协议适配器、自定义 Experience、自定义渲染组件、自定义中间件 |
| 12 | [设计取舍与已知限制](12-design-decisions.md) | 关键决策的理由、性能特征、已知问题与改进方向 |

## 源码地图

```
packages/
├── core/src/
│   ├── state.ts          数据模型（AgentState 及所有实体类型）
│   ├── events.ts         AGX 事件定义（47 种）
│   ├── commands.ts       命令定义（20 种）
│   ├── reducer.ts        纯函数 reducer —— 整个库最核心的文件
│   ├── agent.ts          Agent 运行时：事件队列、命令、副作用、Run 管理
│   ├── store.ts          最小 Store + 通知调度
│   ├── selectors.ts      记忆化 selector、Session 树
│   ├── middleware.ts     中间件协议与组合
│   ├── middlewares.ts    内置中间件（日志/持久化/指标/错误上报）
│   ├── adapter.ts        协议适配器接口 + BaseAdapter + MockAdapter
│   ├── tools.ts          前端工具定义
│   ├── errors.ts         统一错误模型
│   ├── replay.ts         事件回放
│   ├── testing.ts        测试工具
│   └── utils/            id、emitter、相等性、JSON Patch、流式 JSON
├── protocol-agui/src/    types / translator / serializer / sse / adapter
├── experience/src/       base / tool / message / interrupt / activity / task / agent /
│                         generative-ui / composer / form / markdown / labels / registry
├── react/src/            context / hooks / components / markdown
├── vue/src/              composables / components
├── web-components/src/   vdom / elements
├── devtools/src/         devtools / timeline / panel
└── theme/                agx.css + tokens
```

## 约定

- 文中 `文件:函数` 指向源码位置，例如 `core/src/reducer.ts:settleRun`，省略了 `packages/` 前缀。
- “事件”专指 AGX 事件（Agent → AGX），“命令”专指 AGX 命令（UI → AGX → Agent），“协议事件”指 AG-UI 原始事件。
- 代码片段做过删减，以讲清原理为准，完整实现以源码为准。
