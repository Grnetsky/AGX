import { describe, expect, it, vi } from 'vitest'
import { createAgent, getMessageText, selectMessages, type AGXEventInit, type RunRequest, createInitialState } from '@agx-js/core'
import {
  AGUIAdapter,
  AGUIClientAdapter,
  AGUIStreamAdapter,
  AGUITranslator,
  buildRunAgentInput,
  SSEParser,
  type AGUIBaseEvent,
  type RunAgentInput,
} from '@agx-js/protocol-agui'

function sseResponse(events: unknown[], { split = 7, status = 200 } = {}): Response {
  const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')
  const bytes = new TextEncoder().encode(text)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += split) controller.enqueue(bytes.slice(i, i + split))
      controller.close()
    },
  })
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } })
}

const types = (events: AGXEventInit[]) => events.map((e) => e.type)

describe('SSEParser', () => {
  it('parses multi-line data, comments, CRLF and split chunks', () => {
    const p = new SSEParser()
    const out = [
      ...p.push(': comment\r\nevent: custom\r\ndata: {"a":\r'),
      ...p.push('\ndata: 1}\r\n\r\ndata: x'),
      ...p.push('y\n\n'),
      ...p.end(),
    ]
    expect(out).toEqual([
      { event: 'custom', data: '{"a":\n1}', id: undefined, retry: undefined },
      { event: 'message', data: 'xy', id: undefined, retry: undefined },
    ])
  })
})

describe('AGUITranslator', () => {
  it('maps lifecycle, text, tool and remaps run ids', () => {
    const t = new AGUITranslator({ runId: 'local', now: () => 1 })
    const out = [
      { type: 'RUN_STARTED', threadId: 'th', runId: 'server-run' },
      { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Hi' },
      { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
      { type: 'TOOL_CALL_START', toolCallId: 't1', toolCallName: 'search', parentMessageId: 'm1' },
      { type: 'TOOL_CALL_ARGS', toolCallId: 't1', delta: '{"q":1}' },
      { type: 'TOOL_CALL_END', toolCallId: 't1' },
      { type: 'TOOL_CALL_RESULT', toolCallId: 't1', messageId: 'r1', content: '{"ok":true}' },
      { type: 'RUN_FINISHED', threadId: 'th', runId: 'server-run', usage: [{ totalTokens: 10 }] },
    ].flatMap((e) => t.translate(e as AGUIBaseEvent))
    expect(types(out)).toEqual([
      'RUN_STARTED',
      'MESSAGE_STARTED',
      'MESSAGE_CONTENT',
      'MESSAGE_END',
      'TOOL_CALL_STARTED',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'TOOL_CALL_RESULT',
      'RUN_FINISHED',
    ])
    expect(out.every((e) => e.runId === 'local')).toBe(true)
    expect(out[0]!.payload).toMatchObject({ runId: 'local', threadId: 'th' })
    expect(out[8]!.payload).toMatchObject({ usage: [{ totalTokens: 10 }] })
  })

  it('expands chunk events and closes them when another event arrives', () => {
    const t = new AGUITranslator({ runId: 'r' })
    const out = [
      { type: 'TEXT_MESSAGE_CHUNK', messageId: 'm1', delta: 'a' },
      { type: 'TEXT_MESSAGE_CHUNK', delta: 'b' },
      { type: 'TOOL_CALL_CHUNK', toolCallId: 't1', toolCallName: 'x', delta: '{}' },
      { type: 'REASONING_MESSAGE_CHUNK', messageId: 'th', delta: 'hm' },
    ].flatMap((e) => t.translate(e as AGUIBaseEvent))
    expect(types([...out, ...t.finish()])).toEqual([
      'MESSAGE_STARTED',
      'MESSAGE_CONTENT',
      'MESSAGE_CONTENT',
      'MESSAGE_END',
      'TOOL_CALL_STARTED',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'REASONING_STARTED',
      'REASONING_CONTENT',
      'REASONING_END',
    ])
  })

  it('maps interrupt outcomes, LangGraph on_interrupt and generative UI custom events', () => {
    const t = new AGUITranslator({ runId: 'r' })
    const a = t.translate({
      type: 'RUN_FINISHED',
      runId: 'r',
      threadId: 'th',
      outcome: { type: 'interrupt', interrupts: [{ id: 'i1', reason: 'tool_approval', message: 'Delete?', toolCallId: 't1' }] },
    })
    expect(types(a)).toEqual(['INTERRUPT_REQUESTED', 'RUN_FINISHED'])
    expect(a[0]!.payload).toMatchObject({ interrupt: { id: 'i1', type: 'approval', message: 'Delete?', toolCallId: 't1' } })

    const b = t.translate({ type: 'CUSTOM', name: 'on_interrupt', value: JSON.stringify({ question: 'Your name?' }) })
    expect(types(b)).toEqual(['CUSTOM', 'INTERRUPT_REQUESTED'])
    expect(b[1]!.payload).toMatchObject({ interrupt: { type: 'input', message: 'Your name?' } })

    const c = t.translate({ type: 'CUSTOM', name: 'agx.ui', value: { id: 'f', type: 'form', schema: { name: 'string' } } })
    expect(c[1]).toMatchObject({ type: 'UI_RENDER', payload: { ui: { id: 'f', type: 'form' } } })
  })

  it('maps activities, subagents and legacy thinking', () => {
    const t = new AGUITranslator({ runId: 'r' })
    const out = [
      { type: 'ACTIVITY_SNAPSHOT', messageId: 'a1', activityType: 'search', content: { title: 'Searching', progress: 0.1 } },
      { type: 'ACTIVITY_DELTA', messageId: 'a1', activityType: 'search', patch: [{ op: 'replace', path: '/progress', value: 0.5 }] },
      { type: 'ACTIVITY_SNAPSHOT', messageId: 'a1', activityType: 'search', content: { status: 'completed' } },
      { type: 'SUBAGENT_STARTED', subagentRunId: 's1', name: 'researcher' },
      { type: 'SUBAGENT_FINISHED', subagentRunId: 's1' },
      { type: 'THINKING_START', title: 'hmm' },
      { type: 'THINKING_TEXT_MESSAGE_CONTENT', delta: 'x' },
      { type: 'THINKING_END' },
    ].flatMap((e) => t.translate(e as AGUIBaseEvent))
    expect(types(out)).toEqual([
      'ACTIVITY_STARTED',
      'ACTIVITY_UPDATED',
      'ACTIVITY_UPDATED',
      'ACTIVITY_END',
      'ACTIVITY_STARTED',
      'ACTIVITY_UPDATED',
      'ACTIVITY_END',
      'REASONING_STARTED',
      'REASONING_CONTENT',
      'REASONING_END',
    ])
  })
})

describe('buildRunAgentInput', () => {
  it('serialises messages, tool calls, tools and resume', () => {
    const snapshot = createInitialState({ sessionId: 's' })
    const request: RunRequest = {
      type: 'run',
      runId: 'r2',
      threadId: 'th',
      messages: [
        { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }], status: 'completed', createdAt: 0, updatedAt: 0 },
        {
          id: 'a1',
          role: 'assistant',
          content: [{ type: 'text', text: 'calling' }, { type: 'tool-call', toolCallId: 't1' }, { type: 'tool-call', toolCallId: 't2' }],
          status: 'completed',
          createdAt: 0,
          updatedAt: 0,
        },
        { id: 'tm', role: 'tool', toolCallId: 't1', content: [{ type: 'text', text: '42' }], status: 'completed', createdAt: 0, updatedAt: 0 },
      ],
      toolCalls: {
        t1: { id: 't1', name: 'calc', argumentsText: '{"x":1}', status: 'completed', origin: 'agent', attempts: 0, startedAt: 0 },
        t2: { id: 't2', name: 'local', argumentsText: '', arguments: { y: 2 }, status: 'error', error: { message: 'boom' }, origin: 'client', attempts: 1, startedAt: 0 },
      },
      state: { a: 1 },
      tools: [{ name: 'local', description: 'local tool' }],
      context: [{ description: 'user', value: 'ada' }],
      resume: { interruptId: 'i1', result: 'approve' },
      snapshot,
    }
    const input = buildRunAgentInput(request)
    expect(input.messages).toEqual([
      { id: 'u1', role: 'user', content: 'hi' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'calling',
        toolCalls: [
          { id: 't1', type: 'function', function: { name: 'calc', arguments: '{"x":1}' } },
          { id: 't2', type: 'function', function: { name: 'local', arguments: '{"y":2}' } },
        ],
      },
      { id: 't2_synthetic', role: 'tool', toolCallId: 't2', content: '{"error":"boom","status":"error"}', error: 'boom' },
      { id: 'tm', role: 'tool', toolCallId: 't1', content: '42' },
    ])
    expect(input.resume).toEqual([{ interruptId: 'i1', status: 'resolved', payload: 'approve' }])
    expect(input.forwardedProps).toEqual({ command: { resume: 'approve' } })
    expect(input.tools).toEqual([{ name: 'local', description: 'local tool' }])
    expect(input.state).toEqual({ a: 1 })
  })
})

describe('AGUIAdapter (HTTP + SSE)', () => {
  it('runs an agent end to end over SSE', async () => {
    const bodies: RunAgentInput[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as RunAgentInput
      bodies.push(body)
      if (body.resume) {
        return sseResponse([
          { type: 'RUN_STARTED', threadId: body.threadId, runId: 'srv2' },
          { type: 'TOOL_CALL_RESULT', toolCallId: 'tc1', messageId: 'res1', content: 'deleted' },
          { type: 'TEXT_MESSAGE_CHUNK', messageId: 'm2', delta: 'Done, file deleted.' },
          { type: 'RUN_FINISHED', threadId: body.threadId, runId: 'srv2' },
        ])
      }
      return sseResponse([
        { type: 'RUN_STARTED', threadId: body.threadId, runId: 'srv1' },
        { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: '我需要确认' },
        { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
        { type: 'TOOL_CALL_START', toolCallId: 'tc1', toolCallName: 'delete_file', parentMessageId: 'm1' },
        { type: 'TOOL_CALL_ARGS', toolCallId: 'tc1', delta: '{"path":"/a.txt"}' },
        { type: 'TOOL_CALL_END', toolCallId: 'tc1' },
        {
          type: 'RUN_FINISHED',
          threadId: body.threadId,
          runId: 'srv1',
          outcome: { type: 'interrupt', interrupts: [{ id: 'int1', reason: 'approval', message: '是否执行删除操作？', toolCallId: 'tc1' }] },
        },
      ])
    })
    const agent = createAgent({ adapter: new AGUIAdapter({ url: '/api/agui', fetch: fetchMock as unknown as typeof fetch }) })
    await agent.connect()
    await agent.sendMessage('删除 a.txt')

    let s = agent.getState()
    expect(s.status).toBe('waiting')
    expect(s.interrupts.int1).toMatchObject({ type: 'approval', message: '是否执行删除操作？', status: 'pending' })
    expect(s.toolCalls.tc1).toMatchObject({ status: 'interrupted', arguments: { path: '/a.txt' } })
    expect(s.order.runs).toHaveLength(1)

    await agent.dispatch({ type: 'INTERRUPT_RESOLVE', interruptId: 'int1', result: 'approve' })
    s = agent.getState()
    expect(bodies[1]!.resume).toEqual([{ interruptId: 'int1', status: 'resolved', payload: 'approve' }])
    expect(bodies[1]!.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(s.toolCalls.tc1!.status).toBe('completed')
    expect(s.toolCalls.tc1!.result).toBe('deleted')
    expect(getMessageText(s.messages.m2)).toBe('Done, file deleted.')
    expect(s.messages.m2!.status).toBe('completed')
    expect(s.status).toBe('completed')
    expect(selectMessages(s).filter((m) => m.role !== 'tool').map((m) => m.role)).toEqual(['user', 'assistant', 'assistant'])
  })

  it('reports HTTP errors as recoverable network errors and retries 5xx', async () => {
    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls++
      return new Response('overloaded', { status: 503 })
    })
    const agent = createAgent({
      adapter: new AGUIAdapter({ url: '/x', fetch: fetchMock as unknown as typeof fetch, retry: { attempts: 2, delay: 1 } }),
    })
    await agent.sendMessage('hi')
    const run = agent.getState().runs[agent.getState().order.runs[0]!]!
    expect(calls).toBe(2)
    expect(run.status).toBe('error')
    expect(run.error).toMatchObject({ code: 'HTTP_ERROR', source: 'network', recoverable: true })
    expect(run.error!.message).toContain('503')
  })

  it('does not retry 4xx', async () => {
    const fetchMock = vi.fn(async () => new Response('bad', { status: 400 }))
    const agent = createAgent({ adapter: new AGUIAdapter({ url: '/x', fetch: fetchMock as unknown as typeof fetch, retry: { attempts: 3, delay: 1 } }) })
    await agent.sendMessage('hi')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(agent.getState().errors[0]!.recoverable).toBe(false)
  })

  it('cancels an in-flight stream', async () => {
    const fetchMock = vi.fn(async (_u: string, init: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'TEXT_MESSAGE_START', messageId: 'm' })}\n\n`))
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'x' })}\n\n`))
          init.signal?.addEventListener('abort', () => controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' })))
        },
      })
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
    })
    const agent = createAgent({ adapter: new AGUIAdapter({ url: '/x', fetch: fetchMock as unknown as typeof fetch }) })
    const p = agent.sendMessage('go')
    await new Promise((r) => setTimeout(r, 10))
    expect(agent.getState().status).toBe('running')
    await agent.cancel()
    await p
    const s = agent.getState()
    expect(s.runs[s.order.runs[0]!]!.status).toBe('cancelled')
    expect(s.messages.m!.status).toBe('cancelled')
  })

  it('reports malformed events without failing the run', async () => {
    const fetchMock = vi.fn(async () => {
      const text = `data: {not json}\n\ndata: ${JSON.stringify({ type: 'TEXT_MESSAGE_CHUNK', messageId: 'm', delta: 'ok' })}\n\n`
      return new Response(text, { headers: { 'content-type': 'text/event-stream' } })
    })
    const agent = createAgent({ adapter: new AGUIAdapter({ url: '/x', fetch: fetchMock as unknown as typeof fetch }) })
    await agent.sendMessage('go')
    const s = agent.getState()
    expect(getMessageText(s.messages.m)).toBe('ok')
    expect(s.errors.some((e) => e.code === 'PARSE_ERROR')).toBe(true)
    expect(s.runs[s.order.runs[0]!]!.status).toBe('completed')
  })
})

describe('other transports', () => {
  it('AGUIStreamAdapter consumes async iterables', async () => {
    const agent = createAgent({
      adapter: new AGUIStreamAdapter({
        async *run(input) {
          yield { type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId }
          yield { type: 'TEXT_MESSAGE_CHUNK', messageId: 'm', delta: 'streamed' }
          yield { type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId }
        },
      }),
    })
    await agent.sendMessage('x')
    expect(getMessageText(agent.getState().messages.m)).toBe('streamed')
  })

  it('AGUIClientAdapter bridges observables', async () => {
    const client = {
      run(input: RunAgentInput) {
        return {
          subscribe(o: { next(v: AGUIBaseEvent): void; error(e: unknown): void; complete(): void }) {
            setTimeout(() => {
              o.next({ type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId })
              o.next({ type: 'TEXT_MESSAGE_CHUNK', messageId: 'm', delta: 'observed' })
              o.complete()
            }, 1)
            return { unsubscribe() {} }
          },
        }
      },
    }
    const agent = createAgent({ adapter: new AGUIClientAdapter(client) })
    await agent.sendMessage('x')
    expect(getMessageText(agent.getState().messages.m)).toBe('observed')
    expect(agent.getState().status).toBe('completed')
  })
})

describe('serializer: data parts', () => {
  it('omits data parts when a text rendition exists', () => {
    const snapshot = createInitialState({ sessionId: 's' })
    const base = { status: 'completed' as const, createdAt: 0, updatedAt: 0 }
    const input = buildRunAgentInput({
      type: 'run', runId: 'r', threadId: 't', toolCalls: {}, state: {}, tools: [], context: [], snapshot,
      messages: [
        { id: 'a', role: 'user', content: [{ type: 'text', text: '{"name":"Ada"}' }, { type: 'data', data: { uiId: 'f' } }], ...base },
        { id: 'b', role: 'user', content: [{ type: 'data', data: { x: 1 } }], ...base },
      ],
    })
    expect(input.messages).toEqual([
      { id: 'a', role: 'user', content: '{"name":"Ada"}' },
      { id: 'b', role: 'user', content: '{"x":1}' },
    ])
  })
})
