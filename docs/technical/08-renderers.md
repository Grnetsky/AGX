# 08 · 渲染器

源码：`react/src/*`、`vue/src/*`、`web-components/src/*`、`theme/agx.css`

三个渲染器遵循同一个约定：

1. **只消费 Experience**，不直接解读 AgentState 的业务含义；
2. 输出**相同的 DOM 结构和 `agx-*` 类名**（同一个 `@agx-js/theme` 样式表适用于三者）；
3. 支持按工具名 / UI 类型**替换组件**。

## 1. 统一的 DOM 约定

```html
<div class="agx-message" data-role="assistant" data-status="streaming">
  <div class="agx-message__body">
    <details class="agx-reasoning" data-streaming="false">…</details>
    <div class="agx-message__text"><p>…</p></div>
    <div class="agx-tool-call" data-status="interrupted" data-tool="delete_file">
      <div class="agx-tool-call__header">…<span class="agx-badge" data-status="interrupted">等待确认</span></div>
      <div class="agx-tool-call__body">…</div>
    </div>
  </div>
  <div class="agx-message__actions"><button class="agx-button agx-button--sm" data-action="retry">重试</button></div>
</div>
```

- 状态通过 `data-status` / `data-role` / `data-type` 表达，CSS 用属性选择器设置样式，不需要组件拼接类名。
- 按钮带 `data-action`，方便测试和自动化（三个渲染器的测试都用它）。
- 可访问性：消息列表 `role="log" aria-live="polite" aria-busy`，状态 `role="status"`，错误 `role="alert"`，中断 `role="dialog"`，进度条 `role="progressbar"` 带 `aria-valuenow`，表单字段 `aria-invalid`。

## 2. React（`@agx-js/react`）

### 2.1 Context

```tsx
<AgentProvider agent={agent} components={{ tools: {...}, ui: {...}, Message?, Text? }}>
```

`useAgent()` 在 Provider 外调用会抛出明确的错误信息。

### 2.2 useAgentState：订阅任意状态切片

基于 `useSyncExternalStore`，这是 React 18+ 订阅外部 store 的标准方式，支持并发渲染且不会出现“撕裂”（同一次渲染中不同组件读到不同版本的状态）。

```ts
function useAgentState(selector, equals = Object.is) {
  const cache = useRef<{ agent, sel, state, value }>()
  const getSnapshot = useCallback(() => {
    const state = agent.getState()
    const c = cache.current
    if (c && c.agent === agent && c.sel === selectorRef.current && c.state === state) return c.value
    const next = selectorRef.current(state)
    if (c && c.agent === agent && equals(c.value, next)) { cache.current = {…, value: c.value}; return c.value }
    cache.current = { agent, sel, state, value: next }
    return next
  }, [agent])
  const subscribe = useCallback(cb => agent.subscribe(cb), [agent])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
```

细节：

- `getSnapshot` 必须在状态未变时返回同一个引用，否则 React 会报“getSnapshot should be cached”并无限循环。所以缓存键包含 `state` 引用。
- 传入 `equals`（如 `shallowEqual`）后，内联创建新对象的 selector 也是安全的：值“相等”时返回旧引用。
- 缓存键同时包含 selector 引用，selector 变化时重新计算。
- `subscribe` 用 `useCallback` 固定，避免每次渲染都重新订阅。
- 第三个参数（服务端快照）与客户端相同，支持 SSR。

基于它的简单 hooks：`useAgentStatus`、`useMessages`（`useAgentMessages`）、`useToolCalls`、`useRuns`、`useInterrupts`、`useSession`、`useAgentErrors`、`useSharedState`（返回 `[value, setValue]`，setter 发 `STATE_UPDATE` 命令）。

### 2.3 useExperience：绑定任意 Experience

```ts
function useExperience(def, params) {
  const key = JSON.stringify(params)
  const store = useMemo(() => createExperience(agent, def, params), [agent, def, key])
  useEffect(() => () => store.destroy(), [store])
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
```

用 `JSON.stringify(params)` 作为依赖，所以调用方写 `useExperience(def, { toolCallId })` 这样的内联对象不会导致每次渲染都重建 store。所有 `useToolExperience`、`useMessageList`… 都是它的一行封装。

### 2.4 控制器与注册类 hooks

- `useComposer()`：每个组件实例创建一个 Composer 控制器，卸载时销毁。
- `useForm(schema)`：以 schema 的 JSON 作为依赖。
- `useAgentTool(tool)`：挂载时注册工具，卸载时注销。用 ref 保存最新的 tool 定义，注册的是一个转发到 `ref.current.handler` 的包装函数，所以 handler 用到的闭包变量总是最新的，调用方不需要 `useCallback`。
- `useAgentContext(description, value)`：挂载期间把上下文加入每次 run。
- `useTicker(active)`：活跃时每秒触发重渲染，用来显示工具调用的实时耗时。

### 2.5 组件

`AgentChat` = `AgentMessageList` + `AgentProgress` + `AgentErrors` + `AgentComposer`。其它组件：`AgentMessage`、`AGXToolCall`（spec §12 的名字，同时导出为 `AgentToolCall`）、`AgentInterrupt`（`AgentApproval`）、`AgentInterrupts`、`AgentGenerativeUI`、`AgentForm`、`AgentActivity`、`AgentTask`、`AgentReasoning`、`AgentStatus`、`AgentProgress`、`AgentErrors`、`Markdown`。

几个实现细节：

- **`AgentMessage` 用 `memo` 包裹**，props 只有 `messageId`。消息列表重渲染时（例如新增消息），已有消息组件不会重渲染；每条消息自己订阅自己的 Experience。流式输出时只有正在输出的那条消息更新。
- **自动滚动**：`useLayoutEffect` 在每次渲染后把列表滚到底部，但只有当用户本来就在底部附近（48px 内）时才滚动——用户往上翻看历史时不会被强行拉回。为了让流式内容增长时也触发，列表订阅了 `state.version`。
- **工具卡片**：默认折叠；需要审批或带有生成式 UI 时强制展开。参数在流式中显示原始文本，完成后格式化 JSON。
- **ActionButton**：点击后在 `run()` 完成前处于禁用状态，防止重复提交。
- **推理块**：流式中自动展开，结束后自动折叠。

### 2.6 自定义组件

```tsx
<AgentProvider agent={agent} components={{
  tools: { search_web: SearchCard, 'db.*': DbCard, '*': Fallback },
  ui:    { chart: ChartView },
  Text:  MyMarkdown,          // 替换文本渲染
  Message: MyMessage,         // 替换整条消息
}}>
```

`resolveByName` 的匹配顺序：精确匹配 → 前缀通配符（`db.*`）→ `*`。自定义组件收到的是 Experience（`{ experience }`），可以直接用 `experience.actions`、`experience.approve()` 等。

## 3. Vue（`@agx-js/vue`）

### 3.1 接入方式

```ts
app.use(AGXPlugin, { agent, components })   // 全局
// 或
<AgentProvider :agent="agent">               // 局部（provide/inject）
```

### 3.2 响应式桥接

```ts
function useAgentState(selector, equals = Object.is) {
  const ref = shallowRef(selector(agent.getState()))
  const unsubscribe = agent.subscribe(state => {
    const next = selector(state)
    if (!equals(ref.value, next)) ref.value = next
  })
  onScopeDispose(unsubscribe)
  return ref
}
```

**必须用 `shallowRef` 而不是 `ref`**：`ref` 会把 AgentState 递归转换成响应式代理。这不仅慢（每次状态变化都要深度代理新对象），还会破坏引用相等性——代理对象和原对象不是同一个引用，Experience 层的记忆化就全部失效。AGX 的状态本身是不可变的，替换引用就足以触发 Vue 更新。

`onScopeDispose` 让 composable 在组件卸载或 `effectScope` 停止时自动取消订阅。

`useExperience(def, params)` 的 params 可以是 ref 或 getter（`MaybeRefOrGetter`），通过 `watch(() => JSON.stringify(toValue(params)))` 在参数变化时重建 Experience store。例如 `useToolExperience(() => props.toolCallId)` 会跟随 prop 变化。

`useSharedState()` 返回一个可写的 `computed`：读取共享状态，赋值时发 `STATE_UPDATE` 命令，可以直接 `v-model`。

### 3.3 组件

组件用**渲染函数**（`defineComponent` + `h`）编写，而不是 `.vue` 单文件组件。这样库的构建不需要 Vue 编译器，也不需要 Volar 插件，tsup 直接打包即可。DOM 结构与 React 版本逐一对应。

`AgentForm` 通过 `emit('submit', value)` 通知提交；使用时写 `h(AgentForm, { onSubmit })` 或模板中的 `@submit`。

## 4. Web Components（`@agx-js/web-components`）

### 4.1 为什么自己写 vdom

Web Components 版本的目标是**零依赖**，可以直接在任何页面、任何框架、低代码平台中使用。如果用 Lit，就引入了一个依赖；如果每次状态变化都 `replaceChildren` 重建 DOM，流式输出时会导致：输入框失焦、文本选区丢失、`<details>` 折叠状态重置、滚动位置跳动、CSS 动画重播。所以实现了一个约 200 行的带 key 的虚拟 DOM（`vdom.ts`），算法见 4.3。

### 4.2 AGXElement 基类

```ts
abstract class AGXElement<S> extends HTMLElement {
  get agent()                    // 显式设置 > 最近的 <agx-provider> > setDefaultAgent()
  connectedCallback()   → refresh()
  disconnectedCallback()→ teardown()
  attributeChangedCallback() → refresh(true)   // 属性（如 tool-call-id）变化时重建订阅

  refresh() {
    agent 变了或 force → teardown；source = createSource(agent)；source.subscribe(requestRender)
    renderNow()
  }
  requestRender() { 用 queueMicrotask 合并同一轮的多次变化 }
  renderNow() {
    const root = this.view(source.getSnapshot(), agent)   // 子类返回 vnode
    patchHost(this, root, prevRoot)                       // 根 vnode 的属性打到元素自身
  }
  protected abstract createSource(agent): { getSnapshot, subscribe, destroy? }
  protected abstract view(snapshot, agent): VElement | null
}
```

每个元素就是一个 Experience 的视图：`createSource` 返回 `createExperience(agent, xxxExperience, params)`，`view` 返回 vnode。

**根 vnode 的属性打在宿主元素上**（`patchHost`），并且可以声明 `hostClass`。所以 `<agx-message>` 元素本身就带有 `class="agx-message" data-role="assistant"`，DOM 结构与 React/Vue 一致，同一份 CSS 生效。

**元素嵌套**：列表元素的 view 里直接写 `h('agx-message', { key: id, 'message-id': id })`，每个子元素自己订阅自己的 Experience，与 React 版本 memo 化的消息组件效果相同：流式输出时只有一个 `<agx-message>` 重新渲染。

**传递对象**：vdom 中以 `.` 开头的属性会作为 DOM property 赋值（而不是 attribute），例如 `h('agx-form', { '.schema': fields })`。

### 4.3 vdom 协调算法

```ts
h(tag, props, ...children)       // 创建 vnode；相邻字符串合并为一个文本节点
patchChildren(parent, nextVNodes)
```

每个真实 DOM 节点上用一个 Symbol 属性记住它对应的 vnode（`node[VNODE]`），所以 patch 时不需要保存一棵单独的旧树。

`patchChildren` 的步骤：

1. 把现有子节点分为**有 key**（放入 Map）和**无 key**（按顺序排队）两组；
2. 遍历新 vnode 列表，维护一个插入游标 `ref`（下一个应该被占据的位置）：
   - 有 key → 从 Map 中取同 key 节点；无 key → 从队列中取下一个**同标签**的节点；
   - 找到可复用节点 → `patchNode` 原地更新；找不到 → 创建新节点；
   - 如果节点恰好就在游标位置，游标后移；否则 `insertBefore(node, ref)` 把它移到游标处；
3. 删除所有未被使用的、由 vdom 管理的旧节点（不碰外部插入的节点）。

`patchNode`：标签或 key 不同 → 整个替换；文本节点 → 比较并更新 `textContent`；元素 → 更新属性，然后递归 patch 子节点。

一个重要的特殊规则：**如果 vnode 是自定义元素（标签含 `-`）且没有指定子节点，不 patch 它的子节点**。因为像 `<agx-form>`、`<agx-tool-call>` 这样的子元素会自己渲染内部内容，父元素如果按“vnode 没有子节点”去协调，就会把子元素自己渲染的内容全部删掉。这是开发中发现的一个 bug：批准中断后父列表重新渲染，表单内容随之消失。

**属性处理**（`setProp`）：

| 属性 | 处理 |
|---|---|
| `onXxx` | 每个元素每种事件只绑定**一次**真实监听器，监听器转发到一个可替换的 handler 表；更新时只换表里的函数 |
| `.name` | 赋值 DOM property（值不同时才赋值，避免重复触发 setter） |
| `value` `checked` `selected` `open` `disabled` `hidden` `multiple` | 作为 property 设置；`value` 只在不同时写入，避免打断用户输入时的光标位置 |
| `style` | 对象逐项设置，支持 `--css-var`；删除上次有、这次没有的项 |
| `ref` | 回调传入元素 |
| 其它 | attribute；`false/null/undefined` 删除 |

对 `<select>`，`value` 在子节点 `<option>` 创建**之后**再设置，否则选中值无效。

测试 “patches keyed children in place, preserving nodes” 验证了重排时复用原节点而非重建。

### 4.4 元素清单

`<agx-provider>` `<agx-chat>` `<agx-message-list>` `<agx-message>` `<agx-composer>` `<agx-tool-call>` `<agx-interrupt>` `<agx-interrupts>` `<agx-ui>` `<agx-form>` `<agx-activity>` `<agx-task>` `<agx-progress>` `<agx-errors>` `<agx-status>` `<agx-markdown>`

```ts
defineAGXElements()                    // 注册全部（幂等）
defineAGXElements({ prefix: 'my' })    // <my-message-list>…，避免与其它库冲突
setDefaultAgent(agent)                 // 不使用 provider 时
registerToolRenderer('weather', exp => el)   // 自定义工具渲染（返回一个元素）
registerUIRenderer('chart', exp => el)
```

`<agx-form>` 通过派发 `agx-submit` / `agx-cancel` 自定义事件（`bubbles` + `composed`）通知外部，监听 `onAgx-submit` 即可。

元素渲染到 **light DOM**（不使用 Shadow DOM），这样主题 CSS 和宿主页面样式都能直接作用。DevTools 面板则相反，用 Shadow DOM 隔离样式，避免被宿主页面影响。

## 5. 主题（`@agx-js/theme`）

纯 CSS，所有视觉值都是 CSS 变量：

```css
.my-app { --agx-accent: #7c3aed; --agx-radius: 4px; }
```

- 暗色模式：`prefers-color-scheme: dark` 自动切换；`[data-agx-theme="dark|light"]` 强制指定。
- 尊重 `prefers-reduced-motion`：关闭所有动画和过渡。
- JS 辅助：`themeToCSSVariables(tokens)` 生成可用于 `style` 的变量对象，`applyTheme(tokens, el)` 直接设置，`presets` 提供几种主色。
- 流式光标：`.agx-message[data-status='streaming'] .agx-message__text:last-of-type > :last-child::after { content: '▍' }`，纯 CSS 实现，渲染器不需要任何代码。

下一篇：[09 · DevTools、Replay 与测试](09-devtools-replay-testing.md)
