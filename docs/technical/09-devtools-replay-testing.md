# 09 · DevTools、Replay 与测试

源码：`core/src/replay.ts`、`core/src/testing.ts`、`devtools/src/*`

这三个功能都建立在同一个事实上：**状态 = reducer 对事件日志的折叠**（`state = events.reduce(reducer, initial)`）。只要保存了事件，就能在任何时间、任何地方重建任何时刻的状态。

## 1. 事件日志

`Agent` 把每个经过中间件、进入 reducer 的事件追加到 `eventLog`（带 `seq` 序号），默认保留最近 10000 条（`eventLogLimit`，0 为不限）。被中间件吞掉的事件不会进入日志。

```ts
agent.getEventLog()
serializeEventLog(events)   // JSON；去掉错误对象里不可序列化的 cause
parseEventLog(json)         // 反序列化并规范化
```

可以把日志附在 bug 报告里，开发者本地回放即可完全复现用户看到的界面。

## 2. Replay

### 2.1 一次性回放

```ts
replayEvents(events, { initialState?, reducer? }) → AgentState
```

初始状态默认根据第一个事件的 `sessionId` 和时间戳创建。

### 2.2 可步进的回放器

```ts
const r = createReplayer(events, { initialState?, checkpointEvery = 50 })
r.step()       // 前进一个事件
r.back()       // 后退一个
r.seek(n)      // 跳到第 n 个事件之后
r.play({ speed: 2, maxDelay: 1000 })   // 按事件原始时间间隔播放，可加速；单次等待上限 maxDelay
r.pause(); r.reset()
r.subscribe((state, position) => …)
```

**检查点**：后退或跳转需要从头重放到目标位置，长会话下会很慢。回放器每隔 50 个事件保存一次状态快照。`seek(n)` 时找到 ≤ n 的最近检查点，只重放剩下的不到 50 个事件。由于结构共享，检查点之间大部分数据是共享的，内存开销远小于“50 份完整状态”。

## 3. 测试工具

spec §30 要求 AGX Core 能完全脱离 UI 测试。

### 3.1 createTestAgent

```ts
const agent = createTestAgent({ handler?, tools?, middleware?, ... })
agent.mock          // MockAdapter：agent.mock.requests / runRequests / lastRequest
```

默认已经是 `connected` 状态，`sessionId` 固定为 `test-session`。`handler` 决定 Agent 如何响应每次 run：

```ts
createTestAgent({
  handler: async ({ request, emit, sleep, signal }) => {
    if (request.resume) { ... }                     // 可以检查请求内容
    for (const e of fixtures.text('m1', 'hi')) emit(e)   // runId 自动补上
    await sleep(100)                                // 可被取消的等待
  },
})
```

handler 也可以返回同步或异步迭代器（逐个产出事件）。`signal` 在 run 被取消时 abort，`emit` 在取消后自动变成 no-op。

### 3.2 fixtures：事件构造器

| 构造器 | 产生 |
|---|---|
| `fixtures.turn(runId, msgId, text)` | 完整一轮：RUN_STARTED → 流式文本 → RUN_FINISHED |
| `fixtures.text(msgId, text, { chunkSize })` | MESSAGE_STARTED + 按块切分的 CONTENT + END |
| `fixtures.reasoning(id, text)` | 推理三元组 |
| `fixtures.toolCall(id, name, args, { messageId, result, chunkSize })` | 工具调用（参数按块流式），可选带结果 |
| `fixtures.interrupt({...})` / `fixtures.ui({...})` | 中断 / 生成式 UI |
| `fixtures.activity(id, type, updates)` | 活动的开始、多次更新、结束 |
| `fixtures.step(name, inner)` | 步骤包裹 |
| `fixtures.runStarted / runFinished / runError / toolResult` | 单个事件 |

`echoHandler()` 是一个把用户最后一条消息原样流式回复的 handler，适合快速冒烟测试。

### 3.3 测试写法示例

**纯 reducer（最快，无异步）**：

```ts
const s = [...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'search', { q: 1 })]
  .map(normalizeEvent).reduce(agentReducer, createInitialState({ sessionId: 's' }))
expect(s.toolCalls.t1.status).toBe('running')
```

**完整运行时**：

```ts
const agent = createTestAgent({ tools: [weatherTool], handler })
await agent.sendMessage('weather?')
await agent.waitForIdle()        // 等待自动续跑等后续 run 全部结束
expect(agent.mock.runRequests).toHaveLength(2)
```

**渲染器**：React 用 Testing Library，Vue 用 `@vue/test-utils`，Web Components 直接操作 DOM。三者都在 jsdom 中运行，通过 `agent.receive(fixtures…)` 驱动界面，不需要网络。

### 3.4 仓库里的测试分布

| 文件 | 数量 | 覆盖 |
|---|---|---|
| core/reducer.test.ts | 20 | 流式、结构共享、取消、重试丢弃、步骤、工具参数、推理合并、中断、活动、共享状态、快照、确定性回放 |
| core/agent.test.ts | 17 | 生命周期、自动连接、错误、取消、重试、回放、批量通知、HITL resume、前端工具（执行/审批/渲染/重试）、中间件 |
| core/utils.test.ts | 13 | 流式 JSON 解析 10 个用例、JSON Patch |
| protocol-agui | 14 | SSE 解析、翻译映射、chunk 展开、中断/UI、序列化、HTTP 端到端（含 resume）、重试、取消、错误事件、其它传输 |
| experience | 16 | 各 Experience、记忆化、表单、Composer、Markdown |
| react / vue / web-components | 8 / 5 / 7 | hooks、组件渲染、审批、表单提交、Composer、自定义组件、vdom |
| devtools | 5 | 时间线格式、增量合并、会话树、录制/导出/回放、面板挂载 |

## 4. DevTools

### 4.1 记录器 `createDevtools(agent, options)`

```ts
const dt = createDevtools(agent)
dt.events      // [{ index, event, state, prevState, receivedAt }]
dt.commands    // [{ command, at, afterEventIndex }]
dt.diff(i)     // 第 i 个事件造成的变化，JSON Patch 格式
dt.replayer()  // 基于记录的事件创建回放器
dt.jumpTo(i)   // 把第 i 个事件后的状态恢复到正在运行的 agent（时间回溯，界面随之变化）
dt.exportSession() / importSession(json)
```

- 因为状态是不可变的，每条记录直接保存 `state` 和 `prevState` 的**引用**，没有任何复制成本。
- `diff` 用 `createPatch` 比较前后状态，比较前抹掉 `version` 和 `updatedAt` 这类每次都变的字段，结果只保留有意义的变化。
- 命令记录 `afterEventIndex`，时间线可以把命令插在正确的位置显示。

**Redux DevTools 桥接**：检测到浏览器安装了 Redux DevTools 扩展时自动连接，每个事件和命令（以 `⇢` 前缀）都作为 action 发送；在扩展里点击跳转到某个 action，会通过 `agent.restore` 恢复对应状态。

### 4.2 时间线（`timeline.ts`）

```ts
formatTimeline(events)
```

输出 spec §22 中的格式：

```
14:21:01 RUN_STARTED

14:21:03 TOOL_CALL_STARTED
          └── search
```

`buildTimeline` 会把**连续的、同一目标的**增量事件（`MESSAGE_CONTENT` / `TOOL_CALL_ARGS` / `REASONING_CONTENT`）合并成一条，显示 `×N` 和拼接后的内容摘要。否则一条回复几百个 token 会把时间线完全淹没。

`summarizeEvent` 为每种事件生成一行摘要（工具名、错误信息、中断类型和问题、角色和消息预览等）。

`buildStateTree` / `formatStateTree` 生成 spec §22 的 Session → Run → Message / Tool Call / Activity / Interrupt 树（子 run 嵌套在父 run 下）。

### 4.3 浮动面板 `mountDevtoolsPanel(agent)`

页面左下角一个 “AGX” 按钮，点开后有四个标签页：

| 标签 | 内容 |
|---|---|
| Timeline | 事件和命令的时间线；点击某条显示事件详情和它造成的状态 diff |
| State | 当前状态的语法高亮 JSON |
| Tree | Session 树 |
| Replay | 拖动滑块查看任意时刻的状态树；“Apply” 把该时刻状态应用到真实界面；“Live” 回到实时 |

还有清空日志和导出会话（下载 JSON）按钮。

实现要点：

- 用 **Shadow DOM** 隔离：面板样式不受宿主页面影响，也不污染宿主页面。
- 纯 DOM API 构建，JSON 高亮也是用正则切分后逐个创建 `<span>`，不使用 innerHTML。
- 更新节流到 100ms 一次；面板关闭时不渲染；Replay 标签页不自动刷新（避免拖动滑块时被打断）。

下一篇：[10 · 基础算法](10-algorithms.md)
