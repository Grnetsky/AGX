// @vitest-environment jsdom
import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { createTestAgent, fixtures, type Agent } from '@agx-js/core'
import { AgentComposer, AgentMessageList, AgentProvider, AGXToolCall, useAgentMessages, useAgentStatus, useToolCalls } from '@agx-js/vue'

function withAgent(agent: Agent, child: () => ReturnType<typeof h>, components?: Record<string, unknown>) {
  return mount(defineComponent({ setup: () => () => h(AgentProvider, { agent, components }, { default: child }) }), { attachTo: document.body })
}

describe('@agx-js/vue', () => {
  it('composables track agent state', async () => {
    const agent = createTestAgent()
    const Probe = defineComponent({
      setup() {
        const messages = useAgentMessages()
        const tools = useToolCalls()
        const status = useAgentStatus()
        return () => h('div', { 'data-testid': 'probe' }, `${status.value}|${messages.value.length}|${tools.value.length}`)
      },
    })
    const w = withAgent(agent, () => h(Probe))
    expect(w.text()).toBe('idle|0|0')
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'x', {})])
    await nextTick()
    expect(w.text()).toBe('running|1|1')
    w.unmount()
  })

  it('renders messages, tool calls and markdown identically to React', async () => {
    const agent = createTestAgent()
    const w = withAgent(agent, () => h(AgentMessageList))
    expect(w.find('.agx-message-list__empty').exists()).toBe(true)
    agent.receive([
      { type: 'MESSAGE_ADDED', payload: { message: { id: 'u', role: 'user', content: 'hello' } } },
      ...fixtures.runStarted('r1'),
      ...fixtures.text('m1', 'Some **bold** text'),
      ...fixtures.toolCall('t1', 'search_web', { q: 1 }, { messageId: 'm1', result: 'ok' }),
      ...fixtures.runFinished('r1'),
    ])
    await nextTick()
    expect(w.find('.agx-message[data-role="assistant"] strong').text()).toBe('bold')
    expect(w.find('.agx-tool-call').attributes('data-status')).toBe('completed')
    expect(w.find('.agx-tool-call').text()).toContain('Search web')
    w.unmount()
  })

  it('handles approvals', async () => {
    const agent = createTestAgent({ handler: async () => {} })
    agent.receive([
      ...fixtures.runStarted('r1'),
      ...fixtures.interrupt({ id: 'i1', message: '是否执行删除操作？', actions: ['approve', 'reject'] }),
      ...fixtures.runFinished('r1'),
    ])
    const w = withAgent(agent, () => h(AgentMessageList))
    await nextTick()
    expect(w.find('.agx-interrupt').text()).toContain('是否执行删除操作？')
    await w.find('[data-action="approve"]').trigger('click')
    await flushPromises()
    expect(agent.getState().interrupts.i1!.status).toBe('resolved')
    w.unmount()
  })

  it('composer sends on Enter', async () => {
    const agent = createTestAgent({ handler: async () => {} })
    const w = withAgent(agent, () => h(AgentComposer))
    const ta = w.find('textarea')
    await ta.setValue('hi vue')
    await ta.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(agent.mock.runRequests[0]!.messages[0]!.content).toEqual([{ type: 'text', text: 'hi vue' }])
    w.unmount()
  })

  it('custom tool renderer', async () => {
    const agent = createTestAgent()
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'weather', { city: 'Paris' })])
    const Weather = defineComponent({
      props: ['experience'],
      setup: (p) => () => h('div', { class: 'w' }, `Weather in ${(p.experience as { arguments: { city: string } }).arguments.city}`),
    })
    const w = withAgent(agent, () => h(AGXToolCall, { toolCallId: 't1' }), { tools: { weather: Weather } })
    await nextTick()
    expect(w.find('.w').text()).toBe('Weather in Paris')
    w.unmount()
  })
})
