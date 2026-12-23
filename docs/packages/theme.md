# @agx-js/theme

> React、Vue、Web Components 三个渲染器共享的默认样式表（`agx-*` 类名 + CSS 变量，支持亮 / 暗色），以及在 JS 中设置主题变量的小工具。

## 1. 概述

三个渲染器输出**相同的 DOM 结构与 `agx-*` 类名**，状态用 `data-status` / `data-role` / `data-type` 等属性表达（见 [08 · 渲染器 §1](../technical/08-renderers.md)）。因此一份样式表 `@agx-js/theme/agx.css` 同时适用于三者。

| 内容 | 入口 |
|---|---|
| 样式表（约 950 行，无依赖） | `@agx-js/theme/agx.css` |
| 主题变量类型 | `AGXThemeTokens` |
| 变量 → CSS 自定义属性映射 | `themeToCSSVariables(tokens)` |
| 在元素 / 根节点上应用变量 | `applyTheme(tokens, element?)` |
| 预置强调色 | `presets` |

渲染器包**不会**自动引入样式，需要应用自行导入；也可以完全不用它，基于相同的类名编写自己的样式。

## 2. 安装

```bash
pnpm add @agx-js/theme
```

```ts
// 应用入口，导入一次即可
import '@agx-js/theme/agx.css'
```

- `package.json` 中 `exports['./agx.css']` 指向样式表；`sideEffects: ["*.css"]`，打包器不会把 CSS 导入摇树掉。
- JS 部分（`applyTheme` 等）提供 ESM 与 CJS，无运行时依赖。
- 不使用打包器时可以直接 `<link rel="stylesheet" href="node_modules/@agx-js/theme/agx.css">`。

## 3. 快速开始

```tsx
import '@agx-js/theme/agx.css'
import { applyTheme, presets } from '@agx-js/theme'
import type { Agent } from '@agx-js/core'
import { AgentProvider, AgentMessageList, AgentComposer } from '@agx-js/react'

// 品牌色 + 小圆角，写到 <html> 上
applyTheme({ ...presets.emerald, radius: '6px' })

// 强制暗色（不设置则跟随系统 prefers-color-scheme）
document.documentElement.dataset.agxTheme = 'dark'

export function App({ agent }: { agent: Agent }) {
  return (
    <AgentProvider agent={agent}>
      <AgentMessageList />
      <AgentComposer />
    </AgentProvider>
  )
}
```

纯 CSS 方式等价于：

```css
:root {
  --agx-accent: #059669;
  --agx-radius: 6px;
}
```

## 4. 核心概念

### 4.1 CSS 变量

所有颜色、圆角、间距、字体都通过 `--agx-*` 自定义属性引用。在任意祖先元素上覆盖即可生效，作用范围即该元素的子树。

### 4.2 亮 / 暗色的激活方式

样式表中有三组规则：

| 选择器 | 作用 |
|---|---|
| `:root, [data-agx-theme='light']` | 定义全部变量的亮色默认值 |
| `@media (prefers-color-scheme: dark) { :root:not([data-agx-theme='light']) { … } }` | 系统为暗色时，`<html>` 自动切换暗色调色板 |
| `[data-agx-theme='dark']` | 任意元素上强制暗色 |

因此：

- **跟随系统**：什么都不做。
- **强制暗色**：`<html data-agx-theme="dark">`，或在某个容器上加 `data-agx-theme="dark"`。
- **强制亮色**：`<html data-agx-theme="light">`（同时阻止系统暗色）；在容器上加 `data-agx-theme="light"` 也会恢复整套亮色值。
- 没有基于 class 的开关（如 `.dark`）；需要时请自行把 `.dark` 映射为该属性，或复制暗色变量。

暗色只覆盖**颜色类**变量（背景、文字、边框、强调色和语义色及其 soft 版本）；字体、圆角、间距、阴影等保持不变。

### 4.3 派生变量

`--agx-user-bubble: var(--agx-accent)`、`--agx-user-text: var(--agx-accent-contrast)`、`--agx-focus`（基于 accent 的 `color-mix`）是**派生变量**。CSS 规定 `var()` 在声明它的元素上求值后再被继承，所以：

- 在 `:root` 上覆盖 `--agx-accent` → 派生变量跟着变（同一元素上重新计算）。
- 在**子容器**上覆盖 `--agx-accent` → 子容器继承的是 `:root` 上已经算好的旧值，用户气泡和焦点环**不会**变。需要同时覆盖 `--agx-user-bubble`、`--agx-user-text`、`--agx-focus`、`--agx-accent-soft`（见 6.5）。

### 4.4 样式作用范围

基础排版（字体、字号、行高、文字颜色、`box-sizing`）只作用于以下根类：`.agx-root`、`.agx-message-list`、`.agx-composer`、`.agx-tool-call`、`.agx-interrupt`、`.agx-form`、`.agx-activity`、`.agx-task`、`.agx-error`、`.agx-status`。设置背景色的只有 `.agx-chat`（`var(--agx-bg)`），页面本身的背景需要自行设置。

## 5. API 参考

### 5.1 JS 导出（`src/index.ts`）

| 导出 | 类型 |
|---|---|
| `AGXThemeTokens` | 接口 |
| `themeToCSSVariables` | 函数 |
| `applyTheme` | 函数 |
| `presets` | 常量 |

#### `AGXThemeTokens`

所有字段可选，值为任意 CSS 值字符串。

| 字段 | 对应 CSS 变量 |
|---|---|
| `accent` | `--agx-accent` |
| `accentContrast` | `--agx-accent-contrast` |
| `bg` | `--agx-bg` |
| `surface` | `--agx-surface` |
| `surface2` | `--agx-surface-2` |
| `border` | `--agx-border` |
| `text` | `--agx-text` |
| `textMuted` | `--agx-text-muted` |
| `success` | `--agx-success` |
| `warning` | `--agx-warning` |
| `danger` | `--agx-danger` |
| `radius` | `--agx-radius` |
| `radiusSm` | `--agx-radius-sm` |
| `gap` | `--agx-gap` |
| `font` | `--agx-font` |
| `fontMono` | `--agx-font-mono` |
| `fontSize` | `--agx-font-size` |
| `userBubble` | `--agx-user-bubble` |
| `userText` | `--agx-user-text` |

未包含的变量（`--agx-line-height`、`--agx-accent-soft`、`--agx-*-soft`、`--agx-assistant-bubble`、`--agx-shadow`、`--agx-focus`、`--agx-transition`）只能用 CSS 或 `style.setProperty` 设置。

#### `themeToCSSVariables(tokens)`

```ts
function themeToCSSVariables(tokens: AGXThemeTokens): Record<string, string>
```

返回 `{ '--agx-accent': '…', … }`，跳过值为 `undefined` 的字段。可直接用作 React / Vue 的内联 `style` 对象，或拼成 CSS 文本（SSR）。

```ts
themeToCSSVariables({ accent: '#7c3aed', radiusSm: '2px' })
// { '--agx-accent': '#7c3aed', '--agx-radius-sm': '2px' }
```

#### `applyTheme(tokens, element?)`

```ts
function applyTheme(
  tokens: AGXThemeTokens,
  element?: { style: { setProperty(name: string, value: string): void } },
): void
```

| 参数 | 说明 |
|---|---|
| `tokens` | 要设置的变量 |
| `element` | 目标元素；缺省为 `document.documentElement`。无 `document`（SSR / Node）且未传元素时静默返回 |

对每个变量调用 `element.style.setProperty`，即写入**内联样式**（优先级高于样式表，包括暗色规则）。不会移除之前设置的其它变量。

#### `presets`

```ts
const presets: {
  indigo:  { accent: '#4f46e5' }  // 与默认亮色 accent 相同
  violet:  { accent: '#7c3aed' }
  emerald: { accent: '#059669' }
  rose:    { accent: '#e11d48' }
  slate:   { accent: '#334155' }
}
```

每个预设只包含 `accent`，可与其它字段展开合并：`{ ...presets.rose, radius: '4px' }`。

### 5.2 CSS 自定义属性（完整列表）

“暗色”列为 `[data-agx-theme='dark']` 与系统暗色时的值；“—” 表示暗色下不覆盖，沿用亮色值。

| 变量 | 亮色默认值 | 暗色 | 用途 |
|---|---|---|---|
| `--agx-font` | `ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei', sans-serif` | — | 正文字体 |
| `--agx-font-mono` | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | — | 代码、工具名、错误码 |
| `--agx-font-size` | `14px` | — | 基础字号 |
| `--agx-line-height` | `1.6` | — | 基础行高 |
| `--agx-bg` | `#ffffff` | `#141518` | 主背景（chat、composer、输入框、按钮、UI 卡片） |
| `--agx-surface` | `#f7f7f8` | `#1c1d21` | 次级背景（工具调用、活动、代码块） |
| `--agx-surface-2` | `#eeeff1` | `#26272c` | 第三级背景（徽标、chip、行内代码、按钮 hover、进度条轨道） |
| `--agx-border` | `#e2e3e7` | `#303139` | 边框、分隔线 |
| `--agx-text` | `#1b1c1f` | `#ececf1` | 正文 |
| `--agx-text-muted` | `#6b6f7b` | `#9a9cab` | 次要文字、占位符、图标 |
| `--agx-accent` | `#4f46e5` | `#8b85ff` | 强调色（主按钮、焦点、链接、进度条、运行中状态） |
| `--agx-accent-contrast` | `#ffffff` | `#0f0f14` | 强调色上的文字 |
| `--agx-accent-soft` | `#eef0ff` | `#24234a` | 运行中 / 待处理徽标背景 |
| `--agx-success` | `#15803d` | `#4ade80` | 成功色 |
| `--agx-success-soft` | `#e8f6ec` | `#14301f` | 成功徽标背景 |
| `--agx-warning` | `#b45309` | `#fbbf24` | 警告色（中断、等待） |
| `--agx-warning-soft` | `#fff6e5` | `#33280e` | 中断卡片、等待徽标背景 |
| `--agx-danger` | `#c62828` | `#f87171` | 危险色（错误、必填星号、危险按钮） |
| `--agx-danger-soft` | `#fdecec` | `#3a1717` | 错误条、错误徽标背景 |
| `--agx-user-bubble` | `var(--agx-accent)` | — | 用户消息气泡背景 |
| `--agx-user-text` | `var(--agx-accent-contrast)` | — | 用户消息文字 |
| `--agx-assistant-bubble` | `transparent` | — | 助手消息背景 |
| `--agx-radius` | `10px` | — | 卡片圆角（composer 为该值 + 4px） |
| `--agx-radius-sm` | `6px` | — | 按钮、输入框、代码块圆角 |
| `--agx-gap` | `12px` | — | 消息列表间距与内边距、chat 底部内边距 |
| `--agx-shadow` | `0 1px 2px rgba(16, 24, 40, 0.06), 0 1px 3px rgba(16, 24, 40, 0.08)` | — | composer、UI 卡片阴影 |
| `--agx-focus` | `0 0 0 3px color-mix(in srgb, var(--agx-accent) 30%, transparent)` | — | 焦点环（`box-shadow`） |
| `--agx-transition` | `140ms ease` | — | 过渡时长与缓动 |

### 5.3 组件类名与状态属性

#### 通用

| 类名 / 选择器 | 说明 |
|---|---|
| `.agx-root` | 通用根（`AgentChat` 等会加上）；为子元素设置 `box-sizing: inherit` |
| `.agx-button` | 按钮；修饰符 `--primary`、`--danger`、`--ghost`、`--sm` |
| `.agx-badge[data-status]` | 状态徽标：`running`/`pending` 强调色，`completed` 成功色，`error` 危险色，`interrupted`/`waiting` 警告色 |
| `.agx-spinner` | 旋转加载图标（`currentColor`） |
| `.agx-code` | 代码 / JSON 块（工具参数、结果、未知 UI） |
| `.agx-typing` | 三个点的输入中指示器（`span` × 3） |
| `.agx-chip` | 附件 chip，内含删除 `button` |
| `.agx-input` | 输入框；`[aria-invalid='true']` 红框；`textarea.agx-input`、`input[type='checkbox'].agx-input` 有专门尺寸 |

#### 布局与状态

| 类名 | 元素 / 状态 |
|---|---|
| `.agx-chat` | `__footer`；内部 `.agx-message-list` 自动占满剩余高度 |
| `.agx-status[data-status]` | `__dot`；`running`/`connecting` 闪烁强调色，`waiting` 警告色，`idle`/`completed` 成功色，`error` 危险色 |
| `.agx-message-list` | `__empty` |
| `.agx-message[data-role][data-status]` | `__body`、`__text`（Markdown）、`__actions`（hover 时不透明）、`__image`、`__file` |

`data-role`：`user`（右对齐气泡）、`assistant`、`system`（斜体次要色）。`data-status`：`streaming`（最后一段文字后显示闪烁光标 `▍`）、`cancelled`（追加 ` ⏹`）。

#### 推理、工具、中断

| 类名 | 元素 / 状态 |
|---|---|
| `.agx-reasoning`（`<details>`） | `__text`；`[open]` 旋转箭头；`[data-streaming='true']` 摘要变强调色 |
| `.agx-tool-call[data-status][data-tool]` | `__header`、`__icon`、`__title`、`__name`、`__duration`、`__body`、`__section-label`、`__args`、`__result`、`__error`、`__actions`；`interrupted` 警告色边框、`error` 危险色边框 |
| `.agx-interrupt[data-status][data-type]` | `__title`、`__message`、`__result`、`__actions`；`resolved`/`cancelled` 变灰 |

`data-tool` 为工具名，样式表本身不使用，供自定义样式（见 6.3）。

#### 表单、生成式 UI、Composer

| 类名 | 元素 / 状态 |
|---|---|
| `.agx-ui[data-status][data-type]` | `__title`、`__description`、`__unknown`；`submitted` 去阴影、变为 surface 背景 |
| `.agx-form` | `__actions` |
| `.agx-field[data-type]` | `__label`、`__required`、`__description`、`__error`；`data-type='boolean'` 横向排列 |
| `.agx-composer` | `__input`、`__footer`、`__spacer`、`__attachments`；`:focus-within` 强调色边框 + 焦点环 |

#### 活动、任务、进度、错误

| 类名 | 元素 / 状态 |
|---|---|
| `.agx-activity[data-status][data-type]` | `__header`、`__title`、`__message`、`__items`、`__item-detail` |
| `.agx-progress` | `__bar`；`[data-indeterminate='true']` 无限循环动画 |
| `.agx-task` | `__header`、`__list`、`__item[data-status]`、`__check`、`__title`；`completed` 打勾 + 删除线，`running` 旋转，`error` 红色 |
| `.agx-error` | `__message`、`__code`、`__actions` |

#### 其它

- 动画：`agx-spin`、`agx-blink`、`agx-fade-in`、`agx-indeterminate`。`prefers-reduced-motion: reduce` 时，对 `.agx-root *`、`.agx-message`、`.agx-spinner`、`.agx-typing span`、`.agx-progress__bar` 关闭动画与过渡。
- 渲染器还会输出 `data-action`（按钮）、`data-message-id`、`data-source`（错误）、`data-lang` / `data-open`（Markdown 代码块），样式表不使用，可用于自定义样式与测试。

## 6. 场景示例

### 6.1 暗色模式切换

```ts
type Mode = 'light' | 'dark' | 'system'

export function setMode(mode: Mode) {
  const root = document.documentElement
  if (mode === 'system') delete root.dataset.agxTheme // 交给 prefers-color-scheme
  else root.dataset.agxTheme = mode
  localStorage.setItem('agx-mode', mode)
}

setMode((localStorage.getItem('agx-mode') as Mode | null) ?? 'system')
```

页面背景跟随主题：

```css
body {
  background: var(--agx-bg);
  color: var(--agx-text);
}
```

### 6.2 品牌色覆盖

```css
:root {
  --agx-accent: #e11d48;
  --agx-accent-soft: #ffe4ea;
}
/* 暗色单独调一档更亮的品牌色 */
[data-agx-theme='dark'] {
  --agx-accent: #fb7185;
  --agx-accent-soft: #3b1420;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-agx-theme='light']) {
    --agx-accent: #fb7185;
    --agx-accent-soft: #3b1420;
  }
}
```

这些规则需在 `agx.css` **之后**加载（选择器特异性相同，后者胜出）。如果用 `applyTheme` 设置 accent，它写的是内联样式，会同时覆盖亮色与暗色值；需要分别控制时请用 CSS。

### 6.3 按工具和状态定制样式

```css
/* 危险工具：红色左边框 */
.agx-tool-call[data-tool='delete_file'],
.agx-tool-call[data-tool='run_shell'] {
  border-left: 3px solid var(--agx-danger);
}

/* 搜索工具：自定义图标颜色 */
.agx-tool-call[data-tool='search'] .agx-tool-call__icon {
  color: var(--agx-accent);
}

/* 运行中的工具调用：微弱的强调背景 */
.agx-tool-call[data-status='running'] {
  background: color-mix(in srgb, var(--agx-accent) 6%, var(--agx-surface));
}

/* 已取消的消息淡化 */
.agx-message[data-status='cancelled'] .agx-message__body {
  opacity: 0.6;
}
```

### 6.4 在 JS 中使用变量

```ts
import { applyTheme, presets, themeToCSSVariables, type AGXThemeTokens } from '@agx-js/theme'

// 运行时切换品牌（例如多租户）
const tenantTheme: AGXThemeTokens = { ...presets.violet, radius: '4px', fontSize: '15px' }
applyTheme(tenantTheme)

// 只作用于某个元素
applyTheme(presets.rose, document.querySelector<HTMLElement>('#support-chat')!)

// SSR：生成内联 style 字符串
const css = Object.entries(themeToCSSVariables(tenantTheme))
  .map(([k, v]) => `${k}:${v}`)
  .join(';')
const html = `<div class="agx-root" style="${css}">…</div>`
```

React / Vue 中可直接作为内联样式：

```tsx
import { themeToCSSVariables } from '@agx-js/theme'

export function ScopedChat() {
  return <div className="agx-root" style={themeToCSSVariables({ accent: '#059669', userBubble: '#059669' })}>…</div>
}
```

### 6.5 把主题限定在某个容器

```html
<!-- 页面其余部分保持亮色，只有侧边栏聊天为暗色 -->
<aside class="support" data-agx-theme="dark">
  <agx-provider id="p"><agx-chat></agx-chat></agx-provider>
</aside>
```

```css
.support {
  --agx-accent: #0ea5e9;
  /* 派生变量需在同一容器上重新声明（见 4.3） */
  --agx-accent-soft: color-mix(in srgb, var(--agx-accent) 18%, var(--agx-bg));
  --agx-user-bubble: var(--agx-accent);
  --agx-user-text: var(--agx-accent-contrast);
  --agx-focus: 0 0 0 3px color-mix(in srgb, var(--agx-accent) 30%, transparent);
}
```

`data-agx-theme="dark"` 放在非 `<html>` 元素上时同样需要上面的派生变量声明，否则用户气泡仍使用 `<html>` 上的亮色 accent。

### 6.6 让自定义组件与主题一致

为渲染器注册的自定义工具 / UI 组件（见 [react](./react.md)、[vue](./vue.md)、[web-components](./web-components.md)）只需复用变量和通用类：

```css
.weather-card {
  display: flex;
  gap: var(--agx-gap);
  padding: 12px 14px;
  border: 1px solid var(--agx-border);
  border-radius: var(--agx-radius);
  background: var(--agx-surface);
  color: var(--agx-text);
  font-family: var(--agx-font);
  transition: border-color var(--agx-transition);
}
.weather-card:hover {
  border-color: var(--agx-accent);
}
.weather-card__temp {
  font-size: 1.6em;
  color: var(--agx-accent);
}
.weather-card__meta {
  color: var(--agx-text-muted);
  font-size: 12px;
}
```

```html
<div class="weather-card">
  <span class="weather-card__temp">23°</span>
  <span class="weather-card__meta">上海 · 多云</span>
  <span class="agx-badge" data-status="completed">已更新</span>
  <button class="agx-button agx-button--sm agx-button--primary">刷新</button>
</div>
```

## 7. 注意事项 / FAQ

- **没有样式？** 渲染器不自动导入 CSS，请确认导入了 `@agx-js/theme/agx.css`。Web Components 渲染在 light DOM 中，全局样式表可以直接作用。
- **子容器上改 accent，用户气泡没变。** 见 4.3，同时覆盖 `--agx-user-bubble` 等派生变量，或改在 `:root` 上。
- **`applyTheme` 之后暗色不生效。** 它写入内联样式，优先级高于 `[data-agx-theme='dark']` 规则。只在需要“亮暗通用”的变量（字体、圆角、间距）或已自行处理暗色时使用它。
- **覆盖顺序。** 自定义 CSS 与 `agx.css` 选择器特异性相同时，后加载者生效。
- **浏览器支持。** 使用了 `color-mix()`（按钮 hover、边框、焦点环）和 `field-sizing: content`（composer 自动增高，不支持时退化为 `max-height` 内滚动）。
- **DevTools 面板** 在 Shadow DOM 中使用独立深色样式，不受本主题影响。
- **Tailwind / 其它设计系统。** 可以把 Tailwind 的颜色映射到 `--agx-*`（如 `--agx-accent: theme(colors.indigo.600)`），或不导入 `agx.css`，直接基于类名和 `data-*` 属性编写样式。

## 8. 相关文档

- [08 · 渲染器](../technical/08-renderers.md) — 统一 DOM 约定与可访问性属性
- [07 · Experience 层](../technical/07-experience-layer.md) — `status`、`statusLabel` 等字段的来源
- [@agx-js/react](./react.md) · [@agx-js/vue](./vue.md) · [@agx-js/web-components](./web-components.md)
- [@agx-js/experience](./experience.md)
- [@agx-js/core](./core.md) · [@agx-js/protocol-agui](./protocol-agui.md)
- [@agx-js/devtools](./devtools.md)
