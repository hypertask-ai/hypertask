const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest, NextResponse } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const MESSAGE = 'Rate limit exceeded. Please slow down and try again shortly.'
const jwtFor = payload => ['{"alg":"HS256"}', JSON.stringify(payload), 'signature']
  .map(part => Buffer.from(part).toString('base64url')).join('.')
const human = jwtFor({ userId: 6 })
const agent = jwtFor({ userId: 6, agentId: 'agent-1' })

function harness(t, { on = true, used = 0 } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: 90_000 })
  let count = used
  const operationContext = { getMcpOperationContext: () => undefined }
  const rateLimitHeaders = loadModule('src/lib/mcp/rateLimitHeaders.ts')
  const validateMcpAuth = async request => ({
    user: { id: 6 }, agentId: request.headers.get('Authorization').endsWith(agent) ? 'agent-1' : null,
  })
  const { checkMcpRateLimit } = loadModule('src/lib/mcp/auth/rateLimit.ts', {
    '@/lib/flags': stubFlags({
      'htpr-10150-relaxed-mcp-rate-limits': false,
      'htpr-10873-rate-limit-headers': on,
    }),
    '@/lib/flags/modeCache': { withFeatureFlagSnapshot: run => run(), releaseFlagSnapshotUnless() {} },
    '@/lib/redis': { getRedis: async () => ({ incr: async () => ++count, expire: async () => 1 }) },
    '@/lib/mcp/rateLimitHeaders': rateLimitHeaders,
    './session': { extractBearerToken: value => value?.replace(/^Bearer /, '') || null, validateMcpAuth },
    '../operationContext': operationContext,
  })
  const wrapper = loadModule('src/lib/mcp/routeWrapper.ts', {
    '@/lib/auth/agentScope': { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    '@/lib/aiFeedback/automatic': { queueRestFailure() {} },
    '@/lib/api/refusal': { refusalOf: () => null },
    '@/lib/mcp/auth': { checkMcpRateLimit, validateMcpAuth },
    '@/lib/mcp/rateLimitHeaders': rateLimitHeaders,
    '@/lib/mcp/readJsonBody': {},
    './operationContext': operationContext,
    '@/lib/mcp/tasks/agentMutationLeaseAdoption': {},
    './operationCrashReport': {},
  })
  const call = (token, check = wrapper.checkMcpRouteRateLimit) =>
    wrapper.wrapMcpRoute(async request => (await check(request)) ?? NextResponse.json({ success: true }))(
      new NextRequest('https://x.invalid/api/v1/tasks', { headers: { Authorization: `Bearer ${token}` } }),
    )
  return { call, checkMcpRateLimit }
}

const quota = response => ['Limit', 'Remaining', 'Reset'].map(name => response.headers.get(`X-RateLimit-${name}`))

test('admitted replies report the limit, the calls left and the reset time', async t => {
  const { call } = harness(t)
  const first = await call(human)
  assert.equal(first.status, 200)
  assert.deepEqual(quota(first), ['120', '119', '120'])
  assert.deepEqual(quota(await call(human)), ['120', '118', '120'])
  assert.deepEqual(quota(await call(agent)), ['600', '599', '120'])
})

test('routes that call the limiter directly report it too, including command-line keys', async t => {
  const { call, checkMcpRateLimit } = harness(t)
  assert.deepEqual(quota(await call(human, checkMcpRateLimit)), ['120', '119', '120'])
  assert.deepEqual(quota(await call('htk_cli', checkMcpRateLimit)), ['600', '599', '120'])
})

test('a refused reply is Problem Details with the quota headers, Retry-After and the legacy keys', async t => {
  const response = await harness(t, { used: 120 }).call(human)
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('Content-Type'), 'application/problem+json')
  assert.equal(response.headers.get('Retry-After'), '30')
  assert.deepEqual(quota(response), ['120', '0', '120'])
  assert.deepEqual(await response.json(), {
    success: false, error: MESSAGE, message: MESSAGE, code: 'rate_limit_exceeded',
    type: 'about:blank', title: 'Too Many Requests', status: 429, detail: MESSAGE, instance: '/api/v1/tasks',
  })
})

test('flag off sends no quota headers and keeps the old refusal', async t => {
  const { call, checkMcpRateLimit } = harness(t, { on: false, used: 119 })
  assert.deepEqual(quota(await call(human)), [null, null, null])
  const refused = await checkMcpRateLimit(
    new NextRequest('https://x.invalid/api/mcp/tasks', { headers: { Authorization: `Bearer ${human}` } }),
  )
  assert.equal(refused.headers.get('Retry-After'), '30')
  assert.deepEqual(quota(refused), [null, null, null])
  assert.deepEqual(await refused.json(), { message: MESSAGE })
})

test('a failing header flag lookup never turns the limiter off', async t => {
  t.mock.method(console, 'warn', () => {})
  const { call } = harness(t, { on: () => { throw new Error('flags down') }, used: 120 })
  assert.equal((await call(human)).status, 429)
})
