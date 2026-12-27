const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest, NextResponse } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const jwtFor = payload => ['{"alg":"HS256"}', JSON.stringify(payload), 'signature']
  .map(part => Buffer.from(part).toString('base64url')).join('.')
const agentToken = jwtFor({ userId: 6, agentId: 'agent-1' })
const signedIn = async () => ({ user: { id: 6 }, agentId: 'agent-1', teamScope: null })
const person = { token: jwtFor({ userId: 6 }), resolveAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }) }

function sharedRedis() {
  const counts = new Map()
  const expiries = []
  return {
    counts,
    expiries,
    connections: 0,
    async incr(key) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
      return counts.get(key)
    },
    async expire(...args) {
      expiries.push(args)
      return 1
    },
  }
}

function serverInstance(redis, { shared = true, userFallback = true } = {}) {
  const rateLimitHeaders = loadModule('src/lib/mcp/rateLimitHeaders.ts')
  const { checkMcpRateLimit } = loadModule('src/lib/mcp/auth/rateLimit.ts', {
    '@/lib/flags': stubFlags({
      'htpr-10150-relaxed-mcp-rate-limits': true,
      'htpr-10873-rate-limit-headers': true,
      'htpr-10896-shared-agent-rate-limit': shared,
      'htpr-11108-user-rate-limit-fallback': userFallback,
    }),
    '@/lib/redis': { getRedis: async () => { redis.connections += 1; return redis } },
    '@/lib/mcp/rateLimitHeaders': rateLimitHeaders,
    './session': { extractBearerToken: value => value?.replace(/^Bearer /, '') || null, validateMcpAuth: signedIn },
    '../operationContext': { getMcpOperationContext: () => undefined },
  })
  return async ({ token = agentToken, resolveAuth = signedIn } = {}) => {
    const request = new NextRequest('https://x.invalid/api/v1/tasks', { headers: { Authorization: `Bearer ${token}` } })
    const refused = await checkMcpRateLimit(request, resolveAuth)
    const response = rateLimitHeaders.withRateLimitHeaders(refused ?? NextResponse.json({ success: true }), request)
    return {
      status: response.status,
      limit: response.headers.get('X-RateLimit-Limit'),
      remaining: response.headers.get('X-RateLimit-Remaining'),
      ...(refused ? { code: (await refused.json()).code } : {}),
    }
  }
}

const admitted = remaining => ({ status: 200, limit: '2400', remaining })
const admittedPerson = remaining => ({ status: 200, limit: '600', remaining })
const refusedPerson = { status: 429, limit: '600', remaining: '0', code: 'rate_limited' }
const freezeWindow = t => t.mock.timers.enable({ apis: ['Date'], now: 90_000 })
const captureWarnings = t => t.mock.method(console, 'warn', () => {}).mock

test('two server instances count one agent down together', async t => {
  freezeWindow(t)
  const redis = sharedRedis()
  const [first, second] = [serverInstance(redis), serverInstance(redis)]
  assert.deepEqual(await first(), admitted('2399'))
  assert.deepEqual(await second(), admitted('2398'))
  assert.deepEqual(await first(), admitted('2397'))
  assert.equal(redis.counts.size, 1)
  assert.deepEqual(redis.expiries, [[[...redis.counts.keys()][0], 60]])
})

test('the limit holds across instances, for agent tokens and command-line keys', async t => {
  freezeWindow(t)
  for (const token of [agentToken, 'htk_cli']) {
    const redis = sharedRedis()
    const [first, second] = [serverInstance(redis), serverInstance(redis)]
    await first({ token })
    redis.counts.set([...redis.counts.keys()][0], 2399)
    assert.deepEqual(await second({ token }), admitted('0'))
    assert.deepEqual(await first({ token }), { status: 429, limit: '2400', remaining: '0', code: 'rate_limited' })
  }
})

test('routes that call the limiter without a login resolver share the count too', async t => {
  freezeWindow(t)
  const redis = sharedRedis()
  assert.deepEqual(await serverInstance(redis)({ resolveAuth: null }), admitted('2399'))
  assert.deepEqual(await serverInstance(redis)({ resolveAuth: null }), admitted('2398'))
})

test('a Redis error falls back to counting in the process and still refuses past the limit', async t => {
  freezeWindow(t)
  const warnings = captureWarnings(t)
  const redis = { ...sharedRedis(), incr: async () => { throw new Error('redis down') } }
  const call = serverInstance(redis)
  assert.deepEqual(await call(), admitted('2399'))
  assert.deepEqual(await call(), admitted('2398'))
  assert.equal(warnings.callCount(), 2)
  for (let used = 2; used < 2400; used += 1) await call()
  assert.equal((await call()).status, 429)
})

test('a person is still refused past the limit while Redis is unreachable', async t => {
  freezeWindow(t)
  const warnings = captureWarnings(t)
  const redis = { ...sharedRedis(), incr: async () => { throw new Error('redis down') } }
  const call = serverInstance(redis)
  assert.deepEqual(await call(person), admittedPerson('599'))
  assert.deepEqual(await call(person), admittedPerson('598'))
  assert.equal(warnings.callCount(), 2)
  for (let used = 2; used < 600; used += 1) assert.equal((await call(person)).status, 200)
  assert.deepEqual(await call(person), refusedPerson)
  t.mock.timers.tick(60_000)
  assert.deepEqual(await call(person), admittedPerson('599'))
})

test('a person falls back to failing open when the user fallback flag is off', async t => {
  freezeWindow(t)
  const warnings = captureWarnings(t)
  const redis = { ...sharedRedis(), incr: async () => { throw new Error('redis down') } }
  const call = serverInstance(redis, { userFallback: false })
  assert.deepEqual(await call(person), { status: 200, limit: null, remaining: null })
  assert.equal(warnings.callCount(), 1)
})

test('unknown tokens never use up a signed-in person\'s calls while Redis is unreachable', async t => {
  freezeWindow(t)
  captureWarnings(t)
  const redis = { ...sharedRedis(), incr: async () => { throw new Error('redis down') } }
  const call = serverInstance(redis)
  const unknown = index => call({ token: `unknown-${index}`, resolveAuth: async () => null })
  for (let index = 0; index < 1000; index += 1) { await unknown(index); await unknown(index) }
  for (let index = 1000; index < 1601; index += 1) await unknown(index)
  assert.deepEqual(await call(person), admittedPerson('599'))
})

for (const [caller, login, reply] of [['an agent', {}, admitted('2399')], ['a person', person, admittedPerson('599')]]) test(`a Redis call from ${caller} that never answers stops waiting after one second and counts in the process`, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 90_000 })
  const warnings = captureWarnings(t)
  const reached = Promise.withResolvers()
  const redis = { ...sharedRedis(), incr: () => { reached.resolve(); return new Promise(() => {}) } }
  const pending = serverInstance(redis)(login)
  await reached.promise
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(1_000)
  assert.deepEqual(await pending, reply)
  assert.equal(warnings.callCount(), 1)
})

test('flag off never opens Redis for an agent', async t => {
  freezeWindow(t)
  const redis = sharedRedis()
  const [first, second] = [serverInstance(redis, { shared: false }), serverInstance(redis, { shared: false })]
  assert.deepEqual(await first(), admitted('2399'))
  assert.deepEqual(await second(), admitted('2399'))
  assert.equal(redis.connections, 0)
})

test('a failed login never reads the flag or opens Redis', async t => {
  freezeWindow(t)
  const redis = sharedRedis()
  const shared = () => assert.fail('the shared count flag was read for a failed login')
  const warnings = captureWarnings(t)
  assert.deepEqual(await serverInstance(redis, { shared })({ resolveAuth: async () => null }), admitted('2399'))
  assert.equal(warnings.callCount(), 0)
  assert.equal(redis.connections, 0)
})

test('a failing flag lookup keeps the limiter counting in the process', async t => {
  freezeWindow(t)
  captureWarnings(t)
  const redis = sharedRedis()
  const call = serverInstance(redis, { shared: () => { throw new Error('flags down') } })
  assert.deepEqual(await call(), admitted('2399'))
  assert.deepEqual(await call(), admitted('2398'))
  assert.equal(redis.connections, 0)
})
