import { createRoot } from 'react-dom/client'
import type { Agent } from '@agx-js/core'
import { AgentChat, AgentProvider, AgentStatus, AgentTask, useAgentContext, useAgentTool } from '@agx-js/react'

/** Frontend tool registered from React — yet usable by every renderer, because it lives in AGX core. */
function WeatherTool() {
  useAgentTool<{ city: string }>({
    name: 'get_weather',
    description: 'Get the current weather for a city (runs in the browser)',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    handler: async ({ city }, ctx) => {
      for (let i = 1; i <= 4; i++) {
        await new Promise((r) => setTimeout(r, 200))
        ctx.reportProgress(i / 4, `Fetching weather for ${city}…`)
      }
      const conditions = ['sunny', 'cloudy', 'light rain', 'windy']
      return { city, temperature: 12 + Math.round(Math.random() * 15), condition: conditions[Math.floor(Math.random() * conditions.length)] }
    },
  })
  useAgentContext('Current page', 'AGX playground')
  return null
}

function App() {
  return (
    <div className="stack">
      <div className="bar">
        <AgentStatus />
      </div>
      <AgentTask />
      <AgentChat composer={{ autoFocus: true }} />
      <WeatherTool />
    </div>
  )
}

export function mountReact(el: HTMLElement, agent: Agent) {
  createRoot(el).render(
    <AgentProvider agent={agent}>
      <App />
    </AgentProvider>,
  )
}
