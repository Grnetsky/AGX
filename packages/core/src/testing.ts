/**
 * Testing utilities (spec §30): drive AGX without any UI or network.
 *
 *   const agent = createTestAgent()
 *   agent.receive(fixtures.toolCall('t1', 'search', { q: 'agx' }))
 *   expect(agent.getState().toolCalls.t1.status).toBe('running')
 */

import { MockAdapter, type MockHandler } from './adapter'
import { Agent, type CreateAgentOptions } from './agent'
import type { AGXEventInit, InterruptInit, UIInit } from './events'

export interface TestAgent extends Agent {
  readonly mock: MockAdapter
}

export function createTestAgent(
  options: Omit<CreateAgentOptions, 'adapter'> & { handler?: MockHandler; connected?: boolean } = {},
): TestAgent {
  const mock = new MockAdapter({ handler: options.handler })
  const agent = new Agent({ sessionId: 'test-session', ...options, adapter: mock }) as TestAgent
  Object.defineProperty(agent, 'mock', { value: mock })
  if (options.connected !== false) {
    agent.receive({ type: 'CONNECTION_CHANGED', source: 'system', payload: { status: 'connected' } })
    void mock.connect()
  }
  return agent
}

function chunk(text: string, size: number): string[] {
  if (size <= 0 || text.length <= size) return text ? [text] : []
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

/**
 * Event fixture builders. Each returns an array of event inits that can be
 * passed to `agent.receive()` or yielded from a MockAdapter handler.
 */
export const fixtures = {
  runStarted(runId: string, extra: { parentRunId?: string } = {}): AGXEventInit[] {
    return [{ type: 'RUN_STARTED', runId, payload: { runId, ...extra } }]
  },
  runFinished(runId: string, result?: unknown): AGXEventInit[] {
    return [{ type: 'RUN_FINISHED', runId, payload: { runId, result } }]
  },
  runError(runId: string, message: string, recoverable = true): AGXEventInit[] {
    return [
      {
        type: 'RUN_ERROR',
        runId,
        payload: {
          runId,
          error: { id: `err_${runId}`, code: 'AGENT_ERROR', message, source: 'agent', recoverable, timestamp: Date.now(), runId },
        },
      },
    ]
  },
  text(messageId: string, text: string, options: { chunkSize?: number; runId?: string } = {}): AGXEventInit[] {
    const runId = options.runId
    return [
      { type: 'MESSAGE_STARTED', runId, payload: { messageId, role: 'assistant' } },
      ...chunk(text, options.chunkSize ?? 8).map(
        (delta): AGXEventInit => ({ type: 'MESSAGE_CONTENT', runId, payload: { messageId, delta } }),
      ),
      { type: 'MESSAGE_END', runId, payload: { messageId } },
    ]
  },
  reasoning(reasoningId: string, text: string, options: { messageId?: string; chunkSize?: number; title?: string } = {}): AGXEventInit[] {
    return [
      { type: 'REASONING_STARTED', payload: { reasoningId, messageId: options.messageId, title: options.title } },
      ...chunk(text, options.chunkSize ?? 12).map(
        (delta): AGXEventInit => ({ type: 'REASONING_CONTENT', payload: { reasoningId, delta } }),
      ),
      { type: 'REASONING_END', payload: { reasoningId } },
    ]
  },
  toolCall(
    toolCallId: string,
    name: string,
    args: unknown,
    options: { messageId?: string; result?: unknown; chunkSize?: number } = {},
  ): AGXEventInit[] {
    const text = JSON.stringify(args ?? {})
    const events: AGXEventInit[] = [
      { type: 'TOOL_CALL_STARTED', payload: { toolCallId, name, messageId: options.messageId } },
      ...chunk(text, options.chunkSize ?? 16).map(
        (delta): AGXEventInit => ({ type: 'TOOL_CALL_ARGS', payload: { toolCallId, delta } }),
      ),
      { type: 'TOOL_CALL_END', payload: { toolCallId } },
    ]
    if ('result' in options) {
      events.push({ type: 'TOOL_CALL_RESULT', payload: { toolCallId, result: options.result } })
    }
    return events
  },
  toolResult(toolCallId: string, result: unknown): AGXEventInit[] {
    return [{ type: 'TOOL_CALL_RESULT', payload: { toolCallId, result } }]
  },
  interrupt(interrupt: InterruptInit): AGXEventInit[] {
    return [{ type: 'INTERRUPT_REQUESTED', payload: { interrupt } }]
  },
  ui(ui: UIInit): AGXEventInit[] {
    return [{ type: 'UI_RENDER', payload: { ui } }]
  },
  step(name: string, run: () => AGXEventInit[] = () => []): AGXEventInit[] {
    return [{ type: 'STEP_STARTED', payload: { name } }, ...run(), { type: 'STEP_FINISHED', payload: { name } }]
  },
  activity(
    activityId: string,
    activityType: string,
    updates: Array<{ content?: Record<string, unknown>; progress?: number }>,
    options: { title?: string } = {},
  ): AGXEventInit[] {
    return [
      { type: 'ACTIVITY_STARTED', payload: { activityId, activityType, title: options.title, content: {} } },
      ...updates.map((u): AGXEventInit => ({ type: 'ACTIVITY_UPDATED', payload: { activityId, ...u } })),
      { type: 'ACTIVITY_END', payload: { activityId } },
    ]
  },
  /** Full assistant turn: run → text → finish. */
  turn(runId: string, messageId: string, text: string): AGXEventInit[] {
    return [...fixtures.runStarted(runId), ...fixtures.text(messageId, text, { runId }), ...fixtures.runFinished(runId)]
  },
}

/** Mock handler replying with a fixed text, streamed in chunks. */
export function echoHandler(options: { prefix?: string; delay?: number; chunkSize?: number } = {}): MockHandler {
  return async ({ request, emit, sleep }) => {
    const lastUser = [...request.messages].reverse().find((m) => m.role === 'user')
    const text = lastUser?.content.map((p) => (p.type === 'text' ? p.text : '')).join('') ?? ''
    const messageId = `msg_${request.runId}`
    for (const ev of fixtures.text(messageId, `${options.prefix ?? 'Echo: '}${text}`, { chunkSize: options.chunkSize ?? 4 })) {
      if (options.delay) await sleep(options.delay)
      emit(ev)
    }
  }
}
