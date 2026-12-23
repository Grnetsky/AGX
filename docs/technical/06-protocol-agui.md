# 06 · AG-UI 协议适配

源码：`protocol-agui/src/{types,translator,serializer,sse,adapter}.ts`

这个包把 AG-UI 1.x 协议接入 AGX，零运行时依赖。协议类型是本地声明的（`types.ts`），依据 `@ag-ui/core` 1.0.5 的 zod schema 编写，并且是“宽松”的：允许未知字段，以兼容更新的服务端。

```
          RunRequest (AGX)                     AG-UI 事件流
Agent ───────────────► serializer ──► HTTP POST ──► 服务端
  ▲                                                   │
  │  AGX 事件                                          │ text/event-stream
  └──── translator ◄── JSON.parse ◄── SSE 解析器 ◄─────┘
```

## 1. 请求：AGX → RunAgentInput

`serializer.ts:buildRunAgentInput(request, options)`

```ts
{
  threadId, runId, parentRunId?, protocolVersion: '1.0',
  state: sharedState,
  messages: toAGUIMessages(request.messages, request.toolCalls),
  tools: [{ name, description, parameters }],   // 前端工具
  context: [{ description, value }],
  forwardedProps?, resume?
}
```

### 1.1 消息转换 `toAGUIMessages`

| AGX | AG-UI |
|---|---|
| user 消息，只有文本 | `{ role:'user', content: string }` |
| user 消息，含图片/文件 | `content: ContentPart[]`：图片 `data:` URL 拆成 `{source:{type:'data', mimeType, value}}`，文件转成 `document` 分片 |
| assistant 消息 | 文本合并为 `content`；`tool-call` 分片 → `toolCalls: [{id, type:'function', function:{name, arguments}}]` |
| 既无文本又无工具调用的 assistant 消息（例如只有推理） | **跳过** |
| tool 消息 | `{ role:'tool', toolCallId, content, error? }` |
| system 消息 | `{ role:'system' }` |

**合成 tool 消息**：大多数 LLM API 要求每个工具调用都必须有对应的结果消息，否则直接报错。如果前端工具出错或被取消、却没有 tool 消息，序列化器会紧跟在 assistant 消息后插入一条合成消息：`{ id: '<callId>_synthetic', content: '{"error":…,"status":"cancelled"}' }`。

**data 分片**：用户消息中的 `data` 分片只有在**没有文本分片**时才序列化。生成式 UI 提交会同时产生文本和 data，如果两者都发送，Agent 会看到同一份数据两遍——这是端到端测试中发现并修复的 bug，有测试 “omits data parts when a text rendition exists” 覆盖。

### 1.2 resume 策略

不同的后端恢复中断的方式不同，`resumeStrategy` 选项控制如何编码：

| 策略 | 编码方式 | 对应后端 |
|---|---|---|
| `'agui'` | `resume: [{ interruptId, status:'resolved', payload: result }]` | AG-UI 1.x 标准 |
| `'langgraph'` | `forwardedProps.command = { resume: result }` | LangGraph AG-UI 集成 |
| `'both'`（默认） | 两者都发 | 不确定时最兼容 |

`transformInput` 选项可以在发送前做最后修改（例如加认证字段）。

## 2. 响应：AG-UI 事件 → AGX 事件

`translator.ts:AGUITranslator`。**每个 run 一个实例**，因为翻译是有状态的。

### 2.1 映射表

| AG-UI 事件 | AGX 事件 |
|---|---|
| `RUN_STARTED` | `RUN_STARTED`（runId 映射，见 2.2） |
| `RUN_FINISHED` | 若 `outcome.type==='interrupt'`：每个中断 → `INTERRUPT_REQUESTED`，然后 `RUN_FINISHED`；若 `'cancelled'` → `RUN_CANCELLED`；`usage` 带入 payload |
| `RUN_ERROR` | `RUN_ERROR`（`source:'agent'`，`recoverable:true`） |
| `STEP_STARTED/FINISHED` | 同名，`stepName → name` |
| `TEXT_MESSAGE_START/CONTENT/END` | `MESSAGE_STARTED/CONTENT/END`，`developer` 角色映射为 `system` |
| `TEXT_MESSAGE_CHUNK` | 展开为 START/CONTENT/END（见 2.3） |
| `REASONING_MESSAGE_START/CONTENT/END` | `REASONING_STARTED/CONTENT/END` |
| `REASONING_MESSAGE_CHUNK` | 展开 |
| `REASONING_START` / `REASONING_END` | 外层包装：START 忽略，END 关闭所有未关闭的推理块 |
| `THINKING_*`（旧版协议） | 映射为推理事件 |
| `TOOL_CALL_START/ARGS/END` | `TOOL_CALL_STARTED/ARGS/END`，`toolCallName → name`，`parentMessageId → messageId` |
| `TOOL_CALL_CHUNK` | 展开 |
| `TOOL_CALL_RESULT` | `TOOL_CALL_RESULT`，内容分片拼成文本 |
| `STATE_SNAPSHOT` / `STATE_DELTA` | 同名 |
| `MESSAGES_SNAPSHOT` | `MESSAGES_SNAPSHOT`；`role:'activity'` 消息变成活动事件，`role:'reasoning'` 消息变成推理分片 |
| `ACTIVITY_SNAPSHOT` | 首次 → `ACTIVITY_STARTED`；之后 → `ACTIVITY_UPDATED(replace)`；`content.status` 是 completed/done/error/failed 时追加 `ACTIVITY_END` |
| `ACTIVITY_DELTA` | `ACTIVITY_UPDATED(patch)`，未知活动先补 START |
| `SUBAGENT_STARTED/FINISHED/ERROR` | `type:'subagent'` 的活动 |
| `CUSTOM` | 见 2.4 |
| `RAW`、`REASONING_ENCRYPTED_VALUE`、未知事件 | `RAW`（保留在日志中供调试，reducer 忽略） |

所有输出事件统一补上 `timestamp`（优先用协议事件自带的）、`source:'agent'`、`runId`。

### 2.2 runId 映射

AGX 契约要求事件使用客户端生成的 runId，但 AG-UI 服务端可能返回自己生成的 id。`mapRunId` 规则：**第一个见到的服务端 runId 映射为客户端 runId**，之后出现的其它 id（嵌套 run）保持原样。端到端测试中服务端返回 `srv1`，状态里只有客户端的 run。

### 2.3 CHUNK 事件的展开

AG-UI 允许用 `*_CHUNK` 简写：不需要显式的 START/END。翻译器记录当前打开的分片（`openTextChunk` / `openToolChunk` / `openReasoningChunk`）：

- 收到 chunk：如果 id 与当前打开的不同，先关闭旧的；没有打开的则补发 START；然后发 CONTENT；
- 收到**其它类型**的任何事件：先关闭所有打开的 chunk（`translate()` 开头的 `closeChunks(except)`）；
- 流结束时：`finish()` 关闭剩余的。

所以 `TEXT_MESSAGE_CHUNK, TEXT_MESSAGE_CHUNK, TOOL_CALL_CHUNK` 会得到完整的 `MESSAGE_STARTED, CONTENT, CONTENT, MESSAGE_END, TOOL_CALL_STARTED, ARGS…`。

### 2.4 CUSTOM 事件：中断与生成式 UI

AG-UI 没有标准的生成式 UI 事件，各后端的中断格式也不统一，因此按事件名识别：

```ts
interruptEventNames 默认 ['on_interrupt', 'interrupt', 'agx.interrupt']
uiEventNames        默认 ['agx.ui', 'generative_ui', 'render_ui', 'ui']
customEvents?: (name, value, event) => AGXEventInit[] | undefined   // 最高优先级
```

识别为中断/UI 时会同时保留原始 `CUSTOM` 事件。

`interruptFromCustomValue` 尽量兼容各种形状：

- 字符串值（可能是 JSON 字符串，会先尝试解析）；
- LangGraph 的 `{ value: [...] }` 包装（取第一项并与外层合并）；
- 消息字段依次尝试 `message / question / prompt / description`；
- 类型推断：有 `type` 用 `type`；有 `reason` 用 `interruptTypeFromReason`（`approv|confirm|permission` → approval，`form` → form，`choice|select` → choice，`input|question` 或有 schema → input）；否则有 `question/prompt/schema` → `input`，都没有 → `approval`。

最后这条规则是测试中发现的 bug：最初 `{ question: 'Your name?' }` 被错误识别为审批。

## 3. SSE 解析

`sse.ts:SSEParser` 按 WHATWG 规范实现，详细算法见 [10 篇](10-algorithms.md#3-sse-解析器)。`readSSE(stream, signal)` 把 `ReadableStream<Uint8Array>` 变成异步迭代器，abort 时 cancel reader。

## 4. 适配器

### 4.1 AGUIBaseAdapter：公共编排

```ts
async run(request) {
  const controller = new AbortController(); controllers.set(runId, controller)
  const translator = new AGUITranslator({ runId, ... })
  try {
    let body = buildRunAgentInput(request, options)
    body = await transformInput?.(body, request) ?? body
    for await (const ev of this.stream(body, controller.signal)) {   // 子类只实现 stream()
      if (controller.signal.aborted) break
      onRawEvent?.(ev)
      emitAll(translator.translate(ev))
    }
    emitAll(translator.finish())
  } catch (e) { emitAll(translator.finish()); throw e }   // 出错也要关闭打开的 chunk
  finally { controllers.delete(runId) }
}
```

`send({type:'cancel', runId})` 就是 `controllers.get(runId).abort()`。

### 4.2 三种传输

| 类 | 传输 | 用途 |
|---|---|---|
| `AGUIAdapter` | HTTP POST + SSE | 标准 AG-UI 服务端 |
| `AGUIStreamAdapter` | 任意 `AsyncIterable<AGUIEvent>` | WebSocket、Worker、浏览器内运行的 Agent、测试 |
| `AGUIClientAdapter` | `@ag-ui/client` 的 `agent.run(input)` Observable | 复用官方客户端 |

playground 默认用 `AGUIStreamAdapter` 直接在浏览器里运行与 Node 服务端完全相同的演示 Agent。

`observableToAsyncIterable` 把 Observable 转成异步迭代器：内部用队列缓冲 `next`，用一个“唤醒函数”在新值到达时 resolve 等待中的 `next()`；abort 时取消订阅。

### 4.3 AGUIAdapter 的 HTTP 细节

**请求**：`POST url`，`Content-Type: application/json`，`Accept: text/event-stream`。`headers` 可以是函数（每次请求重新获取，适合会过期的 token）。

**重试**（`retry: { attempts, delay, backoff }`）：

- 只在**流开始之前**重试（拿到 200 响应后不再重试，避免重复执行 Agent）；
- 可重试：网络错误、5xx、429、超时；
- 不可重试：其它 4xx，立即失败，错误 `recoverable:false`（UI 不显示重试按钮）；
- 指数退避：`delay * backoff^(attempt-1)`，等待期间可被取消。

**超时**（`timeout`）：只限制“等到响应头”的时间，不限制流的总时长（Agent 可能运行很久）。实现上为每次尝试单独创建 AbortController，同时监听外部 signal。

**响应格式自适应**：

| Content-Type | 处理 |
|---|---|
| `text/event-stream`（默认） | SSE；忽略 `[DONE]`；如果 JSON 里没有 `type` 字段，使用 SSE 的 `event:` 名 |
| `application/x-ndjson` / `jsonl` | 逐行 JSON |
| `application/json` | 非流式：事件数组或 `{ events: [...] }` |

**错误事件不中断流**：某一行 JSON 解析失败时发出一个 `PARSE_ERROR`（`source:'protocol'`）错误事件，然后继续处理后面的事件。测试 “reports malformed events without failing the run” 验证了 run 仍然正常完成。

**健康检查**：设置 `healthCheckUrl` 后 `connect()` 会先 GET 它，失败则连接失败。不设置时 `connect()` 立即成功（HTTP 是无连接的）。

下一篇：[07 · Experience 层](07-experience-layer.md)
