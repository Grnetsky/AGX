// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestAgent, fixtures, type Agent } from '@agx-js/core'
import {
  AGXToolCall,
  AgentChat,
  AgentComposer,
  AgentMessageList,
  AgentProvider,
  useAgentStatus,
  useAgentTool,
  useMessages,
  useToolCalls,
  type AGXComponents,
} from '@agx-js/react'
import type { ReactNode } from 'react'

afterEach(cleanup)

function wrap(agent: Agent, ui: ReactNode, components?: AGXComponents) {
  return render(
    <AgentProvider agent={agent} components={components}>
      {ui}
    </AgentProvider>,
  )
}

describe('@agx-js/react hooks', () => {
  it('useMessages / useToolCalls / useAgentStatus follow state', () => {
    const agent = createTestAgent()
    function Probe() {
      const messages = useMessages()
      const tools = useToolCalls()
      const status = useAgentStatus()
      return (
        <div data-testid="probe">
          {status}|{messages.length}|{tools.length}
        </div>
      )
    }
    wrap(agent, <Probe />)
    expect(screen.getByTestId('probe').textContent).toBe('idle|0|0')
    act(() => agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'x', {})]))
    expect(screen.getByTestId('probe').textContent).toBe('running|1|1')
    act(() => agent.receive(fixtures.runFinished('r1')))
    expect(screen.getByTestId('probe').textContent).toBe('completed|1|1')
  })

  it('useAgentTool registers client tools while mounted', () => {
    const agent = createTestAgent()
    function Tool() {
      useAgentTool({ name: 'get_time', description: 'now', handler: () => 'noon' })
      return null
    }
    const { unmount } = wrap(agent, <Tool />)
    expect(agent.getToolDefinitions().map((t) => t.name)).toEqual(['get_time'])
    unmount()
    expect(agent.getToolDefinitions()).toEqual([])
  })
})

describe('@agx-js/react components', () => {
  it('renders streaming markdown messages, tool calls and typing indicator', () => {
    const agent = createTestAgent()
    wrap(agent, <AgentMessageList />)
    expect(screen.getByText('Start a conversation')).toBeTruthy()
    act(() => {
      agent.receive({ type: 'MESSAGE_ADDED', payload: { message: { id: 'u', role: 'user', content: 'hello' } } })
      agent.receive(fixtures.runStarted('r1'))
    })
    expect(document.querySelector('.agx-typing')).toBeTruthy()
    act(() => {
      agent.receive(fixtures.text('m1', 'Here is **bold** text', { chunkSize: 5 }).slice(0, -1))
    })
    expect(document.querySelector('.agx-message[data-role="assistant"] strong')?.textContent).toBe('bold')
    expect(document.querySelector('.agx-message[data-role="assistant"]')!.getAttribute('data-status')).toBe('streaming')
    act(() => agent.receive([...fixtures.toolCall('t1', 'search_web', { q: 'agx' }, { messageId: 'm1' }), ...fixtures.runFinished('r1')]))
    const tool = document.querySelector('.agx-tool-call')!
    expect(tool.getAttribute('data-status')).toBe('completed')
    expect(tool.textContent).toContain('Search web')
  })

  it('approves an interrupted tool call from the UI', async () => {
    const agent = createTestAgent({ handler: async () => {} })
    agent.receive([
      ...fixtures.runStarted('r1'),
      ...fixtures.toolCall('t1', 'delete_file', { path: '/a' }),
      ...fixtures.interrupt({ id: 'i1', message: '是否执行删除操作？', toolCallId: 't1' }),
      ...fixtures.runFinished('r1'),
    ])
    wrap(agent, <AgentMessageList />)
    expect(screen.getByText('是否执行删除操作？')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByText('Approve'))
    })
    expect(agent.getState().interrupts.i1!.status).toBe('resolved')
    expect(agent.mock.runRequests[0]!.resume).toMatchObject({ result: 'approve' })
  })

  it('submits generative UI forms', async () => {
    const agent = createTestAgent({ handler: async () => {} })
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.ui({ id: 'f', type: 'form', schema: { name: 'string', age: 'number' } }), ...fixtures.runFinished('r1')])
    wrap(agent, <AgentMessageList />)
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Ada' } })
    fireEvent.change(screen.getByLabelText(/Age/), { target: { value: '36' } })
    await act(async () => {
      fireEvent.click(screen.getByText('Submit'))
    })
    expect(agent.getState().ui.f!.status).toBe('submitted')
    expect(agent.getState().ui.f!.value).toEqual({ name: 'Ada', age: 36 })
  })

  it('composer sends with Enter and shows Stop while running', async () => {
    let release!: () => void
    const agent = createTestAgent({ handler: () => new Promise<void>((r) => (release = r)) })
    wrap(agent, <AgentComposer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'hi there' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    await waitFor(() => expect(screen.getByText('Stop')).toBeTruthy())
    expect((input as HTMLTextAreaElement).value).toBe('')
    await act(async () => {
      release()
      await agent.waitForIdle()
    })
    expect(screen.getByText('Send')).toBeTruthy()
  })

  it('supports custom tool renderers and AGXToolCall with experience', () => {
    const agent = createTestAgent()
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'weather', { city: 'Paris' })])
    wrap(agent, <AGXToolCall toolCallId="t1" />, {
      tools: { weather: ({ experience }) => <div data-testid="w">Weather in {(experience.arguments as { city: string }).city}</div> },
    })
    expect(screen.getByTestId('w').textContent).toBe('Weather in Paris')
  })

  it('AgentChat renders a full chat', () => {
    const agent = createTestAgent()
    wrap(agent, <AgentChat />)
    expect(document.querySelector('.agx-chat .agx-message-list')).toBeTruthy()
    expect(document.querySelector('.agx-chat .agx-composer')).toBeTruthy()
  })
})
