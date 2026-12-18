import { createApp, defineComponent, h } from 'vue'
import type { Agent } from '@agx-js/core'
import { AgentChat, AgentStatus, AgentTask, AGXPlugin } from '@agx-js/vue'

const App = defineComponent({
  setup: () => () =>
    h('div', { class: 'stack' }, [h('div', { class: 'bar' }, [h(AgentStatus)]), h(AgentTask), h(AgentChat)]),
})

export function mountVue(el: HTMLElement, agent: Agent) {
  createApp(App).use(AGXPlugin, { agent }).mount(el)
}
