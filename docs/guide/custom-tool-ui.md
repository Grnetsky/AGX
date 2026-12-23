# 自定义工具调用 UI

默认情况下，每个工具调用都渲染成同一种可折叠的卡片。实际产品中，你通常希望某些工具有专门的展示：搜索显示结果列表，图表工具显示图表，删除操作显示醒目的确认框……

AGX 提供三个层级的定制方式，按改动由小到大排列：

| 方式 | 适用场景 |
|---|---|
| [1. 只改样式](#_1-只改样式) | 调整颜色、间距、图标 |
| [2. 按工具名替换组件](#_2-按工具名替换组件) | 某个工具需要完全不同的 UI（**最常用**） |
| [3. 用 Experience 自由布局](#_3-用-experience-自由布局) | 工具 UI 不在消息流里，例如放在侧边栏 |

## 效果

下面的演示中，`search_web` 工具被替换成了自定义的 `SearchCard` 组件。点击“🔍 搜索”对比一下；其它工具仍然使用默认卡片：

<ClientOnly>
  <LiveDemo custom-tools :show-events="false" height="460px" />
</ClientOnly>

## 1. 只改样式

默认卡片带有工具名和状态的 `data-*` 属性：

```html
<div class="agx-tool-call" data-tool="search_web" data-status="running">
  <div class="agx-tool-call__header">…</div>
  <div class="agx-tool-call__body">…</div>
</div>
```

所以用属性选择器就可以单独给某个工具、某个状态设置样式：

```css
.agx-tool-call[data-tool='search_web'] {
  border-color: #6d5ef6;
}
.agx-tool-call[data-tool='delete_file'][data-status='interrupted'] {
  border-color: var(--agx-danger);
  box-shadow: 0 0 0 3px rgb(220 38 38 / 0.15);
}
```

可用的 CSS 变量和类名见 [@agx-js/theme](../packages/theme.md)。

## 2. 按工具名替换组件

把一个 `工具名 → 组件` 的映射传给 Provider。自定义组件只接收一个 prop：`experience`（类型 `ToolExperience`）。

::: code-group

```vue [Vue · SearchCard.vue]
<script setup lang="ts">
import { computed } from 'vue'
import type { ToolExperience } from '@agx-js/experience'

const props = defineProps<{ experience: ToolExperience }>()
const t = computed(() => props.experience)
const query = computed(() => (t.value.arguments as { query?: string })?.query ?? '')
const results = computed(() => (t.value.result as { results?: { title: string; url: string }[] })?.results ?? [])
</script>

<template>
  <div class="search-card">
    <header>
      🔍 <span v-if="t.isStreamingArgs">正在生成查询…</span>
      <span v-else>搜索 <b>{{ query }}</b></span>
      <small>{{ t.statusLabel }}</small>
    </header>
    <div v-if="t.isRunning">加载中…</div>
    <ul v-else>
      <li v-for="r in results" :key="r.url"><a :href="r.url">{{ r.title }}</a></li>
    </ul>
    <p v-if="t.error">
      {{ t.error.message }} <button v-if="t.canRetry" @click="t.retry()">重试</button>
    </p>
  </div>
</template>
```

```vue [Vue · 注册]
<script setup lang="ts">
import { AgentProvider, AgentChat } from '@agx-js/vue'
import SearchCard from './SearchCard.vue'
import DbCard from './DbCard.vue'
import { agent } from './agent'

const components = {
  tools: {
    search_web: SearchCard, // 精确匹配
    'db.*': DbCard,         // 前缀通配：db.query、db.insert…
  },
}
</script>

<template>
  <AgentProvider :agent="agent" :components="components">
    <AgentChat />
  </AgentProvider>
</template>
```

```tsx [React]
import type { ToolExperience } from '@agx-js/experience'
import { AgentProvider, AgentChat } from '@agx-js/react'

function SearchCard({ experience: t }: { experience: ToolExperience }) {
  if (t.isStreamingArgs) return <div>正在生成查询… {t.argumentsText}</div>
  if (t.isRunning) return <div>搜索中：{(t.arguments as { query: string }).query}</div>
  if (t.error) return <div>失败：{t.error.message} <button onClick={() => t.retry()}>重试</button></div>
  const { results = [] } = (t.result ?? {}) as { results?: { title: string; url: string }[] }
  return (
    <ul>
      {results.map((r) => <li key={r.url}><a href={r.url}>{r.title}</a></li>)}
    </ul>
  )
}

export const App = () => (
  <AgentProvider agent={agent} components={{ tools: { search_web: SearchCard } }}>
    <AgentChat />
  </AgentProvider>
)
```

```ts [Web Components]
import { registerToolRenderer } from '@agx-js/web-components'

// 工厂函数在每次更新时都会被调用：缓存元素，只更新内容
const cache = new Map<string, HTMLElement>()
const off = registerToolRenderer('search_web', (exp) => {
  let el = cache.get(exp.id)
  if (!el) cache.set(exp.id, (el = document.createElement('div')))
  el.className = 'search-card'
  el.textContent = exp.isRunning ? '搜索中…' : exp.resultText
  return el
})
// off() 注销
```

:::

### 匹配规则

| 渲染器 | 匹配顺序 |
|---|---|
| React / Vue（`components.tools`） | 精确匹配 → 前缀通配（`db.*`）→ `*` → 默认卡片 |
| Web Components（`registerToolRenderer`） | 仅精确匹配 → 默认卡片 |

::: warning 把 `'*'` 写在最后
当前实现会把 `'*'` 也当作“前缀为空的通配符”，并按对象的声明顺序查找前缀通配。如果 `'*'` 声明在 `'db.*'` 之前，`db.query` 会匹配到 `'*'`。所以请始终把 `'*'` 放在映射的最后一项。
:::

`ui` 映射（生成式 UI，按 `type` 匹配）的规则相同。

### `ToolExperience` 常用字段

| 用途 | 字段 |
|---|---|
| 基本信息 | `id` `name` `title` `status` `statusLabel` `origin` |
| 参数 | `arguments`（已解析，流式中也会尽量解析）· `argumentsText`（原始文本）· `isStreamingArgs` |
| 运行 | `isRunning` `isDone` `duration`（毫秒，运行中为 `undefined`）`attempts` |
| 结果 | `result` `resultText` `hasResult` `error` |
| 审批 | `canApprove` `canReject` `approval` `interrupt` |
| 操作 | `approve()` `reject(reason?)` `cancel()` `retry()`；或遍历 `actions` 渲染按钮 |
| 生成式 UI | `ui` |

完整定义见 [@agx-js/experience](../packages/experience.md)。

::: warning 替换后默认行为也没有了
自定义组件会完全替换默认卡片，折叠/展开、审批按钮、耗时显示都需要自己实现。审批按钮最简单的写法是直接渲染 `actions`：

```vue
<button v-for="a in t.actions" :key="a.type" :disabled="a.disabled" @click="a.run()">{{ a.label }}</button>
```

React 中显示实时耗时可以配合 `useTicker(t.isRunning)`。
:::

### 兜底组件

用 `*` 统一替换所有工具的卡片，再在内部对个别工具做特殊处理：

```ts
components: { tools: { '*': MyToolCard } }
```

## 3. 用 Experience 自由布局

工具 UI 不一定要出现在消息流里。用 `useToolExperience` 可以在任何位置订阅某个工具调用：

::: code-group

```vue [Vue]
<script setup lang="ts">
import { useToolCalls, useToolExperience } from '@agx-js/vue'
import { computed } from 'vue'

// 侧边栏：显示最近一次工具调用
const toolCalls = useToolCalls()
const lastId = computed(() => toolCalls.value.at(-1)?.id ?? '')
const t = useToolExperience(lastId)
</script>

<template>
  <aside v-if="t">{{ t.title }} · {{ t.statusLabel }}</aside>
</template>
```

```tsx [React]
import { useToolCalls, useToolExperience } from '@agx-js/react'

function Sidebar() {
  const toolCalls = useToolCalls()
  const last = toolCalls.at(-1)
  return last ? <ToolStatus id={last.id} /> : null
}

function ToolStatus({ id }: { id: string }) {
  const t = useToolExperience(id)
  return t ? <aside>{t.title} · {t.statusLabel}</aside> : null
}
```

```ts [原生 / 其他框架]
import { createToolExperience } from '@agx-js/experience'

const store = createToolExperience({ agent, toolCallId: 'call_1' })
const off = store.subscribe(() => {
  const t = store.getSnapshot()
  el.textContent = t ? `${t.title} · ${t.statusLabel}` : ''
})
// 不再需要时：off(); store.destroy()
```

:::

如果只是想把默认的消息流隐藏掉工具卡片、在别处展示，可以结合 `AgentMessageList` 的选项，具体见各渲染器文档。
