import { createAgent, type Agent, type AGXEvent } from '@agx-js/core'
import { AGUIStreamAdapter } from '@agx-js/protocol-agui'
// 与 examples/server 使用的是同一个脚本化 Agent，这里直接在浏览器里运行，不需要后端
// @ts-expect-error 纯 JS 模块
import { runDemoAgent } from '../../../examples/shared/demo-agent.mjs'

/** 创建一个运行在浏览器里的演示 Agent（真实的 AG-UI 事件流）。 */
export function createDemoAgent(sessionId: string): Agent {
  const agent = createAgent({
    adapter: new AGUIStreamAdapter({ run: (input, signal) => runDemoAgent(input, signal) }),
    sessionId,
    notify: (flush) => requestAnimationFrame(flush),
  })

  // 前端工具：演示 Agent 说“天气”时会调用它，在浏览器中执行
  agent.registerTool<{ city: string }>({
    name: 'get_weather',
    description: '查询城市天气（在浏览器中执行）',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    handler: async ({ city }, ctx) => {
      for (let i = 1; i <= 4; i++) {
        await new Promise((r) => setTimeout(r, 200))
        ctx.reportProgress(i / 4, `正在查询 ${city} 的天气…`)
      }
      const conditions = ['晴', '多云', '小雨', '大风']
      return { city, temperature: 12 + Math.round(Math.random() * 15), condition: conditions[Math.floor(Math.random() * 4)] }
    },
  })
  return agent
}

export const DEMO_PROMPTS = [
  { label: '🔍 搜索', text: '搜索 AG-UI 协议' },
  { label: '🗑️ 删除（需审批）', text: '删除报告' },
  { label: '📝 表单', text: '填写一个表单' },
  { label: '🌤️ 前端工具', text: '巴黎的天气' },
  { label: '📋 计划', text: '制定一个计划' },
  { label: '💥 报错', text: '报错' },
  { label: '💬 普通对话', text: '介绍一下 AGX' },
]

export type { AGXEvent }
