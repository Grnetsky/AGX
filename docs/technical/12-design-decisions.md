# 12 · 设计取舍与已知限制

## 1. 关键设计决策

### 1.1 自己写 Store，而不是用 Redux / Zustand

spec §20 明确要求不绑定第三方状态库。实际需要的只有 `getState / setState / subscribe` 加通知调度，约 80 行。好处：core 零依赖；任何框架都能通过 `subscribe` 适配；不强迫使用者接受某个状态库的心智模型。代价是没有现成的中间件生态，但 AGX 自己的中间件已经覆盖了日志、持久化、指标、DevTools。

### 1.2 事件和命令分离

只有事件能改状态，命令只能产生副作用和事件。这让“状态如何变化”只有一个入口（reducer），也就有了完整的事件日志和可回放性。代价是一些简单操作要绕一步（例如关闭错误：命令 `ERROR_DISMISS` → 事件 `ERROR_DISMISSED`）。

### 1.3 客户端生成 runId

客户端在发请求的瞬间就有了 run 对象，可以立即显示“执行中”，可以在服务端响应前就取消。代价是协议适配器需要做 id 映射（AG-UI 翻译器已处理）。

### 1.4 状态推导而不是直接设置

`status`、`activeRunId` 每次都从整个状态推导，而不是由各个事件分支设置。这样不可能出现“run 已经结束但 status 还是 running”这类不一致。代价是每个事件都要遍历一次 runs/interrupts/toolCalls，O(n) 但 n 通常很小（见第 3 节）。

### 1.5 Experience 是“定义”而不是“组件”

spec §11 要求 Experience 与框架无关。把它设计成 `inputs + build` 的纯数据定义，渲染器只需要写一个通用的 `useExperience` 绑定，所有 Experience 自动可用。新增一个 Experience 不需要改任何渲染器代码。

### 1.6 Vue 组件用渲染函数

避免库构建依赖 Vue SFC 编译器；代价是组件代码不如模板直观。使用者自己的应用当然可以继续用 SFC。

### 1.7 Web Components 自研 vdom，渲染到 light DOM

零依赖、并且保留 DOM 节点身份（输入焦点、选区、折叠状态在流式更新时不丢失）。渲染到 light DOM 是为了让同一份主题 CSS 和宿主样式直接生效；代价是元素内部结构可能被页面上的全局样式影响。

### 1.8 Markdown 自己解析

不依赖 marked/markdown-it + DOMPurify，从结构上杜绝 HTML 注入，并且能处理流式输出中未闭合的代码块。代价是只支持 LLM 常用的子集（没有表格、图片、脚注、嵌套强调的全部边界情况）。需要完整 Markdown 时，可以通过 `components.Text` 替换为自己的渲染器。

### 1.9 TypeScript 7 与构建

仓库使用 TypeScript 7（原生编译器），它不提供 JS 编译器 API，tsup 内置的 `.d.ts` 打包依赖该 API 无法工作。因此构建分两步：tsup 只打包 JS（ESM + CJS + sourcemap），`tsc -p tsconfig.build.json` 单独生成声明文件。声明文件因此是逐文件输出的，而不是打包成一个 `index.d.ts`。

## 2. 与 spec 的对应

| spec 章节 | 实现位置 |
|---|---|
| §4 Core 不依赖框架/平台 | core 零依赖，Node ESM/CJS 已验证 |
| §7 数据模型 | core/state.ts（在 spec 基础上扩充了 Run 关联、分片内容、ui、order 等） |
| §8 AGX Event | core/events.ts |
| §9 Adapter | core/adapter.ts + protocol-agui |
| §10–11 Experience | experience 包 |
| §12–16 Renderer | react / vue / web-components |
| §17 Generative UI | UI 事件、`agx.ui` CUSTOM 事件、表单 schema、组件注册 |
| §18 HITL | 中断（agent/client 两种来源）、审批、resume |
| §19 Command | core/commands.ts + Agent.handleCommand |
| §20 Store | core/store.ts |
| §21 Middleware | core/middleware.ts + middlewares.ts |
| §22 DevTools | devtools 包 |
| §26 生命周期 | `AgentStatus` 推导 |
| §27 Session/Run | Run 树、parentRunId |
| §28 Streaming | reducer 拼接，UI 只读状态 |
| §29 Error Model | core/errors.ts、`recoverable` 驱动重试按钮 |
| §30 可测试性 | createTestAgent、fixtures |
| §31 Replay | core/replay.ts |

spec 第三阶段中的 `@agx/agent-runtime`、多 Agent 协作、Tool Marketplace 未实现。

## 3. 性能特征

| 操作 | 复杂度 | 说明 |
|---|---|---|
| 单个流式 token | O(1) 复制 + O(R+I+T) 状态推导 | R/I/T 为 run、中断、工具调用数量 |
| 工具参数增量 | O(L) 每次，总计 O(L²) | L 为参数文本长度，见 10 篇 |
| `selectMessages` 未变化 | O(1) | 引用比较 |
| `selectMessages` 变化 | O(M) | M 为消息数 |
| Experience 未变化 | O(输入个数) | 浅比较 |
| 回放跳转 | O(50) 次 reducer | 检查点间隔 |
| Markdown | 每次文本变化重新解析整条消息 | 消息通常不长；React 版用 useMemo 缓存 |

对于典型的聊天会话（几十到几百条消息），这些都不会成为瓶颈。主要的渲染成本由“只重渲染变化的那条消息”这一设计控制住了。

非常长的会话（数千条消息、数百个 run）下的可能瓶颈：`deriveStatus` 遍历所有 run；`lastAssistantMessageOfRun`、`findReasoningMessage` 是线性查找；消息列表没有虚拟滚动。

## 4. 已知限制与改进方向

**安全**

- 附件分片（`image` / `file`）的 URL 未经过协议白名单检查，Vue 和 Web Components 可能渲染出 `javascript:` 链接。修复方法：在 `experience/message.ts:messageParts` 中统一过滤。**建议优先处理。**

**功能**

- Markdown 不支持表格、图片、任务列表；代码块没有语法高亮（可通过 `components.Text` 替换）。
- 消息列表没有虚拟滚动。
- 没有消息编辑/分支（在历史中间修改一条消息并从那里重新生成）。数据模型已经有 `parentRunId`，可以在此基础上扩展。
- 多 Agent：`SUBAGENT_*` 事件目前只映射为活动，没有独立的子 Agent 状态树。
- Composer 不支持粘贴图片、拖拽上传（只有文件选择按钮）。
- 前端工具的 `timeout` 计时器在工具提前完成后不会被清除（不影响正确性，只是多一个空跑的计时器）。

**性能**

- 流式工具参数解析是 O(L²)，可改为增量解析器。
- `deriveStatus` 可以改为基于计数器的增量维护。

**工程**

- 声明文件是逐文件输出的，没有打包成单个 `.d.ts`（受 TypeScript 7 限制，见 1.9）。
- 示例服务端和演示 Agent 是脚本化的，不调用真实大模型。

## 5. 开发过程中发现并修复的问题

记录在这里，因为它们反映了容易出错的地方：

| 问题 | 原因 | 修复 |
|---|---|---|
| LangGraph 的 `{question}` 中断被识别为审批 | 类型推断缺少“有问题字段 → input”的规则 | `interruptFromCustomValue` 增加推断规则 + 测试 |
| WC 中批准中断后表单内容消失 | 父元素按“vnode 无子节点”去协调自定义子元素，删掉了子元素自己渲染的内容 | 无显式子节点的自定义元素不协调其子树 |
| 表单提交的数据被发送两遍 | 用户消息的文本和 data 分片都被序列化 | 有文本时不序列化 data 分片 + 测试 |
| 活动（搜索进度、计划）不显示在消息中 | 没有 `messageId` 的活动不会挂到消息上 | 挂到当前 run 的宿主消息上 |
| React 中 `useAgentState` 换 selector 后返回旧值 | 缓存键没有包含 selector | 缓存键增加 selector 与 agent |
