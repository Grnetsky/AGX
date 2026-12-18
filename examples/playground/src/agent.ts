import { createAgent, loggingMiddleware, persistenceMiddleware, type Agent } from '@agx-js/core'
import { AGUIAdapter, AGUIStreamAdapter } from '@agx-js/protocol-agui'
// The very same scripted agent the Node server uses, but running in the browser.
// @ts-expect-error plain JS module shared with examples/server
import { runDemoAgent } from '../../shared/demo-agent.mjs'

export type Transport = 'browser' | 'http'

export function createPlaygroundAgent(transport: Transport): Agent {
  const adapter =
    transport === 'http'
      ? new AGUIAdapter({ url: 'http://localhost:8787/api/agui', healthCheckUrl: 'http://localhost:8787/health', retry: { attempts: 2, delay: 300 } })
      : new AGUIStreamAdapter({ run: (input, signal) => runDemoAgent(input, signal) })

  return createAgent({
    adapter,
    sessionId: `playground-${transport}`,
    // batch high-frequency streaming updates to one render per frame
    notify: (flush) => requestAnimationFrame(flush),
    middleware: [
      persistenceMiddleware({ storage: localStorage, key: `agx:playground:${transport}` }),
      ...(import.meta.env.DEV ? [loggingMiddleware({ logCommands: true })] : []),
    ],
  })
}
