const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')
const { loader } = require('./htpr-6927-fixtures.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const HINT = 'Remove unsupported fields projectId from input; use only fields documented for this action. Use project_id instead of projectId. Did you mean project_id? Accepted fields: project_id, query.'
const RELAY_GLOBALS = ['Relay', 'RelayLive', 'Publisher', 'PublisherLive', 'RelayDown', 'Bus'].map((name) => `__hypertaskLegacySse${name}`)

function transports(sent) {
  class Transport {
    sessionId = 'fixture-session'
    async send(message) { sent.push(message) }
  }
  class Server {
    registerTool() {}
    async connect() {}
    async close() {}
  }
  class Redis {
    on() { return this }
    async connect() {}
    async subscribe() {}
    async unsubscribe() {}
    async publish() { return 0 }
    async quit() {}
    disconnect() {}
  }
  return loader({
    'server-only': {},
    './tools': { MCP_TOOLS: [{
      name: 'hypertask_search_tasks',
      description: 'Searches tasks',
      parameters: z.object({ project_id: z.number().optional(), query: z.string().optional() }).strict(),
      execute: async (args) => JSON.stringify({ success: true, args }),
    }] },
    './listQueryContract': { resolvePortableTools: (tools) => tools },
    '@/lib/prisma': { __esModule: true, default: {} },
    '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': false }),
    '@/lib/mcp/auth': {
      extractBearerToken: (header) => header?.replace(/^Bearer /, '') ?? null,
      validateMcpAuth: async () => ({ user: { id: 985 }, agentId: null }),
    },
    '@/lib/aiFeedback/automatic': { observeFeedbackTools: (tools) => tools, queueAiFeedback() {}, queueMcpAuthFailure() {} },
    '@/lib/aiFeedback/clientInfo': { rememberFeedbackClient() {} },
    '@/lib/telemetry/mcpSseAnalytics': { recordLegacyMcpRequest() {} },
    '@/lib/telemetry/mcpAnalytics': { recordMcpAnalytics() {}, safeMcpInputKeys: () => [] },
    '@modelcontextprotocol/sdk/server/mcp.js': { McpServer: Server },
    '@modelcontextprotocol/sdk/server/sse.js': { SSEServerTransport: Transport },
    ioredis: { __esModule: true, default: Redis },
  })('src/lib/mcp-server/handler.ts').mcpHandler
}

test('HTTP and legacy SSE serve one catalog and the same renamed field hint', async (t) => {
  const previousRedis = process.env.REDIS_URL
  const abort = new AbortController()
  t.after(() => {
    abort.abort()
    if (previousRedis === undefined) delete process.env.REDIS_URL
    else process.env.REDIS_URL = previousRedis
  })
  process.env.REDIS_URL = 'redis://fixture.invalid'
  for (const name of RELAY_GLOBALS) delete globalThis[name]
  const sent = []
  const mcpHandler = transports(sent)
  const headers = { Authorization: 'Bearer fixture-token', 'Content-Type': 'application/json' }
  const post = (path, body) => mcpHandler(new Request(`https://mcp.example.com${path}`, { method: 'POST', headers, body: JSON.stringify(body) }))
  const stream = await mcpHandler(new Request('https://mcp.example.com/sse', { headers: { Authorization: headers.Authorization }, signal: abort.signal }))
  assert.equal(stream.status, 200)

  async function both(method, params) {
    const body = { jsonrpc: '2.0', id: 1, method, params }
    const http = await (await post('/mcp', body)).json()
    assert.equal((await post('/message?sessionId=fixture-session', body)).status, 202)
    return { http: http.result, sse: sent.at(-1).result }
  }

  const listed = await both('tools/list', {})
  assert.ok(listed.http.tools.some((tool) => tool.name === 'hypertask_search'))
  assert.deepEqual(listed.sse.tools, listed.http.tools)

  const refused = await both('tools/call', { name: 'hypertask_search', arguments: { action: 'tasks', input: { projectId: 15 } } })
  assert.equal(refused.http.content[0].text, HINT)
  assert.deepEqual(refused.sse, refused.http)
})
