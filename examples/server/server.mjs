/**
 * Zero-dependency AG-UI server (HTTP POST + Server-Sent Events).
 *
 *   node examples/server/server.mjs          → http://localhost:8787/api/agui
 *
 * POST /api/agui   body: RunAgentInput   → text/event-stream of AG-UI events
 * GET  /health                           → 200 ok
 */

import { createServer } from 'node:http'
import { runDemoAgent } from '../shared/demo-agent.mjs'

const PORT = Number(process.env.PORT ?? 8787)

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization')
}

async function readJson(req) {
  let body = ''
  for await (const chunk of req) body += chunk
  return JSON.parse(body || '{}')
}

const server = createServer(async (req, res) => {
  cors(res)
  if (req.method === 'OPTIONS') return res.writeHead(204).end()
  if (req.method === 'GET' && req.url === '/health') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok')
  if (req.method !== 'POST' || !req.url?.startsWith('/api/agui')) return res.writeHead(404).end('not found')

  let input
  try {
    input = await readJson(req)
    if (!input.threadId || !input.runId || !Array.isArray(input.messages)) throw new Error('invalid RunAgentInput')
  } catch (e) {
    return res.writeHead(400, { 'Content-Type': 'text/plain' }).end(String(e.message ?? e))
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  const controller = new AbortController()
  res.on('close', () => controller.abort())
  const started = Date.now()
  let count = 0
  try {
    for await (const event of runDemoAgent(input, controller.signal)) {
      if (controller.signal.aborted) break
      res.write(`data: ${JSON.stringify({ ...event, timestamp: Date.now() })}\n\n`)
      count++
    }
  } catch (e) {
    if (e?.name !== 'AbortError') {
      res.write(`data: ${JSON.stringify({ type: 'RUN_ERROR', message: String(e?.message ?? e) })}\n\n`)
    }
  }
  console.log(`[agui] run ${input.runId} → ${count} events in ${Date.now() - started}ms${controller.signal.aborted ? ' (aborted)' : ''}`)
  res.end()
})

server.listen(PORT, () => {
  console.log(`AG-UI demo server listening on http://localhost:${PORT}/api/agui`)
})
