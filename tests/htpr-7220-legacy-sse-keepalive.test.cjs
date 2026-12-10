const assert = require('node:assert/strict')
const test = require('node:test')
const { loadModule, stubModule } = require('./helpers/loadModule.cjs')

const stubs = {
  'server-only': {},
  '@/lib/flags': { isFeatureEnabled: async () => false },
  '@/lib/aiFeedback/automatic': { observeFeedbackTools: (tools) => tools },
  '@/lib/aiFeedback/clientInfo': { rememberFeedbackClient: () => {} },
  './stateless-http': {
    handleStatelessMcpRequest: async () => new Response(null, { status: 202 }),
    MCP_SERVER_INFO: { name: 'test', version: '0.0.0' },
  },
  './consolidated-tools': { selectMcpTools: (tools) => tools },
  '@/lib/mcp/agents/scopes': { getAgentRole: async () => undefined },
  '@/lib/mcp/operationContext': { withMcpExecutionContext: (_token, _ctx, fn) => fn() },
}

const { handleLegacySseRequest, LEGACY_SSE_KEEPALIVE_MS } = loadModule('src/lib/mcp-server/legacy-sse.ts', stubs, { cache: new Map() })

async function openStream(t) {
  process.env.REDIS_URL = 'redis://fake'
  delete globalThis.__hypertaskLegacySseRelay
  delete globalThis.__hypertaskLegacySseRelayLive
  delete globalThis.__hypertaskLegacySsePublisher
  delete globalThis.__hypertaskLegacySsePublisherLive
  delete globalThis.__hypertaskLegacySseRelayDown
  delete globalThis.__hypertaskLegacySseBus
  const clients = []
  stubModule(t, 'ioredis', {
    __esModule: true,
    default: class {
      constructor() { clients.push(this); this.commands = [] }
      on() { return this }
      connect() { this.commands.push('connect'); return Promise.resolve() }
      subscribe() { this.commands.push('subscribe'); return Promise.resolve() }
      unsubscribe() { return Promise.resolve() }
      publish() { this.commands.push('publish'); return Promise.resolve(0) }
      quit() { return Promise.resolve() }
      disconnect() {}
    },
  })
  const abort = new AbortController()
  t.after(() => abort.abort())
  const response = await handleLegacySseRequest(
    new Request('https://app.hypertask.ai/sse', { headers: { accept: 'text/event-stream' }, signal: abort.signal }),
    { clientId: '985', token: 'test', scopes: [] },
    [],
  )
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      text += decoder.decode(value)
    }
  })()
  return { LEGACY_SSE_KEEPALIVE_MS, read: () => text, pump, commands: () => clients.flatMap((client) => client.commands) }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('a quiet legacy SSE stream sends a keep-alive every minute without Redis', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const stream = await openStream(t)
  assert.equal(stream.LEGACY_SSE_KEEPALIVE_MS, 60000)
  await tick()
  assert.match(stream.read(), /event: endpoint/)
  assert.doesNotMatch(stream.read(), /keepalive/)
  t.mock.timers.tick(60000)
  await tick()
  assert.equal(stream.read().match(/: keepalive\n\n/g)?.length, 1)
  t.mock.timers.tick(60000 * 4)
  await tick()
  assert.equal(stream.read().match(/: keepalive\n\n/g)?.length, 5)
  assert.equal(stream.commands().includes('ping'), false)
  assert.equal(stream.commands().includes('publish'), false)
})

test('keep-alives continue when unrelated feature flags are disabled', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const stream = await openStream(t)
  t.mock.timers.tick(60000 * 6)
  await tick()
  assert.match(stream.read(), /: keepalive\n\n/)
})
