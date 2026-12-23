# @agx-js/web-components

> 零依赖的 AGX 自定义元素（Custom Elements）渲染器。适用于纯 HTML、低代码平台，以及 Angular / Svelte / Solid 等没有官方绑定的框架。

源码：`packages/web-components/src`（`elements.ts`、`vdom.ts`）。实现原理见 [08 · 渲染器](../technical/08-renderers.md) §4。

## 1. 概述

`@agx-js/web-components` 把 [@agx-js/experience](./experience.md) 中的每个 Experience 包装成一个自定义元素：

```html
<agx-provider>          <!-- 给子树提供 agent -->
  <agx-chat></agx-chat> <!-- 完整聊天界面 -->
</agx-provider>
```

特点：

- **零依赖**：只依赖 `@agx-js/core` 与 `@agx-js/experience`，不依赖 Lit 等库。内部用一个约 200 行、带 key 的虚拟 DOM（`vdom.ts`）做增量更新，流式输出时输入框不会失焦，`<details>` 的展开状态和滚动位置也不会丢。
- **Light DOM**：不使用 Shadow DOM。元素输出的 DOM 结构和 `agx-*` 类名与 React / Vue 渲染器一致，同一份 `@agx-js/theme/agx.css` 可以直接生效，宿主页面的 CSS 也能作用于元素内部。
- **细粒度订阅**：每个元素只订阅自己的 Experience。例如 `<agx-message-list>` 为每条消息渲染一个 `<agx-message message-id>`，流式输出时只有正在输出的那条消息重新渲染。

适用场景：

| 场景 | 推荐 |
|---|---|
| React 应用 | [@agx-js/react](./react.md) |
| Vue 应用 | [@agx-js/vue](./vue.md) |
| 纯 HTML / 服务端模板 / 低代码平台 / CMS 嵌入 | **本包** |
| Angular、Svelte、Solid、Lit 等 | **本包**（通过属性绑定传入 agent） |
| 需要在一个页面内混用多种技术栈 | **本包**（同一个 agent 可同时被多个渲染器使用，见 playground） |

## 2. 安装

```bash
npm i @agx-js/web-components @agx-js/core @agx-js/theme
# 连接 AG-UI 后端时再加：
npm i @agx-js/protocol-agui
```

主题样式（可选，但推荐）：

```ts
import '@agx-js/theme/agx.css'
```

### 2.1 通过打包工具（Vite / webpack / Rollup）

```ts
import '@agx-js/theme/agx.css'
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'
import { defineAGXElements, setDefaultAgent } from '@agx-js/web-components'

defineAGXElements()                       // 注册全部 <agx-*> 元素（幂等）
setDefaultAgent(createAgent({ adapter: new AGUIAdapter({ url: '/api/agui' }) }))
```

> 本包声明了 `"sideEffects": false`：仅 `import` 不会注册任何元素，必须显式调用 `defineAGXElements()`。

### 2.2 不使用打包工具（`<script type="module">` + import map）

包以 ESM 发布（`dist/index.js`），内部以裸模块名引用 `@agx-js/core` 和 `@agx-js/experience`，因此需要一个 import map 把这些名字映射到实际文件（本地 `node_modules`、自托管静态目录或任意 ESM CDN 均可）：

```html
<link rel="stylesheet" href="/node_modules/@agx-js/theme/agx.css" />
<script type="importmap">
  {
    "imports": {
      "@agx-js/core": "/node_modules/@agx-js/core/dist/index.js",
      "@agx-js/experience": "/node_modules/@agx-js/experience/dist/index.js",
      "@agx-js/protocol-agui": "/node_modules/@agx-js/protocol-agui/dist/index.js",
      "@agx-js/web-components": "/node_modules/@agx-js/web-components/dist/index.js"
    }
  }
</script>
```

## 3. 快速开始

### 3.1 连接 AG-UI 后端的完整页面

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>AGX Web Components</title>
    <link rel="stylesheet" href="/node_modules/@agx-js/theme/agx.css" />
    <script type="importmap">
      {
        "imports": {
          "@agx-js/core": "/node_modules/@agx-js/core/dist/index.js",
          "@agx-js/experience": "/node_modules/@agx-js/experience/dist/index.js",
          "@agx-js/protocol-agui": "/node_modules/@agx-js/protocol-agui/dist/index.js",
          "@agx-js/web-components": "/node_modules/@agx-js/web-components/dist/index.js"
        }
      }
    </script>
    <style>
      agx-chat { height: 80vh; max-width: 760px; margin: 0 auto; }
    </style>
  </head>
  <body>
    <agx-provider id="provider">
      <agx-status></agx-status>
      <agx-chat></agx-chat>
    </agx-provider>

    <script type="module">
      import { createAgent } from '@agx-js/core'
      import { setExperienceLabels, zhCN } from '@agx-js/experience'
      import { AGUIAdapter } from '@agx-js/protocol-agui'
      import { defineAGXElements } from '@agx-js/web-components'

      setExperienceLabels(zhCN) // 可选：中文界面文案
      defineAGXElements()

      const agent = createAgent({
        adapter: new AGUIAdapter({ url: 'http://localhost:8787/api/agui' }),
        notify: (flush) => requestAnimationFrame(flush), // 流式更新按帧合并
      })
      document.getElementById('provider').agent = agent // 注意：是 property，不是 attribute
    </script>
  </body>
</html>
```

在仓库根目录执行 `pnpm dev:server` 即可启动示例 AG-UI 服务（`http://localhost:8787/api/agui`）。

### 3.2 无需服务端：使用 MockAdapter

把上例中的 `<script type="module">` 换成下面这段。`echoHandler` 会把用户输入原样流式回复，适合原型、演示和离线开发：

```html
<script type="module">
  import { createAgent, MockAdapter, echoHandler } from '@agx-js/core'
  import { defineAGXElements, setDefaultAgent } from '@agx-js/web-components'

  defineAGXElements()
  const agent = createAgent({
    adapter: new MockAdapter({ handler: echoHandler({ prefix: '你说的是：', delay: 30 }) }),
  })
  setDefaultAgent(agent) // 不用 <agx-provider> 时，所有元素都使用默认 agent
</script>
```

想要脚本化地回放工具调用、中断、生成式 UI，可以改用 `createTestAgent()` + `fixtures`（见 [core.md](./core.md) 的测试工具一节）：

```ts
import { createTestAgent, fixtures } from '@agx-js/core'

const agent = createTestAgent()
setDefaultAgent(agent)
agent.receive([
  ...fixtures.runStarted('r1'),
  ...fixtures.text('m1', '我来查一下 **上海** 的天气。'),
  ...fixtures.toolCall('t1', 'get_weather', { city: '上海' }, { messageId: 'm1', result: '晴 25°C' }),
  ...fixtures.runFinished('r1'),
])
```

## 4. 核心概念

### 4.1 注册：`defineAGXElements()`

```ts
defineAGXElements()                                  // 注册 16 个 <agx-*> 元素
defineAGXElements({ prefix: 'my' })                  // 另外注册 <my-chat>、<my-message-list> ...
defineAGXElements({ registry: myScopedRegistry })    // 注册到指定的 CustomElementRegistry
```

- **幂等**：已注册的名字会被跳过，可以重复调用。
- 没有 `customElements`（如 Node / SSR）时什么也不做。
- 使用 `prefix` 时，每个标签都会注册为对应类的一个匿名子类（同一个构造函数不能用两个名字注册）。**使用 `prefix` 有限制**，见 [§7 FAQ](#_7-注意事项-faq)。

### 4.2 agent 的解析顺序

所有基于 `AGXElement` 的元素都通过 `element.agent` getter 获取 agent，优先级如下：

1. **元素自身显式设置的 `.agent`**（`el.agent = agent`）
2. **最近的祖先 `<agx-provider>` 的 `.agent`**（通过 `closest('agx-provider')` 查找）
3. **`setDefaultAgent(agent)` 设置的全局默认 agent**

找不到 agent 时，元素不渲染任何内容，并释放已有的订阅。agent 变化时自动重新绑定：

- 设置 `provider.agent = x` 会刷新该 provider 子树中所有 AGX 元素；
- `setDefaultAgent(x)` 会刷新整个 `document` 中的 AGX 元素；
- 元素移动到其它 provider 下时，会在 `connectedCallback` 中重新解析。

> `<agx-markdown>` 与 `<agx-form>` 不需要 agent。`<agx-chat>` 本身也不需要 agent，它只负责创建子元素。

### 4.3 attribute 与 property

| 传入方式 | 用于 | 例子 |
|---|---|---|
| **attribute**（HTML 字符串） | ID、开关、文案 | `message-id`、`tool-call-id`、`placeholder`、`no-attachments` |
| **property**（JS 对象） | agent、schema、Experience 等对象 | `provider.agent = agent`、`form.schema = {...}`、`toolCall.experience = exp` |

`agent` **只能**通过 property 设置，没有对应的 attribute。在框架中要使用 property 绑定（Vue `:agent.prop`、Angular `[agent]`、Svelte / React 19 会自动设置 property），见 [§6.4](#_6-4-在-react-vue-angular-svelte-中使用)。

`observedAttributes` 中的 attribute 发生变化时，元素会**销毁并重建**订阅（`refresh(true)`）。其它 attribute（如 `<agx-message-list>` 的 `empty-text`）只在下一次渲染时读取，修改后不会立即生效。

### 4.4 渲染合并

- 数据源（Experience store）每次通知只会调用 `requestRender()`；同一个微任务内的多次通知合并为**一次**渲染（`queueMicrotask`）。
- Experience 层本身有记忆化：无关的状态变化不会通知元素。
- 对于高频流式输出，推荐在 agent 层再做一次按帧合并：`createAgent({ notify: (flush) => requestAnimationFrame(flush) })`。

### 4.5 Light DOM 与样式

元素渲染到自身的 light DOM，并把根 vnode 的属性直接打到宿主元素上（`patchHost`）。因此宿主元素本身就带有类名和状态属性：

```html
<agx-status class="agx-status" data-status="running" role="status">
  <span class="agx-status__dot"></span>Working…
</agx-status>
<agx-message message-id="m1" class="agx-message" data-role="assistant" data-status="streaming" data-message-id="m1">…</agx-message>
```

可以直接用标签名、类名或 `data-*` 属性写 CSS：

```css
agx-message[data-role='user'] .agx-message__text { font-weight: 500; }
.agx-tool-call[data-status='error'] { border-color: var(--agx-danger); }
```

> **注意**：对于渲染时会设置 `class` 的元素（`<agx-message-list>`、`<agx-message>`、`<agx-composer>`、`<agx-status>`、`<agx-progress>`、`<agx-tool-call>`、`<agx-ui>`、`<agx-activity>`、`<agx-task>` 以及设置了 `hostClass` 的自定义子类），你写在宿主上的 `class` 会在首次渲染时被**覆盖**。请改用标签选择器、`id`，或在外层包一个容器来加样式。`style` 是逐项设置的，你自己写的样式项会保留（与组件设置的同名项除外，例如 `display`）。`<agx-chat>` 用 `classList.add`，不受影响。

## 5. API 参考

### 5.1 导出一览

| 导出 | 类型 | 说明 |
|---|---|---|
| `defineAGXElements(options?)` | 函数 | 注册全部元素 |
| `setDefaultAgent(agent)` | 函数 | 设置 provider 之外使用的全局 agent |
| `registerToolRenderer(name, factory)` | 函数 | 按工具名替换 `<agx-tool-call>` 的渲染 |
| `registerUIRenderer(type, factory)` | 函数 | 按 UI 类型替换 `<agx-ui>` 的渲染 |
| `AGX_ELEMENTS` | `Record<string, CustomElementConstructor>` | 标签名 → 类的映射 |
| `AGXElement<S>` | 抽象类 | 所有绑定 agent 的元素的基类 |
| `AGXProvider`、`AGXChatElement`、`AGXMessageListElement`、`AGXMessageElement`、`AGXComposerElement`、`AGXToolCallElement`、`AGXInterruptElement`、`AGXInterruptsElement`、`AGXUIElement`、`AGXFormElement`、`AGXActivityElement`、`AGXTaskElement`、`AGXProgressElement`、`AGXErrorsElement`、`AGXStatusElement`、`AGXMarkdownElement` | 类 | 各元素的实现类（可用作类型或继承） |
| `mdBlocks(blocks)` | 函数 | 把 `parseMarkdown()` 的结果转为 vnode 数组 |
| `h`、`patchChildren`、`patchHost` | 函数 | 内置虚拟 DOM |
| `VNode`、`VElement`、`VChild` | 类型 | 虚拟 DOM 类型 |

### 5.2 函数

#### `defineAGXElements(options?)`

```ts
function defineAGXElements(options?: { prefix?: string; registry?: CustomElementRegistry }): void
```

| 选项 | 默认值 | 说明 |
|---|---|---|
| `prefix` | 无 | 把 `agx-` 替换为 `${prefix}-` 注册（`'my'` → `<my-chat>`） |
| `registry` | `globalThis.customElements` | 注册到的 registry；两者都不存在时直接返回 |

#### `setDefaultAgent(agent)`

```ts
function setDefaultAgent(agent: Agent | undefined): void
```

设置全局默认 agent，并刷新 `document` 中所有 AGX 元素。传 `undefined` 清除（元素会取消订阅并停止渲染，内容保留到下一次渲染）。

#### `registerToolRenderer(name, factory)` / `registerUIRenderer(type, factory)`

```ts
function registerToolRenderer(name: string, factory: (exp: ToolExperience) => HTMLElement): () => void
function registerUIRenderer(type: string, factory: (exp: GenerativeUIExperience) => HTMLElement): () => void
```

- 全局注册（对所有 agent 生效），返回注销函数。
- 只做**精确匹配**（`exp.name` / `exp.type`），不支持 React 渲染器中的 `db.*`、`*` 通配符。
- `factory` 在**每次**该 Experience 变化时都会被调用。返回与上次**相同**的元素时不会重新挂载；返回新元素时会替换旧元素（`replaceChildren`）。若要保留内部状态（焦点、动画等），请按 `exp.id` 缓存元素，在 factory 中原地更新（见 [§6.1](#_6-1-自定义工具渲染器)）。
- 匹配到自定义渲染器后，宿主元素不会被设置 `agx-tool-call` / `agx-ui` 类名和 `data-status`，样式由你的元素自己负责。
- 请在元素首次渲染之前（应用启动时）注册。注册不会主动刷新已渲染的元素；运行时注销后，已挂载的自定义元素也不会被移除。

### 5.3 `AGXElement<S>` 基类

```ts
abstract class AGXElement<S = unknown> extends HTMLElement {
  get agent(): Agent | undefined          // 解析顺序见 §4.2
  set agent(agent: Agent | undefined)     // 显式设置并刷新
  refresh(force?: boolean): void          // 重新解析 agent；agent 变化或 force 时重建数据源，然后同步渲染

  protected readonly hostClass: string    // 额外加在宿主上的类名（与根 vnode 的 class 合并）
  protected requestRender(): void         // 微任务合并的异步渲染
  protected renderNow(): void             // 立即渲染
  protected afterRender(): void           // 每次渲染后的钩子（默认空）
  protected teardown(): void              // 取消订阅并调用 source.destroy?.()

  protected abstract createSource(agent: Agent): {
    getSnapshot(): S
    subscribe(listener: (v: S) => void): () => void
    destroy?(): void
  }
  protected abstract view(snapshot: S, agent: Agent): VElement | null
}
```

生命周期：`connectedCallback` → `refresh()`；`disconnectedCallback` → `teardown()`；`attributeChangedCallback`（仅 `static observedAttributes` 中列出的）→ `refresh(true)`。

`view()` 的返回值：根 vnode 的**标签被忽略**，其 props（`class`、`data-*`、`style`、`onXxx` 等）打到宿主元素上，children 成为宿主的子节点；返回 `null` 时清空由 vdom 管理的子节点。`createSource` 通常直接返回 `createExperience(agent, someExperience, params)`，也可以返回任意满足上述结构的对象。完整示例见 [§6.3](#_6-3-继承-agxelement-编写自己的元素)。

### 5.4 元素参考

下表中"宿主"指元素自身被设置的属性。所有按钮都是 `type="button"`；带 `data-action` 的按钮便于测试和自动化。

#### `<agx-provider>` — `AGXProvider`

| 类型 | 名称 | 说明 |
|---|---|---|
| property | `agent: Agent \| undefined` | 子树中 AGX 元素使用的 agent；设置后刷新子树 |

不渲染任何内容；未设置 `style.display` 时设为 `display: contents`，不影响布局。可以嵌套，子元素使用**最近**的 provider。

#### `<agx-chat>` — `AGXChatElement`

无 attribute / property / 事件。连接到 DOM 时，**如果自身没有子元素**，会：

- 添加类名 `agx-chat agx-root`，未设置 `display` 时设为 `flex`；
- 创建以下结构：

```html
<agx-chat class="agx-chat agx-root">
  <agx-message-list></agx-message-list>
  <div class="agx-chat__footer">
    <agx-progress></agx-progress>
    <agx-errors></agx-errors>
    <agx-composer></agx-composer>
  </div>
</agx-chat>
```

如果你在 `<agx-chat>` 中写了自己的子元素，它什么都不做（也不加类名）。需要给内部元素传 attribute 时，可以直接自己组合这些元素，或在 `defineAGXElements()` 之后用 `chat.querySelector('agx-composer')` 获取并设置。

#### `<agx-message-list>` — `AGXMessageListElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute | `include-system` | 同时显示 system 消息（仅在创建数据源时读取） |
| attribute | `empty-text` | 空列表提示，默认使用 Experience 的 `emptyLabel` |
| attribute | `no-interrupts` | 不在列表末尾渲染 `<agx-interrupts>` |
| attribute | `no-autoscroll` | 关闭自动滚动 |

宿主：`class="agx-message-list"`、`role="log"`、`aria-live="polite"`、`aria-busy`、`style="display:flex"`。

子节点：`.agx-message-list__empty`（空列表时）→ 每条消息一个 `<agx-message message-id>` → 等待回复时的占位 `div.agx-message[data-role=assistant]`（内含 `.agx-typing`）→ `<agx-interrupts>`。

自动滚动：内容变化（`MutationObserver`）或渲染后滚到底部，但只在用户本来就在底部 48px 范围内时滚动。宿主需要有固定高度和 `overflow: auto`（主题 CSS 已设置 `overflow`）。

> 以上 4 个 attribute 都不在 `observedAttributes` 中，运行时修改不会立即生效。

#### `<agx-message>` — `AGXMessageElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute（observed） | `message-id` | 要渲染的消息 ID |

宿主：`class="agx-message"`、`data-role`、`data-status`、`data-message-id`。

子节点：`.agx-message__body`，按消息 parts 渲染：

| part | 渲染为 |
|---|---|
| `text` | `div.agx-message__text`（Markdown） |
| `reasoning` | `details.agx-reasoning[data-streaming]`，流式中展开；`summary` + `.agx-reasoning__text` |
| `tool-call` | `<agx-tool-call tool-call-id>` |
| `ui` | `<agx-ui ui-id>` |
| `activity` | `<agx-activity activity-id>` |
| `image` | `img.agx-message__image` |
| `file` | `a.agx-message__file[download]` |
| `data` | 不渲染 |

等待内容时追加 `.agx-typing`。assistant 消息有操作时追加 `.agx-message__actions`（按钮带 `data-action`：`retry` 或 `stop`）。

#### `<agx-composer>` — `AGXComposerElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute（observed） | `placeholder` | 输入框占位符 |
| attribute（observed） | `allow-send-while-running` | 运行中也允许发送 |
| attribute | `no-attachments` | 隐藏附件按钮 |
| attribute | `accept` | 文件选择器的 `accept` |
| property（只读） | `composer: ComposerController \| undefined` | 底层控制器：`setValue`、`addAttachment`、`submit()`、`stop()`、`clear()` 等 |

宿主：`class="agx-composer"`、`data-status`、`style="display:flex"`。

子节点：`.agx-composer__attachments`（内含 `.agx-chip`，每个带移除按钮）、`textarea.agx-composer__input`、`.agx-composer__footer`（隐藏的 `input[type=file]`、附件按钮 `aria-label="attach"`、`.agx-composer__spacer`、发送按钮 `data-action="send"` 或停止按钮 `data-action="stop"`）。

键盘：Enter 发送，Shift+Enter 换行，输入法组合输入期间不会触发发送。

> 修改 observed attribute 会重建控制器，**草稿和附件会丢失**。

#### `<agx-tool-call>` — `AGXToolCallElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute（observed） | `tool-call-id` | 工具调用 ID |
| attribute | `default-open` | 初始展开（只在连接到 DOM 时读取） |
| property | `experience: ToolExperience \| undefined` | 直接渲染给定的 Experience（不订阅更新）；仍然需要能解析到 agent |

宿主：`class="agx-tool-call"`、`data-status`（`pending`/`running`/`completed`/`error`/`cancelled`/`interrupted`…）、`data-tool`（工具名）、`style="display:block"`。

子节点：

- `.agx-tool-call__header[role=button][aria-expanded]`：点击切换展开。内含 `.agx-tool-call__icon`（运行中为 `.agx-spinner`）、`.agx-tool-call__title` > `.agx-tool-call__name`、`.agx-tool-call__duration`、`.agx-badge[data-status]`。
- 展开时的 `.agx-tool-call__body`：`Arguments` / `Result` 分节（`.agx-tool-call__section-label`、`pre.agx-code.agx-tool-call__args` / `__result`）、`.agx-tool-call__error`、绑定的生成式 UI `<agx-ui>`。参数流式传输时显示原始文本，完成后格式化为 JSON。
- 有待处理中断时显示中断消息；有操作时显示 `.agx-tool-call__actions`（如 `data-action="approve"` / `"reject"` / `"retry"` / `"cancel"`）。

需要审批或带生成式 UI 时强制展开。运行中每秒刷新一次耗时。匹配 `registerToolRenderer` 时改用自定义元素。

#### `<agx-interrupt>` — `AGXInterruptElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute（observed） | `interrupt-id` | 中断 ID |

子节点 `div.agx-interrupt[data-type][data-status][role=dialog][aria-label]`：`.agx-interrupt__title`、`.agx-interrupt__message`、关联工具调用时的 `pre.agx-code`、带字段且待处理时的 `<agx-form>`（提交即 resolve 中断）、待处理时的 `.agx-interrupt__actions`（`data-action` 按钮），已处理时的 `.agx-interrupt__result`。

#### `<agx-interrupts>` — `AGXInterruptsElement`

无 attribute。渲染所有**未绑定工具调用**的待处理中断（绑定工具调用的中断显示在对应的 `<agx-tool-call>` 中），结构同 `<agx-interrupt>`。宿主 `display: contents`。`<agx-message-list>` 默认已包含它。

#### `<agx-ui>` — `AGXUIElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute（observed） | `ui-id` | 生成式 UI ID |

宿主：`class="agx-ui"`、`data-type`、`data-status`。子节点：`.agx-ui__title`、`.agx-ui__description`，然后：

- 带表单字段（`fields`）时渲染 `<agx-form>`：可取消，非活动状态时禁用，提交按钮文案取 `submitLabel`；`agx-submit` → `exp.submit(value)`，`agx-cancel` → `exp.cancel()`（事件在此处被 `stopPropagation`，不会冒泡到外部）；
- 否则以 `pre.agx-code.agx-ui__unknown` 显示 `props` 的 JSON。

匹配 `registerUIRenderer` 时改用自定义元素。

#### `<agx-form>` — `AGXFormElement`

由 schema 驱动的表单，**不需要 agent**，也可以单独使用。

| 类型 | 名称 | 默认值 | 说明 |
|---|---|---|---|
| property | `schema: unknown` | — | JSON Schema（`type: 'object'` + `properties`）、`FormField[]`、`{ fields: [...] }` 或简写（`{ name: 'string', age: 'int?' }`）；与当前值 JSON 相同时忽略 |
| property | `initialValues: unknown` | — | 初始值；修改会重建表单 |
| property | `submitLabel` | `'Submit'` | 提交按钮文案 |
| property | `cancelLabel` | `'Cancel'` | 取消按钮文案 |
| property | `cancellable` | `false` | 是否显示取消按钮 |
| property | `disabled` | `false` | 禁用全部字段并隐藏按钮栏 |
| property（只读） | `form: FormController \| undefined` | — | 底层控制器（`setValue`、`validate`、`reset`…） |
| 方法 | `submit(): boolean` | — | 校验并提交；校验失败返回 `false` |
| 方法 | `render(): void` | — | 手动重新渲染 |

`submitLabel` / `cancelLabel` / `cancellable` / `disabled` 是普通字段，在连接到 DOM **之前**设置即可生效；连接之后修改需要调用 `form.render()`。

| 事件 | `detail` | 触发时机 |
|---|---|---|
| `agx-submit` | 校验并类型转换后的值 `Record<string, unknown>` | 点击提交按钮、在 `<input>` 中按 Enter、调用 `submit()` 且校验通过 |
| `agx-cancel` | 无 | 点击取消按钮 |

两个事件都是 `bubbles: true, composed: true`。

宿主：`class="agx-form"`。每个字段为 `.agx-field[data-type]`，内含 `label.agx-field__label`（必填时带 `.agx-field__required`）、`.agx-input`（`input` / `textarea` / `select`，`aria-invalid`）、`.agx-field__description`、`.agx-field__error`；按钮栏 `.agx-form__actions`，提交按钮带 `data-action="submit"`。

> 除 `<agx-form>` 外，其它元素**都不派发自定义事件**。要观察用户操作，请监听 agent 事件或对 `[data-action]` 做事件委托（见 [§6.6](#_6-6-监听事件)）。

#### `<agx-activity>` — `AGXActivityElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute（observed） | `activity-id` | 活动 ID |

宿主：`class="agx-activity"`、`data-type`、`data-status`。子节点：`.agx-activity__header`（活动中带 `.agx-spinner`、`.agx-activity__title`、百分比 `.agx-badge`）、活动中的 `.agx-progress[data-indeterminate]`、`.agx-activity__message`、`ul.agx-activity__items`（`li[data-status]` + `.agx-activity__item-detail`）。

#### `<agx-task>` — `AGXTaskElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute（observed） | `run-id` | 只显示指定 run 的任务（默认由 Experience 决定） |

没有任务时宿主 `hidden`。否则宿主 `class="agx-task"`，子节点：`.agx-task__header`（当前任务标题、`已完成/总数`）、`ul.agx-task__list` > `li.agx-task__item[data-status]`（`.agx-task__check`、`.agx-task__title`）。

#### `<agx-progress>` — `AGXProgressElement`

无 attribute。不活动时宿主 `hidden`；活动时宿主 `class="agx-progress"`、`data-indeterminate`、`role="progressbar"`，子节点 `.agx-progress__bar`（`width` 为百分比）。

#### `<agx-errors>` — `AGXErrorsElement`

无 attribute。宿主 `display: flex`（有错误时）/ `none`。显示最近 3 条错误：`.agx-error[data-source][role=alert]`，内含 `.agx-error__message` > `.agx-error__code`，`.agx-error__actions`（可重试时有 `↻` 按钮，以及 `aria-label="dismiss"` 的 `✕` 按钮）。

#### `<agx-status>` — `AGXStatusElement`

无 attribute。宿主：`class="agx-status"`、`data-status`（`idle`/`running`/`waiting`/`error`…）、`role="status"`；子节点 `.agx-status__dot` + 状态文案。

#### `<agx-markdown>` — `AGXMarkdownElement`

| 类型 | 名称 | 说明 |
|---|---|---|
| attribute（observed） | `text` | Markdown 源文本 |
| property | `text: string` | 同上，赋值后立即渲染 |

**不需要 agent**。直接把解析结果（`p`、`h1`–`h6`、`pre[data-lang] > code`、`ul`/`ol`、`blockquote`、`hr`、`strong`/`em`/`del`/`code`/`a[target=_blank]`）渲染到宿主内。不渲染原始 HTML，可安全显示模型输出。

```html
<agx-markdown text="**AGX** 支持 `markdown`"></agx-markdown>
```

### 5.5 虚拟 DOM 辅助函数

用于编写自定义元素（`AGXElement.view()`），算法见 [08 · 渲染器 §4.3](../technical/08-renderers.md#_4-3-vdom-协调算法)。

```ts
function h(tag: string, props?: Record<string, unknown> | null, ...children: VChild[]): VElement
function patchChildren(parent: Node, next: VNode[]): void
function patchHost(host: HTMLElement, root: VElement | null, prev: VElement | null): void
function mdBlocks(blocks: MdBlock[]): VElement[]   // 配合 parseMarkdown() 使用
```

`h()` 的 props 约定：

| prop | 处理 |
|---|---|
| `onXxx` | 事件监听（事件名为 `xxx` 的小写形式，如 `onClick` → `click`、`'onAgx-submit'` → `agx-submit`） |
| `.name` | 作为 DOM property 赋值（传对象给子元素，如 `'.schema': fields`） |
| `value` `checked` `selected` `open` `disabled` `hidden` `multiple` `indeterminate` | 作为 property 设置 |
| `style` | 对象（支持 `--css-var`）或字符串 |
| `key` | 协调用的 key |
| `ref` | 回调，参数为真实元素 |
| 其它 | attribute；`false` / `null` / `undefined` 删除 |

children 中的 `null`、`undefined`、`true`、`false` 会被忽略，数组会被展平。**标签含 `-`（自定义元素）且没有给出 children 时，不会协调它的子节点**，子元素自己负责渲染。`patchChildren` 只删除由 vdom 创建的节点，不会碰外部插入的节点。

## 6. 场景示例

以下示例均假设已调用 `defineAGXElements()` 并设置了 agent。

### 6.1 自定义工具渲染器

把 `get_weather` 工具调用渲染为天气卡片，并保留审批 / 重试等操作按钮：

```ts
import type { ToolExperience } from '@agx-js/experience'
import { registerToolRenderer } from '@agx-js/web-components'

const cards = new Map<string, HTMLElement>() // 按 toolCallId 缓存，factory 每次更新都会被调用

registerToolRenderer('get_weather', (exp: ToolExperience) => {
  let card = cards.get(exp.id)
  if (!card) {
    card = document.createElement('div')
    card.className = 'weather-card'
    cards.set(exp.id, card)
  }
  const args = (exp.arguments ?? {}) as { city?: string }
  card.dataset.status = exp.status
  card.replaceChildren()

  const title = document.createElement('strong')
  title.textContent = `天气 · ${args.city ?? '…'}`
  const body = document.createElement('div')
  body.textContent = exp.hasResult ? exp.resultText : exp.isRunning ? '查询中…' : exp.statusLabel
  card.append(title, body)

  for (const action of exp.actions) {
    const btn = document.createElement('button')
    btn.className = 'agx-button agx-button--sm'
    btn.dataset.action = action.type
    btn.textContent = action.label
    btn.disabled = !!action.disabled
    btn.onclick = () => void action.run()
    card.append(btn)
  }
  return card
})
```

因为返回的始终是同一个 `card`，结果到达时卡片原地更新，不会重新挂载。

### 6.2 自定义生成式 UI 渲染器

agent 发出 `UI_RENDER`（`type: 'rating'`）时显示星级评分，点击即提交：

```ts
import type { GenerativeUIExperience } from '@agx-js/experience'
import { registerUIRenderer } from '@agx-js/web-components'

const views = new WeakMap<object, HTMLElement>() // 以 exp.ui（状态对象）为键

registerUIRenderer('rating', (exp: GenerativeUIExperience) => {
  let root = views.get(exp.ui)
  if (!root) {
    root = document.createElement('div')
    root.className = 'agx-ui rating'
    views.set(exp.ui, root)
  }
  root.dataset.status = exp.status
  root.replaceChildren()

  const label = document.createElement('div')
  label.textContent = String(exp.props.question ?? exp.title ?? '请打分')
  root.append(label)
  for (const n of [1, 2, 3, 4, 5]) {
    const star = document.createElement('button')
    star.type = 'button'
    star.className = 'agx-button agx-button--sm'
    star.textContent = '★'.repeat(n)
    star.disabled = !exp.isActive
    star.onclick = () => void exp.submit({ score: n })
    root.append(star)
  }
  return root
})
```

> 这里用 `WeakMap<exp.ui>` 作缓存：UI 状态更新时 `exp.ui` 是新对象，因此会生成新元素（适合无内部状态的简单视图）。需要跨更新保留元素时，像 6.1 一样用 `exp.id` 作键。

用测试 agent 验证：

```ts
agent.receive(fixtures.ui({ id: 'u1', type: 'rating', props: { question: '这次回答满意吗？' } }))
// <agx-ui ui-id="u1"> 或消息中的 ui part 会使用上面的渲染器
```

### 6.3 继承 AGXElement 编写自己的元素

**基于 Experience**：带停止按钮的运行状态徽章。

```ts
import type { Agent } from '@agx-js/core'
import { agentExperience, createExperience, type AgentExperience } from '@agx-js/experience'
import { AGXElement, h, type VElement } from '@agx-js/web-components'

class RunBadgeElement extends AGXElement<AgentExperience> {
  static observedAttributes = ['label']             // 变化时重建订阅并重新渲染
  protected override readonly hostClass = 'run-badge'

  protected createSource(agent: Agent) {
    return createExperience(agent, agentExperience, undefined)
  }

  protected view(exp: AgentExperience): VElement {
    // 根节点的标签被忽略，props 打在 <run-badge> 自身上
    return h(
      'span',
      { 'data-status': exp.status, title: exp.lastError?.message },
      this.getAttribute('label') ?? 'Agent',
      ': ',
      exp.statusLabel,
      exp.canCancel
        ? h('button', { type: 'button', class: 'agx-button agx-button--sm', 'data-action': 'stop', onClick: () => void exp.cancel() }, '停止')
        : null,
    )
  }
}
customElements.define('run-badge', RunBadgeElement)
```

```html
<run-badge label="助手"></run-badge>
<!-- 渲染为 -->
<run-badge label="助手" class="run-badge" data-status="running">助手: Working…<button … data-action="stop">停止</button></run-badge>
```

**基于任意状态切片**：`createSource` 只需返回 `{ getSnapshot, subscribe, destroy? }`。

```ts
class MessageCountElement extends AGXElement<number> {
  protected createSource(agent: Agent) {
    const count = () => agent.getState().order.messages.length
    return {
      getSnapshot: count,
      subscribe: (listener: (n: number) => void) => agent.select(count, listener), // 只在值变化时通知
    }
  }
  protected view(n: number) {
    return h('span', { class: 'message-count' }, `${n} 条消息`)
  }
}
customElements.define('message-count', MessageCountElement)
```

自定义元素同样遵循 §4.2 的 agent 解析顺序，可以放在 `<agx-provider>` 中。

### 6.4 在 React / Vue / Angular / Svelte 中使用

关键是把 agent 作为 **property** 传入。

**React**（React 18 用 ref；React 19 会对已定义的自定义元素自动设置 property，也可直接写 `<agx-provider agent={agent}>`）：

```tsx
import { useEffect, useRef } from 'react'
import type { Agent } from '@agx-js/core'
import { defineAGXElements, type AGXProvider } from '@agx-js/web-components'

defineAGXElements()

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'agx-provider': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>
      'agx-chat': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>
    }
  }
}

export function AgentPanel({ agent }: { agent: Agent }) {
  const ref = useRef<AGXProvider>(null)
  useEffect(() => {
    if (ref.current) ref.current.agent = agent
  }, [agent])
  return (
    <agx-provider ref={ref}>
      <agx-chat style={{ height: 480 }} />
    </agx-provider>
  )
}
```

**Vue 3**（先告诉编译器 `agx-*` 是自定义元素）：

```ts
// vite.config.ts
vue({ template: { compilerOptions: { isCustomElement: (tag) => tag.startsWith('agx-') } } })
```

```vue
<template>
  <agx-provider :agent.prop="agent">
    <agx-chat style="height: 480px" />
  </agx-provider>
</template>
```

**Angular**：

```ts
@Component({
  selector: 'app-chat',
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<agx-provider [agent]="agent"><agx-chat style="height: 480px"></agx-chat></agx-provider>`,
})
export class ChatComponent {
  agent = createAgent({ adapter: new AGUIAdapter({ url: '/api/agui' }) })
}
// main.ts 中调用一次 defineAGXElements()
```

**Svelte**（Svelte 会在元素存在同名 property 时设置 property）：

```svelte
<agx-provider agent={agent}>
  <agx-chat style="height: 480px"></agx-chat>
</agx-provider>
```

> React / Vue 项目通常更适合使用 [@agx-js/react](./react.md) / [@agx-js/vue](./vue.md)。上述用法适合在这些框架中嵌入一个与框架无关的聊天组件。

### 6.5 一个页面多个 agent

```html
<agx-provider id="sales">
  <agx-status></agx-status>
  <agx-chat></agx-chat>
</agx-provider>

<agx-provider id="support">
  <agx-status></agx-status>
  <agx-chat></agx-chat>
</agx-provider>

<agx-status id="ops-status"></agx-status> <!-- 不在 provider 中 -->
```

```ts
document.querySelector<AGXProvider>('#sales')!.agent = salesAgent
document.querySelector<AGXProvider>('#support')!.agent = supportAgent
document.querySelector<AGXStatusElement>('#ops-status')!.agent = opsAgent // 显式设置，优先级最高
setDefaultAgent(fallbackAgent) // 其余不在 provider 中、也没有显式设置的元素
```

两个聊天区域完全独立；也可以让同一个 agent 同时驱动多个 provider（例如主界面和侧边栏）。

### 6.6 监听事件

除 `<agx-form>` 外，元素不派发自定义事件。三种常用方式：

```ts
// 1) <agx-form> 的提交 / 取消
const form = document.createElement('agx-form') as AGXFormElement
form.cancellable = true
form.submitLabel = '保存'
form.schema = {
  type: 'object',
  required: ['email'],
  properties: {
    email: { type: 'string', format: 'email', title: '邮箱' },
    subscribe: { type: 'boolean', title: '订阅' },
  },
}
form.initialValues = { subscribe: true }
form.addEventListener('agx-submit', (e) => {
  console.log((e as CustomEvent<Record<string, unknown>>).detail) // { email: '…', subscribe: true }
})
form.addEventListener('agx-cancel', () => form.remove())
document.body.append(form)

// 2) 对 data-action 按钮做事件委托（发送、停止、审批、重试…）
document.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')
  if (btn) analytics.track('agx_action', { action: btn.dataset.action })
})

// 3) 订阅 agent 本身（最可靠：不依赖 UI）
const off = agent.on('TOOL_CALL_RESULT', (event) => console.log('工具结果', event.payload.toolCallId))
agent.select((s) => s.status, (status) => console.log('状态', status))
```

### 6.7 主题与暗色模式

```ts
import { applyTheme, presets } from '@agx-js/theme'

document.documentElement.dataset.agxTheme = 'dark' // 强制暗色；'light' 强制亮色；不设置则跟随 prefers-color-scheme
applyTheme(presets.emerald)                       // 修改全局主色
applyTheme({ radius: '4px', accent: '#e11d48' }, document.querySelector('agx-chat')!) // 只作用于某个区域
```

也可以只用 CSS：

```css
.sidebar agx-chat { --agx-accent: #7c3aed; --agx-radius: 4px; }
```

界面文案（状态、按钮等）来自 Experience 层，用 `setExperienceLabels(zhCN)` 切换为中文。少数文字直接写在本包中，不受文案配置影响：工具卡片的 `Arguments` / `Result` 分节标题、`<agx-form>` 的默认按钮文案（可通过 property 修改）、错误条的 `↻` / `✕`。详见 [theme.md](./theme.md)。

### 6.8 DevTools

DevTools 面板与渲染器无关，传入同一个 agent 即可（面板使用 Shadow DOM 隔离样式）：

```ts
import { mountDevtoolsPanel } from '@agx-js/devtools'

const panel = mountDevtoolsPanel(agent, { open: false }) // 页面右下角的浮动面板
// panel.toggle() / panel.destroy()
```

在浏览器控制台中检查元素当前绑定的 agent：`document.querySelector('agx-chat agx-message-list').agent.getState()`。详见 [devtools.md](./devtools.md)。

## 7. 注意事项 / FAQ

**为什么不用 Shadow DOM？**
为了让 `@agx-js/theme` 和宿主页面的 CSS 直接生效，并与 React / Vue 渲染器输出相同的 DOM。代价是元素内部不做样式隔离：页面上过于宽泛的全局样式（例如 `button { … }`）也会作用到元素内部。需要隔离时，可以自己创建一个 shadow root，把主题 CSS 和 AGX 元素一起放进去（`setDefaultAgent` 的刷新不会进入 shadow root，请使用 `<agx-provider>` 或显式 `.agent`）。

**为什么 `<agx-provider agent="...">` 不起作用？**
`agent` 只有 property，没有 attribute。请用 JS 赋值或框架的 property 绑定（§6.4）。

**设置了 agent，元素却是空的？**
检查：是否调用了 `defineAGXElements()`；元素是否位于正确的 `<agx-provider>` 中；`<agx-message>` 等元素的 ID attribute 是否正确；`<agx-chat>` 内是否已有子元素（有子元素时它不会生成默认结构）。

**我写在元素上的 `class` 不见了？**
见 §4.5：渲染时设置 `class` 的元素会覆盖宿主的 `class`。请改用标签选择器 / `id`，或包一层容器。

**`prefix` 选项的限制**
`defineAGXElements({ prefix: 'my' })` 只会把顶层标签注册为 `my-*`，但当前实现中：

- 元素内部生成的子元素（`<agx-chat>` 生成的 list / composer，列表生成的 `<agx-message>`，消息中的 `<agx-tool-call>`、`<agx-ui>`、`<agx-activity>`，`<agx-ui>` 中的 `<agx-form>` 等）**仍然使用 `agx-` 标签**，所以还需要同时调用一次不带 prefix 的 `defineAGXElements()`；
- agent 查找固定使用 `closest('agx-provider')`，**`<my-provider>` 不会被识别**。请使用 `<agx-provider>`，或给元素显式设置 `.agent`。

**SSR 能用吗？**
本模块在顶层定义了继承 `HTMLElement` 的类，因此在没有 DOM 的环境（Node）中**导入就会报错**。请只在客户端导入，例如在 `useEffect` / `onMounted` 中 `await import('@agx-js/web-components')`，或在 Nuxt / Next 中使用仅客户端渲染的组件。服务端输出 `<agx-chat></agx-chat>` 标签本身没有问题，元素会在客户端注册后升级。

**如何清理？**
元素从 DOM 中移除时会自动取消订阅（`disconnectedCallback`），`<agx-composer>` 会销毁其控制器，`<agx-tool-call>` 会清除计时器，`<agx-message-list>` 会断开 `MutationObserver`。重新插入时会重新订阅。`<agx-form>` 移除后保留控制器（以便移动元素时不丢失输入）。`registerToolRenderer` / `registerUIRenderer` 返回注销函数；`setDefaultAgent(undefined)` 清除默认 agent。agent 本身的销毁（`agent.destroy()`）由你负责。自定义元素在浏览器中无法取消注册。

**和 React / Vue 渲染器的差异**
渲染器注册只支持精确名称匹配；Web Components 版本的进度条没有 `aria-valuenow`；工具卡片分节标题固定为英文。

## 8. 相关文档

- 内部实现：[08 · 渲染器](../technical/08-renderers.md)（§4 Web Components、vdom 算法）、[07 · Experience 层](../technical/07-experience-layer.md)、[11 · 扩展](../technical/11-extending.md)
- 同级文档：[core.md](./core.md)、[protocol-agui.md](./protocol-agui.md)、[experience.md](./experience.md)、[react.md](./react.md)、[vue.md](./vue.md)、[devtools.md](./devtools.md)、[theme.md](./theme.md)
- 示例：`examples/playground`（同一个 agent 同时由 React、Vue、Web Components 渲染）
