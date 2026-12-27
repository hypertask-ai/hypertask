const test = require('node:test')
const assert = require('node:assert/strict')
const picomatch = require('next/dist/compiled/picomatch')
const { NextRequest } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const { loader } = require('./htpr-6927-fixtures.cjs')
const { executeCodeWorker } = loadModule('src/lib/mcp-server/code-sandbox-host.ts')
const { CODE_MODE_LIMITS: limits } = loadModule('src/lib/mcp-server/code-sandbox.ts')

for (const code of [
  'while (true) {}',
  'while (true) await Promise.resolve()',
  'const a = []; for (let i = 0; i < 200000; i++) a.push(i); for (;;) a.indexOf(-1)',
]) {
  test(`the CPU budget kills "${code}" while the main thread keeps ticking`, async () => {
    let last = performance.now(), stall = 0
    const ping = setInterval(() => { stall = Math.max(stall, performance.now() - last); last = performance.now() }, 5)
    try { await assert.rejects(executeCodeWorker(code, async () => null), /more than 250 ms of CPU/) } finally { clearInterval(ping) }
    assert.ok(stall < limits.guestCpuMs, `main thread stalled for ${stall} ms`)
  })
}

test('waiting on a tool spends no CPU budget, and a call the script never awaits still finishes', async () => {
  let finished = false
  const slow = () => new Promise((resolve) => setTimeout(() => { finished = true; resolve() }, limits.guestCpuMs * 3))
  assert.equal(await executeCodeWorker("hypertask.call('slow'); return 5", slow), 5)
  assert.equal(finished, true)
})

test('runs over the per-instance cap are refused and the slots come back', async () => {
  const runs = await Promise.allSettled(Array.from({ length: limits.maxConcurrent + 1 }, () => executeCodeWorker('return 1', async () => null)))
  assert.equal(runs.filter(({ status }) => status === 'fulfilled').length, limits.maxConcurrent)
  assert.match(runs.at(-1).reason.message, /busy/)
  assert.equal(await executeCodeWorker('return 2', async () => null), 2)
})

test('the server build ships the worker with the MCP transports only', () => {
  const [[key, files]] = Object.entries(require('../next.config.js').outputFileTracingIncludes).filter(([, list]) => list.some((file) => file.includes('quickjs')))
  const ships = picomatch(key, { dot: true, contains: true })
  for (const route of ['/mcp', '/app/mcp', '/app/sse', '/app/message']) assert.equal(ships(route), true, route)
  for (const route of ['/api/mcp/tasks', '/app/api/mcp/tasks', '/app/api/chat/messages']) assert.equal(ships(route), false, route)
  assert.ok(files.includes('./src/lib/mcp-server/code-sandbox-worker.ts'))
})

function transport(t, { on = true, redisDown = false } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: 90_000 })
  const previous = process.env.MCP_RATE_LIMIT_PER_MINUTE
  process.env.MCP_RATE_LIMIT_PER_MINUTE = '3'
  t.after(() => { if (previous === undefined) delete process.env.MCP_RATE_LIMIT_PER_MINUTE; else process.env.MCP_RATE_LIMIT_PER_MINUTE = previous })
  const counts = new Map()
  const incr = async (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)
  const extractBearerToken = (header) => header?.replace(/^Bearer ?/, '') || null
  const shared = {
    '@/lib/flags': stubFlags({ 'htpr-10657-mcp-abuse-limits': on, 'htpr-10150-relaxed-mcp-rate-limits': false, 'htpr-10873-rate-limit-headers': false, 'htpr-9816-mcp-code-mode': false, 'htpr-11108-user-rate-limit-fallback': true }),
    '@/lib/redis': { getRedis: async () => { if (redisDown) throw new Error('redis down'); return { incr, expire: async () => 1 } } },
  }
  const { checkMcpRateLimit } = loadModule('src/lib/mcp/auth/rateLimit.ts', { ...shared, './session': { extractBearerToken } })
  const users = { 'ann-laptop': 1, 'ann-phone': 1, bob: 2 }
  const validateMcpAuth = async (request) => {
    const id = users[extractBearerToken(request.headers.get('Authorization'))]
    return id ? { user: { id }, agentId: null } : null
  }
  const { mcpHandler } = loader({
    ...shared,
    'server-only': {},
    './tools': { MCP_TOOLS: [] },
    './mcp-http': { handleMcpHttp: async () => Response.json({ ok: true }) },
    '@/lib/prisma': { __esModule: true, default: {} },
    '@/lib/mcp/auth': { checkMcpRateLimit, extractBearerToken, validateMcpAuth },
    '@/lib/aiFeedback/automatic': { observeFeedbackTools: (tools) => tools, queueAiFeedback() {}, queueMcpAuthFailure() {} },
    '@/lib/telemetry/mcpSseAnalytics': { recordLegacyMcpRequest() {} },
  })('src/lib/mcp-server/handler.ts')
  const request = (token, ip = '203.0.113.1') => new NextRequest('https://x.invalid/mcp', { headers: { 'x-forwarded-for': ip, Authorization: `Bearer ${token}` } })
  const statuses = async (...tokens) => { const seen = []; for (const token of tokens) seen.push((await mcpHandler(request(token))).status); return seen }
  return { checkMcpRateLimit, mcpHandler, request, statuses }
}

test('/mcp returns 429 with Retry-After per user across tokens, or per IP without a valid token', async (t) => {
  const { checkMcpRateLimit, mcpHandler, request, statuses } = transport(t)
  assert.deepEqual(await statuses('ann-laptop', 'ann-phone', 'ann-laptop', 'ann-phone', 'bob'), [200, 200, 200, 429, 200])
  assert.equal((await mcpHandler(request('ann-phone'))).headers.get('Retry-After'), '30')
  assert.equal(await checkMcpRateLimit(request('ann-phone')), null)
  assert.deepEqual(await statuses('', 'wrong', '', 'wrong'), [401, 401, 401, 429])
  assert.equal((await mcpHandler(request('', '203.0.113.2'))).status, 401)
})

test('the per IP limit holds while Redis is down', async (t) => {
  assert.deepEqual(await transport(t, { redisDown: true }).statuses('', '', '', ''), [401, 401, 401, 429])
})

test('flag off leaves the MCP transport unlimited', async (t) => {
  assert.deepEqual(await transport(t, { on: false }).statuses('', '', '', '', 'bob', 'bob', 'bob', 'bob'), [401, 401, 401, 401, 200, 200, 200, 200])
})
