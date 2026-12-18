// @vitest-environment jsdom
import { beforeAll, afterEach, describe, expect, it } from 'vitest'
import { createTestAgent, fixtures } from '@agx-js/core'
import { defineAGXElements, h, patchChildren, setDefaultAgent, type AGXProvider } from '@agx-js/web-components'

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

beforeAll(() => defineAGXElements())
afterEach(() => {
  document.body.innerHTML = ''
  setDefaultAgent(undefined)
})

describe('vdom', () => {
  it('patches keyed children in place, preserving nodes', () => {
    const root = document.createElement('div')
    patchChildren(root, [h('p', { key: 'a' }, 'A'), h('p', { key: 'b' }, 'B'), h('p', { key: 'c' }, 'C')])
    const [a, b, c] = Array.from(root.children)
    patchChildren(root, [h('p', { key: 'c' }, 'C2'), h('p', { key: 'a' }, 'A'), h('span', null, 'new')])
    expect(root.innerHTML).toBe('<p>C2</p><p>A</p><span>new</span>')
    expect(root.children[0]).toBe(c)
    expect(root.children[1]).toBe(a)
    expect(b!.isConnected).toBe(false)
  })

  it('handles events, properties and attribute removal', () => {
    const root = document.createElement('div')
    let clicks = 0
    patchChildren(root, [h('input', { value: 'x', disabled: true, 'data-a': '1' })])
    const input = root.firstChild as HTMLInputElement
    expect(input.value).toBe('x')
    expect(input.disabled).toBe(true)
    patchChildren(root, [h('input', { value: 'y', onClick: () => clicks++ })])
    expect(root.firstChild).toBe(input)
    expect(input.value).toBe('y')
    expect(input.disabled).toBe(false)
    expect(input.hasAttribute('data-a')).toBe(false)
    input.click()
    expect(clicks).toBe(1)
  })
})

describe('AGX custom elements', () => {
  it('renders the chat through <agx-provider>', async () => {
    const agent = createTestAgent()
    document.body.innerHTML = '<agx-provider><agx-message-list></agx-message-list><agx-status></agx-status></agx-provider>'
    ;(document.querySelector('agx-provider') as AGXProvider).agent = agent
    await flush()
    expect(document.querySelector('.agx-message-list__empty')).toBeTruthy()
    agent.receive([
      { type: 'MESSAGE_ADDED', payload: { message: { id: 'u', role: 'user', content: 'hi' } } },
      ...fixtures.runStarted('r1'),
      ...fixtures.text('m1', 'Some **bold**'),
      ...fixtures.toolCall('t1', 'search_web', { q: 1 }, { messageId: 'm1', result: 'ok' }),
      ...fixtures.runFinished('r1'),
    ])
    await flush()
    const msgs = document.querySelectorAll('agx-message')
    expect(msgs).toHaveLength(2)
    expect(msgs[1]!.getAttribute('data-role')).toBe('assistant')
    expect(msgs[1]!.classList.contains('agx-message')).toBe(true)
    expect(msgs[1]!.querySelector('strong')!.textContent).toBe('bold')
    expect(document.querySelector('.agx-tool-call')!.getAttribute('data-status')).toBe('completed')
    expect(document.querySelector('.agx-status')!.textContent).toContain('Done')
  })

  it('streams updates into existing DOM nodes', async () => {
    const agent = createTestAgent()
    setDefaultAgent(agent)
    document.body.innerHTML = '<agx-message-list></agx-message-list>'
    agent.receive([...fixtures.runStarted('r1'), { type: 'MESSAGE_STARTED', payload: { messageId: 'm' } }, { type: 'MESSAGE_CONTENT', payload: { messageId: 'm', delta: 'Hel' } }])
    await flush()
    const el = document.querySelector('agx-message')!
    agent.receive({ type: 'MESSAGE_CONTENT', payload: { messageId: 'm', delta: 'lo' } })
    await flush()
    expect(document.querySelector('agx-message')).toBe(el)
    expect(el.querySelector('.agx-message__text')!.textContent).toBe('Hello')
  })

  it('approves interrupts and submits generative forms', async () => {
    const agent = createTestAgent({ handler: async () => {} })
    setDefaultAgent(agent)
    agent.receive([
      ...fixtures.runStarted('r1'),
      ...fixtures.interrupt({ id: 'i1', message: '是否执行删除操作？', actions: ['approve', 'reject'] }),
      ...fixtures.ui({ id: 'f', type: 'form', schema: { name: 'string' } }),
      ...fixtures.runFinished('r1'),
    ])
    document.body.innerHTML = '<agx-message-list></agx-message-list>'
    await flush()
    expect(document.querySelector('.agx-interrupt__message')!.textContent).toBe('是否执行删除操作？')
    ;(document.querySelector('[data-action="approve"]') as HTMLButtonElement).click()
    await flush()
    expect(agent.getState().interrupts.i1!.status).toBe('resolved')

    const input = document.querySelector('agx-form input') as HTMLInputElement
    input.value = 'Ada'
    input.dispatchEvent(new Event('input'))
    await flush()
    ;(document.querySelector('agx-form [data-action="submit"]') as HTMLButtonElement).click()
    await flush()
    expect(agent.getState().ui.f!.status).toBe('submitted')
    expect(agent.getState().ui.f!.value).toEqual({ name: 'Ada' })
  })

  it('composer sends and toggles stop', async () => {
    let release!: () => void
    const agent = createTestAgent({ handler: () => new Promise<void>((r) => (release = r)) })
    setDefaultAgent(agent)
    document.body.innerHTML = '<agx-composer></agx-composer>'
    await flush()
    const ta = document.querySelector('agx-composer textarea') as HTMLTextAreaElement
    ta.value = 'hello wc'
    ta.dispatchEvent(new Event('input'))
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await flush()
    expect(document.querySelector('[data-action="stop"]')).toBeTruthy()
    expect(agent.mock.runRequests[0]!.messages[0]!.content).toEqual([{ type: 'text', text: 'hello wc' }])
    release()
    await agent.waitForIdle()
    await flush()
    expect(document.querySelector('[data-action="send"]')).toBeTruthy()
  })

  it('<agx-chat> builds a full layout', async () => {
    setDefaultAgent(createTestAgent())
    document.body.innerHTML = '<agx-chat></agx-chat>'
    await flush()
    expect(document.querySelector('agx-chat agx-message-list')).toBeTruthy()
    expect(document.querySelector('agx-chat agx-composer.agx-composer')).toBeTruthy()
  })
})
