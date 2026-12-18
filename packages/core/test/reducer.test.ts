import { describe, expect, it } from 'vitest'
import {
  agentReducer,
  createInitialState,
  fixtures,
  getMessageText,
  normalizeEvent,
  replayEvents,
  selectMessages,
  selectVisibleMessages,
  type AGXEventInit,
  type AgentState,
} from '@agx-js/core'

function run(events: AGXEventInit[], initial?: AgentState): AgentState {
  return events.map((e) => normalizeEvent(e)).reduce(agentReducer, initial ?? createInitialState({ sessionId: 's1', now: 0 }))
}

describe('reducer: runs & streaming', () => {
  it('streams a message and finishes the run', () => {
    const s = run(fixtures.turn('r1', 'm1', 'Hello AGX world'))
    expect(s.order.runs).toEqual(['r1'])
    expect(s.runs.r1!.status).toBe('completed')
    expect(s.runs.r1!.messageIds).toEqual(['m1'])
    expect(getMessageText(s.messages.m1)).toBe('Hello AGX world')
    expect(s.messages.m1!.status).toBe('completed')
    expect(s.status).toBe('completed')
    expect(s.session.status).toBe('completed')
  })

  it('is running while streaming and keeps content in a single text part', () => {
    const s = run([...fixtures.runStarted('r1'), ...fixtures.text('m1', 'abcdefghijkl', { chunkSize: 2 }).slice(0, -1)])
    expect(s.status).toBe('running')
    expect(s.activeRunId).toBe('r1')
    expect(s.messages.m1!.status).toBe('streaming')
    expect(s.messages.m1!.content).toEqual([{ type: 'text', text: 'abcdefghijkl' }])
  })

  it('uses structural sharing', () => {
    const a = run(fixtures.turn('r1', 'm1', 'first'))
    const b = agentReducer(a, normalizeEvent({ type: 'MESSAGE_ADDED', payload: { message: { id: 'u2', role: 'user', content: 'hi' } } }))
    expect(b.messages.m1).toBe(a.messages.m1)
    expect(b.runs).toBe(a.runs)
    expect(b.version).toBe(a.version + 1)
  })

  it('ignores no-op events without changing reference', () => {
    const a = run(fixtures.turn('r1', 'm1', 'x'))
    const b = agentReducer(a, normalizeEvent({ type: 'CUSTOM', payload: { name: 'x', value: 1 } }))
    expect(b).toBe(a)
  })

  it('run error marks run/messages and records the error', () => {
    const s = run([...fixtures.runStarted('r1'), ...fixtures.text('m1', 'partial').slice(0, 2), ...fixtures.runError('r1', 'boom')])
    expect(s.runs.r1!.status).toBe('error')
    expect(s.runs.r1!.error!.message).toBe('boom')
    expect(s.messages.m1!.status).toBe('completed') // had content
    expect(s.errors).toHaveLength(1)
    expect(s.status).toBe('error')
  })

  it('cancel settles streaming messages and tool calls', () => {
    const s = run([
      ...fixtures.runStarted('r1'),
      ...fixtures.text('m1', 'abc').slice(0, 2),
      ...fixtures.toolCall('t1', 'search', { q: 1 }, { messageId: 'm1' }),
      { type: 'RUN_CANCELLED', payload: { runId: 'r1' } },
    ])
    expect(s.runs.r1!.status).toBe('cancelled')
    expect(s.messages.m1!.status).toBe('cancelled')
    expect(s.toolCalls.t1!.status).toBe('cancelled')
    expect(s.status).toBe('idle')
  })

  it('adopts pending user messages into the next run', () => {
    const s = run([
      { type: 'MESSAGE_ADDED', source: 'user', payload: { message: { id: 'u1', role: 'user', content: 'hi' }, status: 'pending' } },
      ...fixtures.runStarted('r1'),
    ])
    expect(s.messages.u1!.runId).toBe('r1')
    expect(s.messages.u1!.status).toBe('completed')
    expect(s.runs.r1!.messageIds).toEqual(['u1'])
  })

  it('discarding a run removes agent output but keeps user input pending', () => {
    const s = run([
      { type: 'MESSAGE_ADDED', payload: { message: { id: 'u1', role: 'user', content: 'hi' }, status: 'pending' } },
      ...fixtures.turn('r1', 'm1', 'answer'),
      { type: 'RUN_DISCARDED', payload: { runId: 'r1' } },
    ])
    expect(s.order.messages).toEqual(['u1'])
    expect(s.messages.u1!.status).toBe('pending')
    expect(s.runs.r1).toBeUndefined()
  })

  it('tracks steps', () => {
    const s = run([
      ...fixtures.runStarted('r1'),
      ...fixtures.step('plan'),
      { type: 'STEP_STARTED', payload: { name: 'act' } },
    ])
    expect(s.runs.r1!.steps.map((x) => [x.name, x.status])).toEqual([
      ['plan', 'completed'],
      ['act', 'running'],
    ])
    const done = agentReducer(s, normalizeEvent(fixtures.runFinished('r1')[0]!))
    expect(done.runs.r1!.steps[1]!.status).toBe('completed')
  })
})

describe('reducer: tool calls', () => {
  it('streams arguments with partial JSON parsing', () => {
    const events = fixtures.toolCall('t1', 'search', { query: 'agent experience', limit: 5 }, { chunkSize: 7 })
    const mid = run([...fixtures.runStarted('r1'), ...events.slice(0, 3)])
    expect(mid.toolCalls.t1!.status).toBe('pending')
    expect(mid.toolCalls.t1!.arguments).toEqual({ query: 'agen' })
    const done = run([...fixtures.runStarted('r1'), ...events])
    expect(done.toolCalls.t1!.arguments).toEqual({ query: 'agent experience', limit: 5 })
    expect(done.toolCalls.t1!.status).toBe('running')
  })

  it('attaches tool calls to a host assistant message and records results', () => {
    const s = run([
      ...fixtures.runStarted('r1'),
      ...fixtures.toolCall('t1', 'search', { q: 'x' }, { result: '{"hits":3}' }),
    ])
    const tc = s.toolCalls.t1!
    expect(tc.status).toBe('completed')
    expect(tc.result).toEqual({ hits: 3 })
    const host = s.messages[tc.messageId!]!
    expect(host.role).toBe('assistant')
    expect(host.content).toContainEqual({ type: 'tool-call', toolCallId: 't1' })
    const toolMsg = selectMessages(s).find((m) => m.role === 'tool')!
    expect(toolMsg.toolCallId).toBe('t1')
    expect(selectVisibleMessages(s).some((m) => m.role === 'tool')).toBe(false)
  })

  it('interleaves text and tool calls within a message', () => {
    const s = run([
      ...fixtures.runStarted('r1'),
      { type: 'MESSAGE_STARTED', payload: { messageId: 'm1' } },
      { type: 'MESSAGE_CONTENT', payload: { messageId: 'm1', delta: 'Let me search.' } },
      ...fixtures.toolCall('t1', 'search', {}, { messageId: 'm1' }),
      { type: 'MESSAGE_CONTENT', payload: { messageId: 'm1', delta: 'Done.' } },
    ])
    expect(s.messages.m1!.content.map((p) => p.type)).toEqual(['text', 'tool-call', 'text'])
  })

  it('agent tool calls without result complete with the run', () => {
    const s = run([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'x', {}), ...fixtures.runFinished('r1')])
    expect(s.toolCalls.t1!.status).toBe('completed')
  })
})

describe('reducer: reasoning', () => {
  it('merges a reasoning-only holder into the following message', () => {
    const s = run([
      ...fixtures.runStarted('r1'),
      ...fixtures.reasoning('th1', 'thinking hard'),
      ...fixtures.text('m1', 'answer'),
    ])
    expect(s.order.messages).toEqual(['m1'])
    expect(s.messages.m1!.content[0]).toMatchObject({ type: 'reasoning', text: 'thinking hard', status: 'completed' })
    expect(s.messages.m1!.content[1]).toEqual({ type: 'text', text: 'answer' })
  })
})

describe('reducer: interrupts', () => {
  it('normalises string actions and moves run to waiting', () => {
    const s = run([
      ...fixtures.runStarted('r1'),
      ...fixtures.toolCall('t1', 'delete_file', { path: '/x' }),
      ...fixtures.interrupt({ id: 'i1', message: '是否执行删除操作？', actions: ['approve', 'reject'], toolCallId: 't1' }),
      ...fixtures.runFinished('r1'),
    ])
    expect(s.interrupts.i1!.actions).toEqual([
      { id: 'approve', label: 'Approve', variant: 'primary' },
      { id: 'reject', label: 'Reject', variant: 'danger' },
    ])
    expect(s.toolCalls.t1!.status).toBe('interrupted')
    expect(s.runs.r1!.status).toBe('waiting')
    expect(s.status).toBe('waiting')

    const resolved = agentReducer(s, normalizeEvent({ type: 'INTERRUPT_RESOLVED', payload: { interruptId: 'i1', result: 'reject' } }))
    expect(resolved.interrupts.i1!.status).toBe('resolved')
    expect(resolved.toolCalls.t1!.approval).toBe('rejected')
    expect(resolved.toolCalls.t1!.status).toBe('cancelled')
    expect(resolved.runs.r1!.status).toBe('completed')
    expect(resolved.status).toBe('completed')
  })
})

describe('reducer: activities, ui, shared state', () => {
  it('applies activity updates and JSON patches', () => {
    const s = run([
      ...fixtures.runStarted('r1'),
      { type: 'ACTIVITY_STARTED', payload: { activityId: 'a1', activityType: 'plan', content: { steps: ['a'] } } },
      { type: 'ACTIVITY_UPDATED', payload: { activityId: 'a1', patch: [{ op: 'add', path: '/steps/-', value: 'b' }], progress: 0.5 } },
    ])
    expect(s.activities.a1!.content).toEqual({ steps: ['a', 'b'] })
    expect(s.activities.a1!.progress).toBe(0.5)
    expect(s.runs.r1!.activityIds).toEqual(['a1'])
  })

  it('applies shared state snapshots and deltas, reporting bad patches', () => {
    let s = run([
      { type: 'STATE_SNAPSHOT', payload: { state: { todos: [] } } },
      { type: 'STATE_DELTA', payload: { patch: [{ op: 'add', path: '/todos/-', value: 'x' }] } },
    ])
    expect(s.sharedState).toEqual({ todos: ['x'] })
    s = agentReducer(s, normalizeEvent({ type: 'STATE_DELTA', payload: { patch: [{ op: 'replace', path: '/missing/x', value: 1 }] } }))
    expect(s.sharedState).toEqual({ todos: ['x'] })
    expect(s.errors[0]!.source).toBe('protocol')
  })

  it('renders generative UI inside a message', () => {
    const s = run([...fixtures.runStarted('r1'), ...fixtures.ui({ id: 'form1', type: 'form', schema: { name: 'string' } })])
    const msg = selectMessages(s)[0]!
    expect(msg.content).toEqual([{ type: 'ui', uiId: 'form1' }])
    expect(s.ui.form1!.status).toBe('active')
  })
})

describe('reducer: snapshots', () => {
  it('restores messages and tool calls from MESSAGES_SNAPSHOT', () => {
    const s = run([
      {
        type: 'MESSAGES_SNAPSHOT',
        payload: {
          messages: [
            { id: 'u1', role: 'user', content: 'search agx' },
            { id: 'a1', role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'search', argumentsText: '{"q":"agx"}' }] },
            { id: 'tm1', role: 'tool', content: '{"ok":true}', toolCallId: 't1' },
            { id: 'a2', role: 'assistant', content: 'Found it' },
          ],
        },
      },
    ])
    expect(s.order.messages).toEqual(['u1', 'a1', 'tm1', 'a2'])
    expect(s.toolCalls.t1!.arguments).toEqual({ q: 'agx' })
    expect(s.toolCalls.t1!.result).toEqual({ ok: true })
    expect(s.toolCalls.t1!.status).toBe('completed')
  })
})

describe('replay', () => {
  it('replaying the same log yields the same state (deterministic)', () => {
    const log = [
      ...fixtures.runStarted('r1'),
      ...fixtures.reasoning('th', 'hmm'),
      ...fixtures.text('m1', 'hello'),
      ...fixtures.toolCall('t1', 'search', { q: 1 }, { result: 'ok' }),
      ...fixtures.runFinished('r1'),
    ].map((e, i) => normalizeEvent({ ...e, timestamp: 1000 + i }))
    const a = replayEvents(log)
    const b = replayEvents(log)
    expect(a).toEqual(b)
    expect(a.status).toBe('completed')
  })
})
