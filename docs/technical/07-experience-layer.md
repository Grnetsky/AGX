# 07 · Experience 层

源码：`experience/src/*`

## 1. 为什么需要这一层

只有状态是不够的。以一张工具卡片为例，UI 需要知道：

- 现在显示什么状态文字？（“运行中” / “等待确认” / “失败”）
- 能不能批准？能不能取消？能不能重试？
- 按钮是什么文案、什么颜色、点了做什么？
- 参数还在流式传输吗？用了多久？

这些判断如果写在组件里，React、Vue、Web Components 就要各写一遍，而且很容易写得不一致。Experience 层把它们统一成**与框架无关的模型**（spec §10），渲染器只负责“把模型画出来”。

```
ToolCallState + InterruptState + RunState ──► ToolExperience
{ status:'interrupted', ... }                 { statusLabel:'等待确认', canApprove:true,
                                                actions:[{type:'reject', label:'拒绝', intent:'danger', run()},
                                                         {type:'approve', label:'允许', intent:'primary', run()}] }
```

## 2. 核心模式：ExperienceDefinition

`base.ts`

```ts
interface ExperienceDefinition<P, T, I extends readonly unknown[]> {
  name: string
  inputs(state: AgentState, params: P): I               // 取出依赖的数据（元组）
  build(inputs: I, params: P, dispatch, state): T       // 由依赖构造模型
}
```

把“取依赖”和“构造”拆成两步，是为了**记忆化**：

```ts
function createExperienceSelector(def, params, dispatch) {
  let lastInputs, last
  return (state) => {
    const inputs = def.inputs(state, params)
    if (lastInputs && shallowEqual(lastInputs, inputs)) return last   // 依赖没变 → 同一个对象
    lastInputs = inputs
    return last = def.build(inputs, params, dispatch, state)
  }
}
```

`inputs` 返回的元组里放的是状态中的**实体引用**。由于 reducer 的结构共享，实体没变时引用就不变，对元组逐项 `Object.is` 比较就能精确判断“这个 Experience 是否需要更新”。

例如 `toolExperience.inputs` 返回 `[toolCall, interrupt, ui, runStatus]`。当另一条消息在流式输出时，这四项引用都不变，工具卡片的 Experience 对象也不变，组件不会重渲染。测试 “is memoised: same snapshot when unrelated state changes” 验证了这一点。

> 注意：`inputs` 里不要创建新对象/数组，否则每次都“变了”。需要列表时用 core 中带记忆化的 selector（如 `selectPendingInterrupts`）。

### 2.1 三种使用方式

```ts
// 一次性计算（无缓存）
computeExperience(toolExperience, state, { toolCallId }, dispatch)

// 带缓存的 selector（自己管理订阅时用）
const select = createExperienceSelector(toolExperience, { toolCallId }, dispatch)

// 可订阅的 store（渲染器用这个）
const store = createExperience(agent, toolExperience, { toolCallId })
store.getSnapshot()      // 引用稳定，可直接给 useSyncExternalStore
store.subscribe(fn)      // 只在快照变化时回调
store.destroy()
```

`createExperience` 是懒订阅的：有监听者时才订阅 agent，最后一个监听者离开后取消订阅；无人订阅时 `getSnapshot()` 会现算一次。

每个 Experience 还导出了便捷工厂，例如 spec §11 中的：

```ts
const toolExperience = createToolExperience({ agent, toolCallId: 'tool_123' })
```

### 2.2 Action

```ts
interface ExperienceAction<T extends string> {
  type: T; label: string; intent: 'primary'|'danger'|'default'
  command: AGXCommand; disabled?: boolean
  run(): Promise<void>      // = dispatch(command)
}
```

动作同时携带 `command`（数据，可序列化、可测试）和 `run`（便捷调用）。渲染器只需要把 `actions` 渲染成按钮列表，不需要知道每个按钮背后是什么命令。

## 3. 各个 Experience

### 3.1 ToolExperience（`tool.ts`）

| 字段 | 推导规则 |
|---|---|
| `title` | `humanize(name)`：`search_web` → `Search web`，`getWeather` → `Get weather` |
| `isStreamingArgs` | `status === 'pending' && argsCompletedAt === undefined` |
| `canApprove` / `canReject` | 工具 `interrupted`、或 `approval === 'pending'`、或有待处理的关联中断 |
| `canCancel` | pending / running / interrupted |
| `canRetry` | error 或 cancelled，所属 run **不在运行**，且不是被用户拒绝的 |
| `actions` | 等待审批：[拒绝, 批准]；可取消且不在审批中：[取消]；可重试：[重试] |
| `duration` | `finishedAt - startedAt`（进行中时为 undefined，渲染器自己用计时器显示实时时长） |
| `ui` / `interrupt` | 关联的生成式 UI 和中断 |

“run 在运行时不能重试”：远端工具的重试是重跑整个 run，如果 run 还在进行，重试会和当前输出冲突。

### 3.2 MessageExperience 与 MessageListExperience（`message.ts`）

`messageParts(content)` 把内容分片转成渲染用的 `MessagePart[]`，每个 part 带稳定的 `key`（工具调用用 `tool-${id}`，而不是数组下标），保证列表协调时节点不错位。推理分片额外计算：

- `label`：流式中为“思考中…”，结束后为“已思考 N 秒”（至少 1 秒）；
- `durationMs`：`finishedAt - startedAt`。

`MessageExperience`：

| 字段 | 规则 |
|---|---|
| `isPendingContent` | streaming 但还没有任何可见分片 → 显示打字指示器 |
| `isLatest` | 是最后一条可见消息且是助手消息（跳过 tool 消息和隐藏消息） |
| `canRetry` | 最新的助手消息，且所属 run 已结束 |
| `canCancel` | 正在流式输出且 run 在运行 |

`MessageListExperience` 的 `showTypingIndicator`：状态为 running、且当前 run 里还**没有任何有内容的助手消息**时为 true——即“已发出请求、还没收到第一个 token”的那段时间。

### 3.3 InterruptExperience（`interrupt.ts`）

- `title`：有 title 用 title；approval 类型用本地化的“Agent 请求执行操作”；否则 `humanize(type)`。
- `fields`：有 schema 时用 `normalizeFormSchema` 转成表单字段。
- 有表单时，`submit` 动作从按钮列表中移除（由表单自己的提交按钮负责），`cancel` 动作变成 `INTERRUPT_CANCEL`。
- 便捷方法：`approve()` / `reject()` / `submit(value)` / `resolve(result)` / `cancel()`。

`pendingInterruptsExperience` 列出所有待处理中断。渲染器的 `<AgentInterrupts>` 只显示**没有关联工具调用**的中断——有关联的会直接显示在工具卡片里，避免重复。

### 3.4 ActivityExperience（`activity.ts`）

活动的 `content` 是自由结构。`extractItems` 尝试识别常见的列表字段：`items / steps / tasks / todos / results / sources`，每项可以是字符串或对象，标题从 `title / name / content / label / url` 中取，状态从 `status / done / completed` 中取。`message` 从 `message / text / description / query` 中取。`progressPercent` 被限制在 0–100。

### 3.5 TaskExperience 与 ProgressExperience（`task.ts`）

任务列表有两个来源，优先级：

1. run 中 `type` 为 `plan / tasks / todo / todos / task / checklist` 的**最新**活动 → 从中提取条目；
2. 否则用 run 的 `steps`（`STEP_STARTED/FINISHED`）。

状态词被规范化：`done/complete/success/finished` → completed，`in_progress/active/working` → running，`failed/failure` → error。

`ProgressExperience` 为整体进度条选数据源：有带 `progress` 的进行中活动就用它（显示活动标题）；否则用任务完成比例；都没有就是不确定进度（`isIndeterminate`）。

### 3.6 AgentExperience 与 ErrorExperience（`agent.ts`）

`AgentExperience` 汇总整体状态：`statusLabel`（本地化）、`isBusy`、待处理中断数、`canCancel`、`canRetry`（最后一个 run 出错且错误可恢复）、以及停止/重试/新会话三个动作。

`ErrorExperience` 给每个错误附加 `canRetry`（可恢复 + 关联 run 处于 error）、`dismiss()`、`retry()`（先关闭错误再重试 run）。

### 3.7 GenerativeUIExperience（`generative-ui.ts`）

从 `props` 中约定读取 `title`、`description`（或 `message`）、`submitLabel`；有 schema 时生成 `fields`。渲染器根据 `type` 查找自定义组件，找不到且有 fields 就渲染通用表单，否则把 props 显示为 JSON。

## 4. 控制器：有本地状态的 Experience

Composer 和表单有 UI 本地状态（草稿文本、字段值），不属于 AgentState。它们用 `Observable` 实现成独立的控制器，同样与框架无关。

### 4.1 Composer（`composer.ts`）

```ts
const c = createComposer({ agent, allowSendWhileRunning?, allowSendWhileWaiting?, placeholder?, maxLength?, transform? })
c.getSnapshot()   // { value, attachments, status, canSubmit, canStop, disabled, placeholder, submitLabel, stopLabel }
c.setValue / addAttachment / removeAttachment / clear / submit / stop / handleKeyDown
```

- `canSubmit`：有内容（非空白文本或附件）、没有被阻塞、不在连接中。默认 running 和 waiting 时阻塞——等待审批时继续发消息通常会造成混乱。
- `placeholder` 随状态变化：“Agent 正在执行…” / “Agent 正在等待你在上方确认”。
- 只在 agent 的 `status` 变化时重新计算，并且逐字段比较，真的变了才通知。
- `submit()`：图片附件 → `image` 分片，其它 → `file` 分片；先清空草稿再 dispatch（不 await），所以输入框立即清空。

**`handleKeyDown` 与输入法**：中文/日文输入法组字时按回车是“确认候选词”，不应发送消息。判断条件：`e.isComposing` 为 true，或 `keyCode === 229`（部分浏览器在组字时不设 isComposing，但 keyCode 固定是 229）。Shift+Enter 换行。

`fileToAttachment(file)` 把浏览器 File 读成 base64，按 32KB 分块转换，避免大文件时 `String.fromCharCode(...bytes)` 参数过多导致栈溢出。

### 4.2 表单（`form.ts`）

**Schema 规范化** `normalizeFormSchema` 支持四种写法，都转成统一的 `FormField[]`：

```ts
// 简写（spec §17 的写法）
{ name: 'string', age: 'number', bio: 'text?', role: ['admin', 'user'] }
// JSON Schema
{ type:'object', required:['email'], properties:{ email:{ type:'string', format:'email' } } }
// 字段数组
[{ name:'email', type:'email', required:true }]
// 包装
{ fields: [...] }
```

JSON Schema 的映射：`enum` / `oneOf[const]` → select；`array` + `items.enum` → multiselect；`integer`/`number`/`boolean` 对应类型；`object`/`array` → json 文本框；`format` 为 date / date-time / email / uri / password 的对应输入类型；`maxLength > 200` 或 `x-widget: textarea` → 多行文本。`title` 作为标签（没有就 `humanize(name)`），`minimum/maximum/minLength/maxLength/pattern/default/readOnly/examples` 都会保留。

**值的处理分三步**：

1. 原始值：DOM 输入框给的都是字符串；
2. `coerceFormValues`：转成类型化的值——数字字段 `'36'` → `36`、integer 取整、boolean 识别 `'on'/'true'`、json 字段解析、select 匹配回选项的原始值类型（数字选项不会变成字符串）；空的可选字段直接省略；
3. `validateForm`：必填、数字范围、长度、正则、email/url 格式、JSON 合法性。错误文案来自 i18n。

**控制器** `createFormController(schema, { initialValues, onChange })`：只显示**已触碰过**或**已尝试提交**的字段的错误（不会一打开表单就满屏红字），`submit()` 返回 `{ ok:true, value }`（类型化后的值）或 `{ ok:false, errors }`。

## 5. 国际化（`labels.ts`）

所有用户可见文案集中在 `ExperienceLabels` 中，内置 `en` 和 `zhCN`：

```ts
setExperienceLabels(zhCN)
setExperienceLabels({ actions: { approve: '同意' } })   // 部分覆盖，深合并到 en 上
```

`formatLabel('已思考 {seconds} 秒', { seconds: 3 })` 做简单插值。文案在 `build` 时读取，所以切换语言后，新计算出的 Experience 就会使用新文案。

## 6. 组件注册表（`registry.ts`）

```ts
const r = createComponentRegistry<C>({ form: Form, 'chart.*': Chart }, Fallback)
r.resolve('chart.bar')   // → Chart（通配符匹配）
```

泛型 `C` 可以是 React 组件、Vue 组件、自定义元素工厂——注册表本身与框架无关。

## 7. 安全 Markdown（`markdown.ts`）

把 Markdown 解析成纯数据 AST，渲染器再把 AST 转成元素，全程不使用 innerHTML。算法和安全性分析见 [10 篇](10-algorithms.md#4-安全-markdown)。

下一篇：[08 · 渲染器](08-renderers.md)
