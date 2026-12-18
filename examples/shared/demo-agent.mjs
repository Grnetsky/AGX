/**
 * A scripted demo agent that speaks real AG-UI events.
 *
 * Used by examples/server (over HTTP + SSE) and by the playground directly
 * in the browser (AGUIStreamAdapter), so the demo works without a backend.
 *
 * Try (EN / 中文):
 *   "search agent frameworks" / "搜索"   → steps, activity progress, tool call + result
 *   "delete the report" / "删除"          → tool call + human approval interrupt (resume)
 *   "fill a form" / "表单"                → generative UI form
 *   "weather in Paris" / "天气"           → frontend tool (executed in the browser)
 *   "make a plan" / "计划"                → live task plan activity
 *   "fail" / "报错"                       → run error (retry from the UI)
 *   anything else                        → reasoning + streamed markdown
 */

let seq = 0
const id = (p) => `${p}_${Date.now().toString(36)}_${(seq++).toString(36)}`

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    })
  })
}

function chunks(text, size = 6) {
  const out = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

function textOf(message) {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content
  return (message.content ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('')
}

const zh = (s) => /[一-鿿]/.test(s)

async function* streamText(text, signal, { speed = 18, messageId = id('msg') } = {}) {
  yield { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' }
  for (const c of chunks(text)) {
    await sleep(speed, signal)
    yield { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: c }
  }
  yield { type: 'TEXT_MESSAGE_END', messageId }
}

async function* streamReasoning(text, signal) {
  const messageId = id('reasoning')
  yield { type: 'REASONING_START', messageId }
  yield { type: 'REASONING_MESSAGE_START', messageId, role: 'reasoning' }
  for (const c of chunks(text, 8)) {
    await sleep(25, signal)
    yield { type: 'REASONING_MESSAGE_CONTENT', messageId, delta: c }
  }
  yield { type: 'REASONING_MESSAGE_END', messageId }
  yield { type: 'REASONING_END', messageId }
}

async function* toolCall(name, args, signal, parentMessageId) {
  const toolCallId = id('call')
  yield { type: 'TOOL_CALL_START', toolCallId, toolCallName: name, parentMessageId }
  for (const c of chunks(JSON.stringify(args), 5)) {
    await sleep(20, signal)
    yield { type: 'TOOL_CALL_ARGS', toolCallId, delta: c }
  }
  yield { type: 'TOOL_CALL_END', toolCallId }
  return toolCallId
}

/**
 * @param {import('@agx-js/protocol-agui').RunAgentInput} input
 * @param {AbortSignal} [signal]
 */
export async function* runDemoAgent(input, signal) {
  const { threadId, runId } = input
  const messages = input.messages ?? []
  const last = messages[messages.length - 1]
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')
  const prompt = textOf(lastUser).toLowerCase()
  const cn = zh(textOf(lastUser))
  const turns = messages.filter((m) => m.role === 'user').length

  yield { type: 'RUN_STARTED', threadId, runId }
  yield { type: 'STATE_SNAPSHOT', snapshot: { turns, lastPrompt: textOf(lastUser).slice(0, 80) } }

  /* ---------- resume after human approval ---------- */
  if (input.resume?.length) {
    const r = input.resume[0]
    const approved = r.status === 'resolved' && (r.payload === 'approve' || r.payload === true || r.payload?.approved === true)
    const pending = [...messages].reverse().find((m) => m.role === 'assistant' && m.toolCalls?.length)
    const call = pending?.toolCalls?.[0]
    if (call) {
      yield {
        type: 'TOOL_CALL_RESULT',
        messageId: id('result'),
        toolCallId: call.id,
        content: JSON.stringify(approved ? { deleted: JSON.parse(call.function.arguments).path, ok: true } : { ok: false, reason: 'rejected by user' }),
      }
    }
    yield* streamText(
      approved
        ? cn
          ? '✅ 已获得你的授权，文件已删除。'
          : '✅ Approved — the file has been deleted.'
        : cn
          ? '👌 好的，已取消删除操作，文件保持不变。'
          : '👌 Understood — nothing was deleted.',
      signal,
    )
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  /* ---------- continuation after a frontend tool ---------- */
  if (last?.role === 'tool') {
    let result
    try {
      result = JSON.parse(textOf(last))
    } catch {
      result = textOf(last)
    }
    const text =
      result && typeof result === 'object' && 'temperature' in result
        ? cn
          ? `${result.city} 当前 **${result.temperature}°C**，${result.condition}。（数据来自浏览器端执行的前端工具）`
          : `It's **${result.temperature}°C** and ${result.condition} in ${result.city}. _(computed by a frontend tool running in your browser)_`
        : cn
          ? `收到工具结果：\`${JSON.stringify(result)}\``
          : `Got the tool result: \`${JSON.stringify(result)}\``
    yield* streamText(text, signal)
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  /* ---------- generative UI submission ---------- */
  if (lastUser?.metadata?.uiSubmission || /^\{.*"name"/.test(textOf(lastUser))) {
    let value = {}
    try {
      value = JSON.parse(textOf(lastUser))
    } catch {}
    yield* streamText(
      cn
        ? `谢谢 **${value.name ?? '朋友'}**！已记录：\n\n${Object.entries(value).map(([k, v]) => `- **${k}**: ${v}`).join('\n')}`
        : `Thanks **${value.name ?? 'friend'}**! I recorded:\n\n${Object.entries(value).map(([k, v]) => `- **${k}**: ${v}`).join('\n')}`,
      signal,
    )
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  /* ---------- scenarios ---------- */
  if (/fail|error|报错|失败/.test(prompt)) {
    yield* streamText(cn ? '让我试试…' : 'Let me try…', signal)
    await sleep(300, signal)
    yield { type: 'RUN_ERROR', message: cn ? '模型服务暂时不可用（演示错误）' : 'Upstream model unavailable (demo error)', code: 'MODEL_UNAVAILABLE' }
    return
  }

  if (/search|搜索|查/.test(prompt)) {
    yield { type: 'STEP_STARTED', stepName: 'plan_search' }
    yield* streamReasoning(cn ? '用户想了解相关资料。我先拟定查询词，然后调用搜索工具，最后总结。' : 'The user wants information. I will draft a query, call the search tool, then summarize the findings.', signal)
    yield { type: 'STEP_FINISHED', stepName: 'plan_search' }
    yield { type: 'STEP_STARTED', stepName: 'search_web' }
    const messageId = id('msg')
    yield { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' }
    yield { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: cn ? '我来搜索一下。' : 'Let me search for that.' }
    const query = textOf(lastUser).replace(/^(search|搜索)\s*/i, '') || 'agent experience layer'
    const toolCallId = yield* toolCall('search_web', { query, limit: 3 }, signal, messageId)
    const activityId = id('activity')
    const sources = [
      { title: 'AG-UI Protocol', url: 'https://docs.ag-ui.com' },
      { title: 'Headless UI patterns', url: 'https://example.com/headless' },
      { title: 'Event sourcing for UIs', url: 'https://example.com/event-sourcing' },
    ]
    for (let i = 0; i <= sources.length; i++) {
      await sleep(260, signal)
      yield {
        type: 'ACTIVITY_SNAPSHOT',
        messageId: activityId,
        activityType: 'search',
        content: { title: cn ? `搜索 “${query}”` : `Searching “${query}”`, progress: i / sources.length, sources: sources.slice(0, i), status: i === sources.length ? 'completed' : 'running' },
      }
    }
    yield { type: 'TOOL_CALL_RESULT', messageId: id('result'), toolCallId, content: JSON.stringify({ results: sources }) }
    yield { type: 'TEXT_MESSAGE_END', messageId }
    yield { type: 'STEP_FINISHED', stepName: 'search_web' }
    yield { type: 'STEP_STARTED', stepName: 'summarize' }
    yield* streamText(
      cn
        ? `找到 **${sources.length}** 个结果：\n\n${sources.map((s, i) => `${i + 1}. [${s.title}](${s.url})`).join('\n')}\n\n**结论**：把协议、状态与 UI 解耦，可以让同一套 Agent 能力在多个框架中复用。`
        : `Found **${sources.length}** results:\n\n${sources.map((s, i) => `${i + 1}. [${s.title}](${s.url})`).join('\n')}\n\n**Takeaway:** decoupling protocol, state and UI lets one agent capability power many frameworks.`,
      signal,
    )
    yield { type: 'STEP_FINISHED', stepName: 'summarize' }
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  if (/delete|remove|删除/.test(prompt)) {
    const messageId = id('msg')
    yield* streamText(cn ? '这是一个危险操作，我需要你的确认。' : 'This is destructive, so I need your confirmation first.', signal, { messageId })
    const toolCallId = yield* toolCall('delete_file', { path: '/reports/q3-final.pdf' }, signal, messageId)
    yield {
      type: 'RUN_FINISHED',
      threadId,
      runId,
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: id('interrupt'),
            reason: 'tool_approval',
            message: cn ? '是否执行删除操作？/reports/q3-final.pdf 将被永久删除。' : 'Delete /reports/q3-final.pdf permanently?',
            toolCallId,
            metadata: { actions: ['reject', 'approve'] },
          },
        ],
      },
    }
    return
  }

  if (/form|表单|注册|sign ?up/.test(prompt)) {
    yield* streamText(cn ? '请填写下面的表单：' : 'Please fill in this form:', signal)
    yield {
      type: 'CUSTOM',
      name: 'agx.ui',
      value: {
        id: id('form'),
        type: 'form',
        props: { title: cn ? '个人信息' : 'About you', description: cn ? '提交后 Agent 会继续处理。' : 'The agent continues once you submit.', submitLabel: cn ? '提交' : 'Submit' },
        schema: {
          type: 'object',
          required: ['name', 'email'],
          properties: {
            name: { type: 'string', title: cn ? '姓名' : 'Name' },
            email: { type: 'string', format: 'email', title: cn ? '邮箱' : 'Email' },
            age: { type: 'integer', minimum: 1, title: cn ? '年龄' : 'Age' },
            plan: { type: 'string', enum: ['free', 'pro', 'team'], title: cn ? '套餐' : 'Plan' },
            newsletter: { type: 'boolean', title: cn ? '订阅新闻' : 'Subscribe to newsletter' },
          },
        },
      },
    }
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  if (/weather|天气/.test(prompt) && (input.tools ?? []).some((t) => t.name === 'get_weather')) {
    const messageId = id('msg')
    yield* streamText(cn ? '我用浏览器端工具查一下天气。' : "I'll check with the browser-side weather tool.", signal, { messageId })
    const city = /paris|巴黎/.test(prompt) ? 'Paris' : /tokyo|东京/.test(prompt) ? 'Tokyo' : cn ? '上海' : 'Shanghai'
    yield* toolCall('get_weather', { city }, signal, messageId)
    yield { type: 'RUN_FINISHED', threadId, runId, outcome: { type: 'success' } }
    return
  }

  if (/plan|计划|步骤/.test(prompt)) {
    const steps = cn ? ['理解需求', '拆解任务', '生成方案', '自检与优化'] : ['Understand the request', 'Break down tasks', 'Draft the solution', 'Review & refine']
    const activityId = id('plan')
    for (let i = 0; i <= steps.length; i++) {
      yield {
        type: 'ACTIVITY_SNAPSHOT',
        messageId: activityId,
        activityType: 'plan',
        content: {
          title: cn ? '执行计划' : 'Execution plan',
          progress: i / steps.length,
          steps: steps.map((s, j) => ({ title: s, status: j < i ? 'completed' : j === i ? 'in_progress' : 'pending' })),
          status: i === steps.length ? 'completed' : 'running',
        },
      }
      await sleep(500, signal)
    }
    yield* streamText(cn ? '计划已完成 ✅' : 'Plan complete ✅', signal)
    yield { type: 'RUN_FINISHED', threadId, runId }
    return
  }

  /* ---------- default: reasoning + markdown ---------- */
  yield* streamReasoning(
    cn ? '用户在打招呼或提问。我简单介绍 AGX，并给出可以尝试的指令。' : 'The user greets or asks something generic. Introduce AGX briefly and suggest things to try.',
    signal,
  )
  yield* streamText(
    cn
      ? `你好！我是 **AGX 演示 Agent** 👋\n\n同一个 Agent 正在被 **React**、**Vue** 和 **Web Components** 同时渲染——它们共享同一份 AGX State。\n\n试试这些：\n\n- \`搜索 AG-UI\` — 步骤、活动进度与工具调用\n- \`删除报告\` — Human-in-the-loop 审批\n- \`填写表单\` — Generative UI\n- \`巴黎天气\` — 浏览器端前端工具\n- \`做个计划\` — 任务进度\n- \`报错\` — 错误与重试`
      : `Hi! I'm the **AGX demo agent** 👋\n\nThe same agent is being rendered by **React**, **Vue** and **Web Components** at once — they all share one AGX state.\n\nTry:\n\n- \`search AG-UI\` — steps, activity progress, tool calls\n- \`delete the report\` — human-in-the-loop approval\n- \`fill a form\` — generative UI\n- \`weather in Paris\` — a frontend tool running in your browser\n- \`make a plan\` — live task progress\n- \`fail\` — errors & retry`,
    signal,
  )
  yield { type: 'RUN_FINISHED', threadId, runId }
}
