// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createTestAgent, fixtures, normalizeEvent } from '@agx-js/core'
import { buildStateTree, createDevtools, formatStateTree, formatTimeline, mountDevtoolsPanel } from '@agx-js/devtools'

const at = (h: number, m: number, s: number) => new Date(2026, 0, 1, h, m, s).getTime()

describe('@agx-js/devtools', () => {
  it('formats a timeline like the spec', () => {
    const events = [
      { type: 'RUN_STARTED', timestamp: at(14, 21, 1), runId: 'r', payload: { runId: 'r' } },
      { type: 'MESSAGE_STARTED', timestamp: at(14, 21, 2), payload: { messageId: 'm' } },
      { type: 'TOOL_CALL_STARTED', timestamp: at(14, 21, 3), payload: { toolCallId: 't', name: 'search' } },
      { type: 'TOOL_CALL_END', timestamp: at(14, 21, 4), payload: { toolCallId: 't' } },
      { type: 'MESSAGE_END', timestamp: at(14, 21, 5), payload: { messageId: 'm' } },
      { type: 'RUN_FINISHED', timestamp: at(14, 21, 5), runId: 'r', payload: { runId: 'r' } },
    ].map((e) => normalizeEvent(e as never))
    expect(formatTimeline(events)).toBe(
      [
        '14:21:01 RUN_STARTED',
        '14:21:02 MESSAGE_STARTED\n          └── assistant',
        '14:21:03 TOOL_CALL_STARTED\n          └── search',
        '14:21:04 TOOL_CALL_END',
        '14:21:05 MESSAGE_END',
        '14:21:05 RUN_FINISHED',
      ].join('\n\n'),
    )
  })

  it('collapses streaming deltas', () => {
    const events = fixtures.text('m', 'hello world', { chunkSize: 2 }).map((e) => normalizeEvent(e))
    const text = formatTimeline(events)
    expect(text).toContain('MESSAGE_CONTENT ×6')
    expect(text).toContain('hello world')
  })

  it('builds the session tree', () => {
    const agent = createTestAgent()
    agent.receive([{ type: 'MESSAGE_ADDED', payload: { message: { id: 'u', role: 'user', content: 'hi' }, status: 'pending' } }])
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.text('m1', 'x'), ...fixtures.toolCall('t1', 'search', {}, { result: 'ok' }), ...fixtures.runFinished('r1')])
    const text = formatStateTree(buildStateTree(agent.getState()))
    expect(text).toContain('Session test-session')
    expect(text).toContain('└── Run r1 [completed]')
    expect(text).toContain('Tool Call search [completed]')
    expect(text).toContain('Message (user)')
  })

  it('records events, diffs, exports and replays', () => {
    const agent = createTestAgent()
    const dt = createDevtools(agent, { reduxDevtools: false })
    agent.receive(fixtures.turn('r1', 'm1', 'hello'))
    void agent.dispatch({ type: 'ERROR_DISMISS' })
    expect(dt.events.length).toBeGreaterThan(3)
    expect(dt.commands.map((c) => c.command.type)).toContain('ERROR_DISMISS')
    expect(dt.diff(0).some((op) => op.path.startsWith('/runs'))).toBe(true)
    const replayer = dt.importSession(dt.exportSession())
    replayer.seek(replayer.events.length)
    expect(replayer.state.messages.m1).toBeTruthy()
    dt.destroy()
  })

  it('mounts a panel', async () => {
    const agent = createTestAgent()
    const panel = mountDevtoolsPanel(agent, { open: true })
    agent.receive(fixtures.turn('r1', 'm1', 'hello'))
    await new Promise((r) => setTimeout(r, 150))
    const root = document.querySelector('[data-agx-devtools]')!.shadowRoot!
    expect(root.textContent).toContain('RUN_STARTED')
    panel.destroy()
    expect(document.querySelector('[data-agx-devtools]')).toBeNull()
  })
})
