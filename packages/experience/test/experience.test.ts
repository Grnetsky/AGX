import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestAgent, fixtures } from '@agx-js/core'
import {
  computeExperience,
  createAgentExperience,
  createComposer,
  createComponentRegistry,
  createErrorExperience,
  createFormController,
  createGenerativeUIExperience,
  createInterruptExperience,
  createMessageExperience,
  createMessageListExperience,
  createProgressExperience,
  createTaskExperience,
  createToolExperience,
  en,
  normalizeFormSchema,
  setExperienceLabels,
  toolExperience,
  zhCN,
} from '@agx-js/experience'

afterEach(() => setExperienceLabels(en))

describe('tool experience', () => {
  it('derives capabilities and actions (spec §10)', async () => {
    const agent = createTestAgent()
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('tool_123', 'search_web', { q: 'agx' })])
    const exp = createToolExperience({ agent, toolCallId: 'tool_123' })
    const snap = exp.getSnapshot()!
    expect(snap).toMatchObject({ status: 'running', name: 'search_web', title: 'Search web', canCancel: true, canApprove: false })
    expect(snap.actions.map((a) => a.type)).toEqual(['cancel'])

    agent.receive(fixtures.interrupt({ id: 'i1', message: 'ok?', toolCallId: 'tool_123' }))
    const waiting = exp.getSnapshot()!
    expect(waiting.canApprove).toBe(true)
    expect(waiting.actions.map((a) => a.type)).toEqual(['reject', 'approve'])
    expect(waiting.statusLabel).toBe('Needs approval')

    agent.receive([{ type: 'TOOL_CALL_ERROR', payload: { toolCallId: 'tool_123', error: { message: 'x' } } }, ...fixtures.runFinished('r1')])
    expect(exp.getSnapshot()!.canRetry).toBe(true)
  })

  it('is memoised: same snapshot when unrelated state changes', () => {
    const agent = createTestAgent()
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'a', {})])
    const exp = createToolExperience({ agent, toolCallId: 't1' })
    const listener = vi.fn()
    exp.subscribe(listener)
    const before = exp.getSnapshot()
    agent.receive(fixtures.text('m9', 'unrelated'))
    expect(exp.getSnapshot()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
    agent.receive(fixtures.toolResult('t1', 'done'))
    expect(listener).toHaveBeenCalledTimes(1)
    expect(exp.getSnapshot()!.resultText).toBe('done')
  })

  it('actions dispatch commands', async () => {
    const agent = createTestAgent()
    const dispatch = vi.spyOn(agent, 'dispatch')
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.toolCall('t1', 'a', {})])
    const snap = computeExperience(toolExperience, agent.getState(), { toolCallId: 't1' }, (c) => agent.dispatch(c))!
    await snap.actions[0]!.run()
    expect(dispatch).toHaveBeenCalledWith({ type: 'TOOL_CANCEL', toolCallId: 't1' })
  })
})

describe('message experiences', () => {
  it('builds parts with reasoning labels and typing indicator', () => {
    const agent = createTestAgent()
    agent.receive({ type: 'MESSAGE_ADDED', payload: { message: { id: 'u1', role: 'user', content: 'hi' } } })
    agent.receive(fixtures.runStarted('r1'))
    const list = createMessageListExperience({ agent })
    expect(list.getSnapshot().showTypingIndicator).toBe(true)
    agent.receive([
      { type: 'REASONING_STARTED', timestamp: 1000, payload: { reasoningId: 'th', title: 'plan' } },
      { type: 'REASONING_CONTENT', payload: { reasoningId: 'th', delta: 'hmm' } },
      { type: 'REASONING_END', timestamp: 4000, payload: { reasoningId: 'th' } },
      ...fixtures.text('m1', 'Hello'),
      ...fixtures.toolCall('t1', 'x', {}, { messageId: 'm1', result: 1 }),
      ...fixtures.runFinished('r1'),
    ])
    const l = list.getSnapshot()
    expect(l.showTypingIndicator).toBe(false)
    expect(l.messageIds).toEqual(['u1', 'm1'])
    const m = createMessageExperience({ agent, messageId: 'm1' }).getSnapshot()!
    expect(m.parts.map((p) => p.type)).toEqual(['reasoning', 'text', 'tool-call'])
    expect(m.parts[0]).toMatchObject({ label: 'Thought for 3s', isStreaming: false })
    expect(m.text).toBe('Hello')
    expect(m.isLatest).toBe(true)
    expect(m.canRetry).toBe(true)
  })
})

describe('interrupt experience', () => {
  it('exposes approve/reject actions and resolves', async () => {
    const agent = createTestAgent({ handler: async () => {} })
    agent.receive([...fixtures.runStarted('r1'), ...fixtures.interrupt({ id: 'i1', message: '是否执行删除操作？', actions: ['approve', 'reject'] }), ...fixtures.runFinished('r1')])
    setExperienceLabels(zhCN)
    const exp = createInterruptExperience({ agent, interruptId: 'i1' })
    const s = exp.getSnapshot()!
    expect(s.title).toBe('Agent 请求执行操作')
    expect(s.actions.map((a) => [a.type, a.label, a.intent])).toEqual([
      ['approve', '允许', 'primary'],
      ['reject', '拒绝', 'danger'],
    ])
    await s.actions[0]!.run()
    expect(agent.getState().interrupts.i1!.status).toBe('resolved')
    expect(agent.mock.runRequests[0]!.resume).toMatchObject({ interruptId: 'i1', result: 'approve' })
  })

  it('exposes form fields for input interrupts', () => {
    const agent = createTestAgent()
    agent.receive(fixtures.interrupt({ id: 'i2', type: 'input', message: 'Who?', schema: { name: 'string', age: 'number?' } }))
    const s = createInterruptExperience({ agent, interruptId: 'i2' }).getSnapshot()!
    expect(s.fields!.map((f) => [f.name, f.type, f.required])).toEqual([
      ['name', 'string', true],
      ['age', 'number', false],
    ])
    expect(s.actions.map((a) => a.type)).toEqual(['cancel'])
  })
})

describe('forms', () => {
  it('normalises shorthand, JSON schema and field lists', () => {
    expect(normalizeFormSchema({ name: 'string', age: 'number' }).map((f) => [f.name, f.type, f.label])).toEqual([
      ['name', 'string', 'Name'],
      ['age', 'number', 'Age'],
    ])
    const js = normalizeFormSchema({
      type: 'object',
      required: ['email'],
      properties: {
        email: { type: 'string', format: 'email', title: 'E-mail' },
        plan: { type: 'string', enum: ['free', 'pro'] },
        seats: { type: 'integer', minimum: 1 },
        agree: { type: 'boolean' },
      },
    })
    expect(js.map((f) => [f.name, f.type, f.required])).toEqual([
      ['email', 'email', true],
      ['plan', 'select', false],
      ['seats', 'integer', false],
      ['agree', 'boolean', false],
    ])
    expect(normalizeFormSchema([{ name: 'color', options: ['red', 'blue'] }])[0]!.type).toBe('select')
  })

  it('validates, coerces and submits', () => {
    const form = createFormController({ type: 'object', required: ['name', 'age'], properties: { name: { type: 'string' }, age: { type: 'integer', minimum: 18 } } })
    let r = form.submit()
    expect(r.ok).toBe(false)
    expect(form.getSnapshot().errors).toEqual({ name: 'This field is required', age: 'This field is required' })
    form.setValue('name', 'Ada')
    form.setValue('age', '12')
    expect(form.getSnapshot().errors.age).toBe('Must be ≥ 18')
    form.setValue('age', '36')
    r = form.submit()
    expect(r).toEqual({ ok: true, value: { name: 'Ada', age: 36 } })
  })
})

describe('composer', () => {
  it('submits drafts and reflects agent status', async () => {
    let release!: () => void
    const agent = createTestAgent({ handler: () => new Promise<void>((r) => (release = r)) })
    const composer = createComposer({ agent })
    expect(composer.getSnapshot().canSubmit).toBe(false)
    composer.setValue('  hello  ')
    expect(composer.getSnapshot().canSubmit).toBe(true)
    expect(composer.handleKeyDown({ key: 'Enter', shiftKey: true })).toBe(false)
    expect(composer.handleKeyDown({ key: 'Enter', isComposing: true })).toBe(false)
    expect(composer.handleKeyDown({ key: 'Enter' })).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    const snap = composer.getSnapshot()
    expect(snap.value).toBe('')
    expect(snap.isRunning).toBe(true)
    expect(snap.canStop).toBe(true)
    composer.setValue('another')
    expect(composer.getSnapshot().canSubmit).toBe(false)
    expect(agent.mock.runRequests[0]!.messages[0]!.content).toEqual([{ type: 'text', text: 'hello' }])
    release()
    await agent.waitForIdle()
    expect(composer.getSnapshot().canSubmit).toBe(true)
  })

  it('sends attachments as image/file content', async () => {
    const agent = createTestAgent({ handler: async () => {} })
    const composer = createComposer({ agent })
    composer.addAttachment({ name: 'a.png', mimeType: 'image/png', data: 'AAA' })
    composer.addAttachment({ name: 'b.pdf', mimeType: 'application/pdf', url: 'https://x/b.pdf' })
    await composer.submit()
    expect(agent.mock.runRequests[0]!.messages[0]!.content).toEqual([
      { type: 'image', url: 'data:image/png;base64,AAA', mimeType: 'image/png', alt: 'a.png' },
      { type: 'file', name: 'b.pdf', url: 'https://x/b.pdf', data: undefined, mimeType: 'application/pdf', size: undefined },
    ])
  })
})

describe('task / progress / agent / errors / generative ui', () => {
  it('builds tasks from plan activities and steps', () => {
    const agent = createTestAgent()
    agent.receive([...fixtures.runStarted('r1'), { type: 'STEP_STARTED', payload: { name: 'research_topic' } }])
    expect(createTaskExperience({ agent }).getSnapshot().tasks).toMatchObject([{ title: 'Research topic', status: 'running' }])
    agent.receive({
      type: 'ACTIVITY_STARTED',
      payload: { activityId: 'p', activityType: 'plan', content: { steps: [{ title: 'a', status: 'done' }, { title: 'b', status: 'in_progress' }, 'c'] } },
    })
    const t = createTaskExperience({ agent }).getSnapshot()
    expect(t.tasks.map((x) => x.status)).toEqual(['completed', 'running', 'pending'])
    expect(t.progress).toBeCloseTo(1 / 3)
    expect(createProgressExperience({ agent }).getSnapshot()).toMatchObject({ isActive: true, isIndeterminate: false, label: 'b' })
  })

  it('agent + error experiences', async () => {
    const agent = createTestAgent({
      handler: async () => {
        throw new Error('down')
      },
    })
    await agent.sendMessage('x')
    const a = createAgentExperience({ agent }).getSnapshot()
    expect(a).toMatchObject({ status: 'error', hasError: true, canRetry: true, statusLabel: 'Something went wrong' })
    const e = createErrorExperience({ agent }).getSnapshot()
    expect(e.latest!.message).toBe('down')
    expect(e.latest!.canRetry).toBe(true)
    await e.latest!.dismiss()
    expect(agent.getState().errors).toHaveLength(0)
  })

  it('generative UI experience submits', async () => {
    const agent = createTestAgent({ handler: async () => {} })
    agent.receive(fixtures.ui({ id: 'user-form', type: 'form', schema: { name: 'string', age: 'number' }, props: { title: 'About you' } }))
    const ui = createGenerativeUIExperience({ agent, uiId: 'user-form' }).getSnapshot()!
    expect(ui.fields!.map((f) => f.name)).toEqual(['name', 'age'])
    expect(ui.title).toBe('About you')
    await ui.submit({ name: 'Ada', age: 36 })
    expect(agent.getState().ui['user-form']!.status).toBe('submitted')
    const sent = agent.mock.runRequests[0]!.messages.at(-1)!
    expect(sent.metadata).toMatchObject({ uiSubmission: 'user-form', hidden: true })
  })

  it('component registry resolves wildcards and fallback', () => {
    const r = createComponentRegistry<string>({ form: 'Form', 'chart.*': 'Chart' }, 'Fallback')
    expect(r.resolve('form')).toBe('Form')
    expect(r.resolve('chart.bar')).toBe('Chart')
    expect(r.resolve('nope')).toBe('Fallback')
  })
})

import { parseMarkdown, parseInline } from '@agx-js/experience'

describe('markdown', () => {
  it('parses blocks and inline', () => {
    const ast = parseMarkdown('# Title\n\nHello **bold** and `code` [x](https://a.b)\n\n- one\n- two *em*\n\n1. first\n2. second\n\n> quote\n\n```ts\nconst a = 1\n```\n\n---')
    expect(ast.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'blockquote', 'code', 'hr'])
    expect(ast[1]).toEqual({
      type: 'paragraph',
      children: [
        { type: 'text', text: 'Hello ' },
        { type: 'strong', children: [{ type: 'text', text: 'bold' }] },
        { type: 'text', text: ' and ' },
        { type: 'code', text: 'code' },
        { type: 'text', text: ' ' },
        { type: 'link', href: 'https://a.b', children: [{ type: 'text', text: 'x' }] },
      ],
    })
    expect(ast[5]).toEqual({ type: 'code', lang: 'ts', text: 'const a = 1', open: false })
  })

  it('tolerates unclosed fences while streaming and blocks unsafe links', () => {
    expect(parseMarkdown('```js\nlet x')).toEqual([{ type: 'code', lang: 'js', text: 'let x', open: true }])
    expect(parseInline('[click](javascript:alert(1))')).toEqual([{ type: 'text', text: 'click' }, { type: 'text', text: ')' }])
    expect(parseInline('snake_case_name')).toEqual([{ type: 'text', text: 'snake_case_name' }])
  })
})
