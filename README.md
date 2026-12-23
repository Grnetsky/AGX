# AGX — Agent Experience Layer

> **AGX is an agent experience layer that decouples agent protocols, state, and interaction logic from UI frameworks.**
>
> Protocol → State → Experience → Renderer. Agent capabilities are implemented once; UIs are implemented many times.

See [`docs/spec.md`](docs/spec.md) for the full design, and [`docs/technical/`](docs/technical/README.md) for implementation docs (中文技术文档：架构、状态模型、reducer、运行时、协议、渲染器、算法、扩展指南).

## Packages

| Package | What it does |
| --- | --- |
| `@agx-js/core` | Framework-free runtime: AGX events, pure reducer, store, commands, middleware, client tools, HITL, replay, testing utilities. Runs in Browser / Node / RN / SSR. |
| `@agx-js/protocol-agui` | AG-UI 1.x adapter: HTTP + SSE (`AGUIAdapter`), any async-iterable transport (`AGUIStreamAdapter`), `@ag-ui/client` bridge (`AGUIClientAdapter`). |
| `@agx-js/experience` | State → Experience models (tool, message, interrupt, form, composer, activity, task, progress, errors, generative UI), i18n labels (en / zh-CN), safe markdown AST. |
| `@agx-js/react` | Hooks (`useSyncExternalStore`) + default components. |
| `@agx-js/vue` | Composables + default components (Vue 3, render functions). |
| `@agx-js/web-components` | `<agx-chat>`, `<agx-message-list>`, `<agx-composer>`, `<agx-tool-call>`… for any framework or plain HTML. |
| `@agx-js/devtools` | Event timeline, state inspector, Session → Run tree, time-travel replay, Redux DevTools bridge, drop-in panel. |
| `@agx-js/theme` | Shared `agx-*` stylesheet with CSS variables, light/dark. |

## Minimal usage

```ts
import { createAgent } from '@agx-js/core'
import { AGUIAdapter } from '@agx-js/protocol-agui'

const agent = createAgent({ adapter: new AGUIAdapter({ url: '/api/agui' }) })
await agent.connect()
```

```tsx
// React
import '@agx-js/theme/agx.css'
import { AgentProvider, AgentMessageList, AgentComposer } from '@agx-js/react'

<AgentProvider agent={agent}>
  <AgentMessageList />
  <AgentComposer />
</AgentProvider>
```

```ts
// Vue
app.use(AGXPlugin, { agent })   // then <AgentMessageList /> <AgentComposer />
```

```html
<!-- Web Components -->
<agx-provider id="p"><agx-chat></agx-chat></agx-provider>
<script type="module">
  import { defineAGXElements } from '@agx-js/web-components'
  defineAGXElements()
  document.getElementById('p').agent = agent
</script>
```

### Commands (UI → AGX → Agent)

```ts
agent.dispatch({ type: 'MESSAGE_SEND', payload: { content: '你好' } })
agent.dispatch({ type: 'TOOL_CANCEL', toolCallId })
agent.dispatch({ type: 'INTERRUPT_RESOLVE', interruptId, result: 'approve' })
agent.dispatch({ type: 'RUN_RETRY' })
```

### Frontend tools with approval

```ts
agent.registerTool({
  name: 'delete_file',
  requiresApproval: true,
  approvalMessage: (a) => `Delete ${a.path}?`,
  handler: async ({ path }) => fs.delete(path),
})
// the agent calls it → AGX raises an approval interrupt → executes → continues the run
```

### Headless experiences

```ts
import { createToolExperience } from '@agx-js/experience'
const exp = createToolExperience({ agent, toolCallId: 'tool_123' })
exp.getSnapshot() // { status: 'running', name: 'search', canCancel: true, actions: [{ type: 'cancel', run() }] }
```

### Testing without UI

```ts
import { createTestAgent, fixtures } from '@agx-js/core'
const agent = createTestAgent()
agent.receive(fixtures.toolCall('t1', 'search', { q: 'agx' }))
expect(agent.getState().toolCalls.t1.status).toBe('running')
```

## Development

```bash
pnpm install
pnpm test          # vitest, all packages
pnpm typecheck
pnpm build         # tsup (ESM + CJS) + tsc declarations

pnpm dev:server       # zero-dependency AG-UI SSE server on :8787
pnpm dev:playground   # one agent rendered by React + Vue + Web Components side by side
```

The playground runs the demo agent in-browser by default (switch "Transport" to use the HTTP server).
Try: `search AG-UI`, `delete the report` / `删除报告`, `fill a form`, `weather in Paris`, `make a plan`, `fail`.
`?prompt=...&lang=zh&theme=dark` deep-links work. Click the **AGX** button (bottom-left) for devtools.
