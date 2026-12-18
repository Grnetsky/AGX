import { describe, expect, it, vi } from 'vitest'
import {
  createAgent,
  createMemoryStorage,
  createReplayer,
  createTestAgent,
  defineTool,
  echoHandler,
  fixtures,
  getMessageText,
  loggingMiddleware,
  MockAdapter,
  metricsMiddleware,
  persistenceMiddleware,
  selectMessages,
  type AgentMiddleware,
  type AgentMetric,
  type RunRequest,
} from '@agx-js/core'

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('Agent basics', () => {
  it('connects and moves through the lifecycle', async () => {
    const adapter = new MockAdapter({ handler: echoHandler() })
    const agent = createAgent({ adapter })
    expect(agent.getState().status).toBe('initializing')
    await agent.connect()
    expect(agent.getState().connection).toBe('connected')
    expect(agent.getState().status).toBe('idle')

    const statuses: string[] = []
    agent.subscribe((s, p) => {
      if (s.status !== p.status) statuses.push(s.status)
    })
    await agent.dispatch({ type: 'MESSAGE_SEND', payload: { content: '你好' } })
    expect(statuses).toEqual(['running', 'completed'])
    const msgs = selectMessages(agent.getState())
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(getMessageText(msgs[1])).toBe('Echo: 你好')
    const req = adapter.runRequests[0]!
    expect(req.messages.map((m) => m.role)).toEqual(['user'])
    expect(req.threadId).toBe(agent.getState().session.threadId)
  })

  it('auto-connects on first command', async () => {
    const agent = createAgent({ adapter: new MockAdapter({ handler: echoHandler() }) })
    await agent.sendMessage('hi')
    expect(agent.getState().connection).toBe('connected')
    expect(selectMessages(agent.getState())).toHaveLength(2)
  })

  it('reports connection failure as error', async () => {
    const onError = vi.fn()
    const agent = createAgent({ adapter: new MockAdapter({ failConnect: true }) })
    agent.onError(onError)
    await expect(agent.connect()).rejects.toMatchObject({ source: 'network' })
    expect(agent.getState().status).toBe('error')
    expect(onError).toHaveBeenCalled()
  })

  it('converts adapter failures into RUN_ERROR', async () => {
    const agent = createTestAgent({
      handler: async () => {
        throw new Error('HTTP 500')
      },
    })
    await agent.sendMessage('x')
    const run = agent.getState().runs[agent.getState().order.runs[0]!]!
    expect(run.status).toBe('error')
    expect(run.error!.message).toBe('HTTP 500')
    expect(run.error!.recoverable).toBe(true)
  })

  it('cancels a running run', async () => {
    const agent = createTestAgent({
      handler: async ({ emit, sleep }) => {
        emit({ type: 'MESSAGE_STARTED', payload: { messageId: 'm1' } })
        emit({ type: 'MESSAGE_CONTENT', payload: { messageId: 'm1', delta: 'part' } })
        await sleep(1000)
        emit({ type: 'MESSAGE_CONTENT', payload: { messageId: 'm1', delta: 'never' } })
      },
    })
    const p = agent.sendMessage('go')
    await tick()
    expect(agent.getState().status).toBe('running')
    await agent.dispatch({ type: 'RUN_CANCEL' })
    await p
    const s = agent.getState()
    expect(s.status).toBe('idle')
    expect(getMessageText(s.messages.m1)).toBe('part')
    expect(s.messages.m1!.status).toBe('cancelled')
    expect(agent.mock.requests.some((r) => r.type === 'cancel')).toBe(true)
  })

  it('retries the last run, re-using the user message', async () => {
    let n = 0
    const agent = createTestAgent({
      handler: async ({ emit }) => {
        n++
        if (n === 1) throw new Error('flaky')
        for (const e of fixtures.text('ok', 'works now')) emit(e)
      },
    })
    await agent.sendMessage('hello')
    expect(agent.getState().status).toBe('error')
    await agent.retry()
    const s = agent.getState()
    expect(s.order.runs).toHaveLength(1)
    expect(selectMessages(s).map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(s.status).toBe('completed')
    expect(agent.mock.runRequests[1]!.messages.map((m) => m.id)).toEqual(agent.mock.runRequests[0]!.messages.map((m) => m.id))
  })

  it('records an event log that replays to the same state', async () => {
    const agent = createTestAgent({ handler: echoHandler() })
    await agent.sendMessage('replay me')
    const replayer = createReplayer(agent.getEventLog())
    replayer.seek(replayer.events.length)
    const replayed = replayer.state
    expect(selectMessages(replayed).map((m) => getMessageText(m))).toEqual(
      selectMessages(agent.getState()).map((m) => getMessageText(m)),
    )
    replayer.seek(1)
    expect(replayer.position).toBe(1)
  })

  it('supports microtask batched notifications', async () => {
    const agent = createTestAgent({ notify: 'microtask' })
    const listener = vi.fn()
    agent.subscribe(listener)
    agent.receive(fixtures.turn('r1', 'm1', 'a long streamed answer'))
    expect(listener).not.toHaveBeenCalled()
    await tick()
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('Agent HITL', () => {
  it('resolves agent interrupts by resuming the run', async () => {
    const agent = createTestAgent({
      handler: async ({ request, emit }) => {
        if (request.resume) {
          for (const e of fixtures.text('done', `resumed with ${String(request.resume.result)}`)) emit(e)
          return
        }
        for (const e of fixtures.toolCall('t1', 'delete_file', { path: '/tmp/x' })) emit(e)
        for (const e of fixtures.interrupt({ id: 'i1', message: '是否执行删除操作？', actions: ['approve', 'reject'], toolCallId: 't1' }))
          emit(e)
      },
    })
    await agent.sendMessage('delete it')
    expect(agent.getState().status).toBe('waiting')
    expect(agent.getState().toolCalls.t1!.status).toBe('interrupted')

    await agent.dispatch({ type: 'TOOL_APPROVE', toolCallId: 't1' })
    const s = agent.getState()
    expect(s.interrupts.i1!.status).toBe('resolved')
    expect(s.interrupts.i1!.result).toBe('approve')
    const resumeReq = agent.mock.runRequests[1]!
    expect(resumeReq.resume).toMatchObject({ interruptId: 'i1', result: 'approve' })
    expect(getMessageText(s.messages.done)).toBe('resumed with approve')
    expect(s.status).toBe('completed')
  })
})

describe('Agent client tools', () => {
  it('executes client tools and continues the run with the result', async () => {
    const handler = vi.fn(async (args: { city: string }) => ({ city: args.city, temp: 21 }))
    const agent = createTestAgent({
      tools: [defineTool({ name: 'get_weather', description: 'weather', parameters: { type: 'object' }, handler })],
      handler: async ({ request, emit }) => {
        const toolMsg = request.messages.find((m) => m.role === 'tool')
        if (!toolMsg) {
          for (const e of fixtures.toolCall('t1', 'get_weather', { city: 'Paris' })) emit(e)
          return
        }
        for (const e of fixtures.text('final', 'It is 21°C in Paris')) emit(e)
      },
    })
    await agent.sendMessage('weather?')
    await agent.waitForIdle()
    const s = agent.getState()
    expect(handler).toHaveBeenCalledWith({ city: 'Paris' }, expect.anything())
    expect(s.toolCalls.t1!.origin).toBe('client')
    expect(s.toolCalls.t1!.result).toEqual({ city: 'Paris', temp: 21 })
    expect(s.order.runs).toHaveLength(2)
    expect(s.runs[s.order.runs[1]!]!.parentRunId).toBe(s.order.runs[0])
    expect(getMessageText(s.messages.final)).toBe('It is 21°C in Paris')
    const req: RunRequest = agent.mock.runRequests[0]!
    expect(req.tools).toEqual([{ name: 'get_weather', description: 'weather', parameters: { type: 'object' } }])
    expect(s.status).toBe('completed')
  })

  it('asks for approval before executing sensitive client tools', async () => {
    const handler = vi.fn(async () => 'deleted')
    const agent = createTestAgent({
      tools: [{ name: 'rm', requiresApproval: true, approvalMessage: (a: { path: string }) => `Delete ${a.path}?`, handler }],
      handler: async ({ request, emit }) => {
        if (request.messages.some((m) => m.role === 'tool')) return
        for (const e of fixtures.toolCall('t1', 'rm', { path: '/a' })) emit(e)
      },
    })
    await agent.sendMessage('rm /a')
    let s = agent.getState()
    expect(s.status).toBe('waiting')
    const interrupt = Object.values(s.interrupts)[0]!
    expect(interrupt.message).toBe('Delete /a?')
    expect(interrupt.origin).toBe('client')
    expect(handler).not.toHaveBeenCalled()

    await agent.dispatch({ type: 'TOOL_REJECT', toolCallId: 't1' })
    await agent.waitForIdle()
    s = agent.getState()
    expect(handler).not.toHaveBeenCalled()
    expect(s.toolCalls.t1!.approval).toBe('rejected')
    expect(s.toolCalls.t1!.result).toMatchObject({ rejected: true })
    expect(agent.mock.runRequests).toHaveLength(2) // continued with rejection result
  })

  it('renders UI for render-tools and uses the submission as result', async () => {
    const agent = createTestAgent({
      tools: [{ name: 'ask_user', render: { type: 'form', schema: { name: 'string', age: 'number' } } }],
      handler: async ({ request, emit }) => {
        if (request.messages.some((m) => m.role === 'tool')) return
        for (const e of fixtures.toolCall('t1', 'ask_user', { title: 'Who are you?' })) emit(e)
      },
    })
    await agent.sendMessage('ask me')
    const ui = Object.values(agent.getState().ui)[0]!
    expect(ui).toMatchObject({ type: 'form', toolCallId: 't1', props: { title: 'Who are you?' } })
    expect(agent.getState().status).toBe('waiting')
    await agent.dispatch({ type: 'UI_SUBMIT', uiId: ui.id, value: { name: 'Ada', age: 36 } })
    await agent.waitForIdle()
    const s = agent.getState()
    expect(s.ui[ui.id]!.status).toBe('submitted')
    expect(s.toolCalls.t1!.result).toEqual({ name: 'Ada', age: 36 })
    expect(agent.mock.runRequests).toHaveLength(2)
  })

  it('surfaces client tool errors and supports retry', async () => {
    let attempts = 0
    const agent = createTestAgent({
      tools: [
        {
          name: 'flaky',
          handler: async () => {
            attempts++
            if (attempts === 1) throw new Error('nope')
            return 'ok'
          },
        },
      ],
      handler: async ({ request, emit }) => {
        if (request.messages.some((m) => m.role === 'tool')) return
        for (const e of fixtures.toolCall('t1', 'flaky', {})) emit(e)
      },
    })
    await agent.sendMessage('go')
    await agent.waitForIdle()
    expect(agent.getState().toolCalls.t1!.status).toBe('error')
    expect(agent.getState().toolCalls.t1!.error!.message).toBe('nope')
    await agent.dispatch({ type: 'TOOL_RETRY', toolCallId: 't1' })
    await agent.waitForIdle()
    expect(agent.getState().toolCalls.t1!.status).toBe('completed')
    expect(agent.getState().toolCalls.t1!.attempts).toBe(2)
    expect(agent.mock.runRequests).toHaveLength(2)
  })
})

describe('Middleware', () => {
  it('can transform and swallow events and commands', async () => {
    const mw: AgentMiddleware = {
      onEvent(event, next) {
        if (event.type === 'MESSAGE_CONTENT') return next({ ...event, payload: { ...event.payload, delta: event.payload.delta.toUpperCase() } })
        if (event.type === 'CUSTOM') return
        next(event)
      },
      onCommand(command, next) {
        if (command.type === 'ERROR_DISMISS') return
        return next(command)
      },
    }
    const agent = createTestAgent({ middleware: [mw] })
    agent.receive(fixtures.turn('r1', 'm1', 'shout'))
    agent.receive({ type: 'CUSTOM', payload: { name: 'x', value: 1 } })
    expect(getMessageText(agent.getState().messages.m1)).toBe('SHOUT')
    expect(agent.getEventLog().some((e) => e.type === 'CUSTOM')).toBe(false)
  })

  it('logging middleware logs', async () => {
    const log = vi.fn()
    const agent = createTestAgent({ middleware: [loggingMiddleware({ logger: { log } })] })
    agent.receive(fixtures.turn('r1', 'm1', 'abc'))
    expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('RUN_STARTED'))).toBe(true)
    expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('MESSAGE_CONTENT'))).toBe(false)
  })

  it('metrics middleware reports durations', () => {
    const metrics: AgentMetric[] = []
    const agent = createTestAgent({ middleware: [metricsMiddleware({ onMetric: (m) => metrics.push(m) })] })
    agent.receive([
      { type: 'RUN_STARTED', runId: 'r1', timestamp: 1000, payload: { runId: 'r1' } },
      { type: 'MESSAGE_STARTED', timestamp: 1100, payload: { messageId: 'm' } },
      { type: 'MESSAGE_CONTENT', timestamp: 1200, payload: { messageId: 'm', delta: 'hi' } },
      { type: 'MESSAGE_END', timestamp: 1300, payload: { messageId: 'm' } },
      { type: 'RUN_FINISHED', runId: 'r1', timestamp: 1500, payload: { runId: 'r1' } },
    ])
    expect(metrics).toContainEqual({ type: 'run.time_to_first_token', runId: 'r1', value: 200 })
    expect(metrics).toContainEqual({ type: 'run.duration', runId: 'r1', value: 500, status: 'completed' })
    expect(metrics).toContainEqual({ type: 'message.chars', messageId: 'm', runId: 'r1', value: 2 })
  })

  it('persistence middleware saves and restores sessions', async () => {
    const storage = createMemoryStorage()
    const a = createTestAgent({ middleware: [persistenceMiddleware({ storage, debounce: 0, key: 'k' })] })
    a.receive([...fixtures.runStarted('r1'), ...fixtures.text('m1', 'remember me').slice(0, 2)])
    await new Promise((r) => setTimeout(r, 10))
    expect(storage.data.has('k')).toBe(true)

    const b = createTestAgent({ middleware: [persistenceMiddleware({ storage, debounce: 0, key: 'k' })] })
    await new Promise((r) => setTimeout(r, 10))
    const s = b.getState()
    expect(getMessageText(s.messages.m1)).toBe('remember')
    expect(s.messages.m1!.status).toBe('cancelled') // was streaming: sanitized
    expect(s.runs.r1!.status).toBe('cancelled')
  })
})
