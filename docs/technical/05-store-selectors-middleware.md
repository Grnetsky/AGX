# 05 · Store、Selector 与 Middleware

源码：`core/src/store.ts`、`core/src/selectors.ts`、`core/src/middleware.ts`、`core/src/middlewares.ts`、`core/src/utils/emitter.ts`

## 1. Store

AGX 没有依赖 Redux / Zustand，自己实现了一个约 80 行的 Store（spec §20）：

```ts
interface Store<S> {
  getState(): S
  setState(next: S): void
  subscribe(listener: (state, prevState) => void): () => void
  flush(): void
}
```

### 1.1 通知调度（NotifyScheduler）

流式输出时，一个 token 一个事件，每秒可能有几十到上百次状态变化。如果每次都通知 UI，渲染成本会很高。`createStore(initial, scheduler)` 支持三种调度：

| scheduler | 行为 | 适用 |
|---|---|---|
| `'sync'`（默认） | 每次 `setState` 立即通知 | 测试、需要确定性的场景 |
| `'microtask'` | 同一个微任务内的多次变化合并成一次通知 | 一般应用 |
| `fn => requestAnimationFrame(fn)` | 每帧最多通知一次 | 流式聊天界面（playground 用的就是它） |

实现要点：

```ts
let state, lastNotified, scheduled = false
setState(next) {
  if (Object.is(next, state)) return
  state = next
  scheduler === 'sync' ? flush() : (scheduled || (scheduled = true, schedule(flush)))
}
flush() {
  scheduled = false
  if (Object.is(state, lastNotified)) return
  const prev = lastNotified; lastNotified = state
  listeners.emit(state, prev)     // prev 是“上次通知时的状态”，不是“上一个事件前的状态”
}
```

注意 `getState()` 永远返回最新状态，只有**通知**被合并了。所以批量模式下，命令处理和副作用依然读到的是实时状态。监听者拿到的 `prev` 是上一次通知时的状态，比较差异时是正确的。

### 1.2 Emitter

`utils/emitter.ts` 是所有监听者管理的基础。两个细节：

- `on()` 时复制数组（copy-on-write），所以在 emit 过程中添加的监听者不会在本轮被调用；
- emit 时检查监听者是否仍在当前列表，所以在 emit 过程中被移除的监听者会被跳过。

这两点避免了“回调里订阅/取消订阅导致的奇怪行为”，在 React 的 StrictMode 双重挂载下尤其重要。

### 1.3 subscribeSelector

```ts
subscribeSelector(store, selector, listener, equals = Object.is)
```

只在 `selector(state)` 的结果变化时回调。`agent.select(...)` 基于它。

## 2. Selector 与记忆化

渲染层非常依赖**引用稳定**：React 的 `useSyncExternalStore` 要求快照在状态未变时返回同一个引用，否则会无限重渲染；Vue 的 `shallowRef` 也是按引用判断。

### 2.1 列表 selector

`selectMessages`、`selectToolCalls` 等由 `listSelector(coll)` 生成，有三层缓存：

```ts
(state) => {
  // ① 快路径：order 和字典都没变 → 返回上次结果
  if (order === lastOrder && record === lastRecord) return lastResult
  // ② WeakMap 缓存：以 order 数组为 key，处理多个 state 交替查询的情况
  // ③ 重新计算后，如果每个元素引用都和上次相同 → 仍返回上次数组
  const result = order.map(id => record[id])
  return sameElements(result, lastResult) ? lastResult : result
}
```

第 ③ 层的意义：`SESSION_RESTORED` 之类的事件可能重建 `order` 数组但内容不变，这时组件也不应该重渲染。

### 2.2 过滤 selector

```ts
createFilteredSelector(baseSelector, predicate)
```

输入数组引用不变 → 直接返回上次结果；输入变了但过滤结果逐项相同 → 也返回上次结果。`selectPendingInterrupts`、`selectVisibleMessages` 都是这样构建的。

`selectVisibleMessages(state, options)` 按选项组合（`includeTool` / `includeSystem` / `includeHidden`）各自缓存一个 selector 实例，默认隐藏 tool 消息、system 消息和 `metadata.hidden` 的消息。

### 2.3 其它 selector

| selector | 说明 |
|---|---|
| `selectActiveRun` / `selectLastRun` | 当前 run / 最后一个 run |
| `selectToolCallsForMessage` | 按消息内的引用顺序取工具调用 |
| `selectInterruptForToolCall` / `selectUIForToolCall` / `selectUIForInterrupt` | 关联查询 |
| `getMessageText` / `getMessageReasoning` | 拼接文本分片 / 取推理分片 |
| `buildSessionTree` | 用 `parentRunId` 把 run 组装成树，附带各自的消息、工具调用等；不属于任何 run 的消息放进 `orphanMessages` |

## 3. Middleware

### 3.1 协议

```ts
interface AgentMiddleware {
  name?
  setup?(api): void | (() => void)                       // 安装时调用，可返回清理函数
  onEvent?(event, next, api): void                       // 洋葱模型
  onCommand?(command, next, api): void | Promise<void>   // 洋葱模型
  onStateChange?(state, prev, event, api): void          // 状态变化后通知
  onError?(error, api): void
  teardown?(): void
}
// api: { getState, dispatch, receive, getEventLog }
```

也可以传工厂函数 `(api) => middleware`。

### 3.2 洋葱模型的组合

```ts
function composeEventChain(middleware, api, final) {
  return middleware.reduceRight((next, mw) =>
    mw.onEvent ? (event) => mw.onEvent(event, next, api) : next,
  final)   // final = agent.applyEvent
}
```

对 `[A, B]` 组合得到 `A.onEvent(e, (e) => B.onEvent(e, applyEvent))`。每个中间件可以：

- 原样调用 `next(event)`：透传；
- `next(修改后的 event)`：改写；
- 不调用 `next`：吞掉事件（不进 reducer，也不进事件日志）；
- 在 `next` 之前/之后做事：例如日志中间件在 `next` 之后打印，能拿到新状态。

命令链结构完全相同，只是异步的。

`use(mw)` / 卸载时会重建整条链（`rebuildChains`）。中间件很少变化，重建的成本可以忽略，换来的是每次事件处理时没有额外的数组遍历开销。

### 3.3 内置中间件

**`loggingMiddleware({ logger, collapseDeltas, filter, logCommands, logState })`**

默认跳过 `MESSAGE_CONTENT`、`TOOL_CALL_ARGS`、`REASONING_CONTENT` 这些高频增量事件，避免刷屏。`logState` 开启时用 `console.groupCollapsed` 同时打印事件和状态。

**`persistenceMiddleware({ storage, key, debounce, serialize, deserialize, version })`**

- `storage` 是注入的接口（`getItem` / `setItem`，可以是同步或异步），所以 `localStorage`、`AsyncStorage`（React Native）、IndexedDB 封装都能用，core 本身不依赖浏览器 API。
- `setup` 时读取并恢复：恢复前经过 `sanitizeRestoredState`——页面刷新后不可能还有正在流式输出的消息，所以 running 的 run → cancelled，streaming 的消息 → 用户消息 completed / 其它 cancelled，执行中的工具和活动 → cancelled，连接状态重置。
- 写入有防抖（默认 300ms），保存时清空 `errors`。
- 存储格式 `{ v: version, state }`：版本号不一致时忽略旧数据，方便以后升级数据结构。

**`metricsMiddleware({ onMetric })`**

在 `onStateChange` 中计算指标：

| 指标 | 计算 |
|---|---|
| `run.time_to_first_token` | RUN_STARTED 到第一个内容/推理/工具事件的时间 |
| `run.duration` | 到 FINISHED / ERROR / CANCELLED 的时间，附带最终状态 |
| `message.chars` | MESSAGE_END 时文本长度 |
| `tool.duration` | 比较前后状态，检测 `finishedAt` 从无到有的工具调用 |
| `interrupt.wait` | 中断从创建到被解决的等待时间 |
| `error` / `command` | 错误和命令计数 |

时间全部来自事件时间戳，所以对回放的事件日志计算指标也是准确的。

**`errorReportingMiddleware({ report, onlyFatal })`**：把错误转发给 Sentry 等。

**`eventTransformMiddleware(fn)`**：`fn` 返回新事件或 `null`（丢弃）。适合做协议兼容补丁。

### 3.4 错误隔离

- `onEvent` 链中抛出的异常会被 `receive` 的 try/catch 捕获，转为 `MIDDLEWARE_ERROR`，后续事件继续处理；
- `onStateChange` 的异常单独捕获，只打日志，不影响其它中间件；
- `onError` 的异常被忽略（防止“报告错误时又出错”的循环）。

下一篇：[06 · AG-UI 协议适配](06-protocol-agui.md)
