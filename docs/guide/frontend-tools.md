# 前端工具与人工审批

Agent 不只能调用后端工具。很多操作只能在浏览器里完成：读取页面状态、调用浏览器 API、让用户确认一个危险操作、请用户填写一份表单……AGX 把这些统一成**前端工具**和**中断（interrupt）**两种机制。

在[在线演示](./playground.md)里，点击“🌤️ 前端工具”和“🗑️ 删除（需审批）”可以分别看到这两种机制的实际效果。

## 前端工具

用 `agent.registerTool()` 注册。注册后，工具的名称、描述和参数 schema 会在每次 Run 时发送给后端，后端的模型就可以调用它：

```ts
const unregister = agent.registerTool<{ city: string }>({
  name: 'get_weather',
  description: '查询城市天气',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
  },
  handler: async ({ city }, ctx) => {
    ctx.reportProgress(0.3, `正在查询 ${city}…`)   // 显示为一个活动进度
    const res = await fetch(`/api/weather?city=${city}`, { signal: ctx.signal })
    return res.json()                              // 返回值就是工具结果
  },
})
```

工具被调用时，AGX 会依次做这些事：

1. 等参数流式生成完成，解析出 `args`
2. 如需审批，先创建一个审批中断，Run 进入 `waiting`
3. 执行 `handler`，期间可以通过 `ctx.signal` 响应取消
4. 把返回值（或错误）作为工具结果写回
5. 所有前端工具都完成后，**自动续跑 Run**，把结果发回给后端

### 选项

| 选项 | 类型 | 说明 |
|---|---|---|
| `name` | `string` | 工具名，必填 |
| `description` | `string` | 给模型看的描述 |
| `parameters` | `object` | 参数的 JSON Schema |
| `handler` | `(args, ctx) => Result \| Promise<Result>` | 执行函数。省略时，工具会一直等待 `TOOL_RESULT` 命令（例如由你的 UI 提交结果） |
| `requiresApproval` | `boolean \| (args) => boolean` | 执行前是否需要人工审批 |
| `approvalMessage` | `string \| (args) => string` | 审批时显示的提示 |
| `render` | `ToolRenderSpec \| (args) => ToolRenderSpec` | 先渲染生成式 UI（如表单），用户提交的值作为工具结果 |
| `followUp` | `boolean` | 完成后是否自动续跑，默认 `true` |
| `timeout` | `number` | handler 超时时间（毫秒） |

`ctx`（`ToolExecutionContext`）提供 `toolCallId`、`signal`、`getState()`、`toolCall` 和 `reportProgress(progress, message?)`。

### 在组件里注册

React 和 Vue 提供了随组件挂载/卸载自动注册/注销的写法：

::: code-group

```tsx [React]
import { useAgentTool } from '@agx-js/react'

function WeatherTool() {
  useAgentTool<{ city: string }>({
    name: 'get_weather',
    parameters: { type: 'object', properties: { city: { type: 'string' } } },
    // handler 里用到的闭包变量总是最新的，不需要 useCallback
    handler: async ({ city }) => ({ city, temperature: 21 }),
  })
  return null
}
```

```ts [Vue]
import { useAgentTool } from '@agx-js/vue'

// 在 setup 中调用
useAgentTool<{ city: string }>({
  name: 'get_weather',
  parameters: { type: 'object', properties: { city: { type: 'string' } } },
  handler: async ({ city }) => ({ city, temperature: 21 }),
})
```

:::

前端工具注册在 core 上，所以用 React 注册的工具，Vue 和 Web Components 渲染的界面里同样可用。

## 执行前审批

```ts
agent.registerTool<{ path: string }>({
  name: 'delete_file',
  requiresApproval: true,
  approvalMessage: ({ path }) => `确定要删除 ${path} 吗？`,
  handler: async ({ path }) => fs.delete(path),
})
```

调用时工具卡片会显示“允许 / 拒绝”按钮（默认组件已内置）。在自定义 UI 中也可以直接发命令：

```ts
agent.dispatch({ type: 'TOOL_APPROVE', toolCallId })
agent.dispatch({ type: 'TOOL_REJECT', toolCallId, reason: '用户拒绝' })
```

或者使用 `ToolExperience` 上的 `approve()` / `reject()`。被拒绝时，handler 不会执行，拒绝信息会作为结果返回给 Agent。

也可以按参数动态决定是否需要审批：

```ts
requiresApproval: ({ path }) => path.startsWith('/prod/')
```

## 生成式 UI：让用户填写结果

`render` 让工具先展示一份 UI，用户提交的值直接成为工具结果：

```ts
agent.registerTool({
  name: 'collect_contact',
  description: '请用户填写联系方式',
  render: {
    type: 'form',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string', title: '姓名' },
        email: { type: 'string', title: '邮箱', format: 'email' },
      },
      required: ['name', 'email'],
    },
  },
})
```

默认组件会渲染这份表单并完成校验。表单 schema 支持的字段见 [@agx-js/experience · Form](../packages/experience.md)。

## 后端发起的中断

除了前端工具审批，后端 Agent 也可以主动暂停 Run，等待人工输入（例如 LangGraph 的 `interrupt()`）。AG-UI 中通过 `RUN_FINISHED` 的 `outcome: { type: 'interrupt', interrupts: [...] }` 表达，AGX 会把它们变成 `state.interrupts` 中的待处理项，Run 进入 `waiting`。

处理中断：

```ts
// 同意 / 提交一个值
agent.dispatch({ type: 'INTERRUPT_RESOLVE', interruptId, result: 'approve' })
// 取消
agent.dispatch({ type: 'INTERRUPT_CANCEL', interruptId })
```

`INTERRUPT_RESOLVE` 之后，AGX 会带上 `resume` 信息重新发起 Run，后端从中断处继续。

渲染待处理的中断：

::: code-group

```tsx [React]
import { AgentInterrupts } from '@agx-js/react'
// AgentChat 内已经包含；单独放在弹窗里时：
<Modal><AgentInterrupts /></Modal>
```

```vue [Vue]
<script setup lang="ts">
import { usePendingInterrupts } from '@agx-js/vue'
const pending = usePendingInterrupts()
</script>
```

:::

后端需要发出的事件格式见 [@agx-js/protocol-agui](../packages/protocol-agui.md)。

## 测试

不需要 UI 和后端就可以测试前端工具：

```ts
import { createTestAgent, fixtures } from '@agx-js/core'
import { expect, it } from 'vitest'

it('needs approval before deleting', () => {
  const agent = createTestAgent()
  agent.registerTool({ name: 'delete_file', requiresApproval: true, handler: async () => ({ ok: true }) })
  agent.receive(fixtures.toolCall('t1', 'delete_file', { path: '/a' }))
  expect(agent.getState().toolCalls.t1.status).toBe('interrupted')
})
```

更多测试工具见 [@agx-js/core · 测试](../packages/core.md)。
