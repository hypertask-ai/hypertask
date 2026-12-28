const test = require('node:test')
const { before, after } = test
const assert = require('node:assert/strict')
const { NextRequest } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const realDateNow = Date.now
before(() => { Date.now = () => 1_770_000_010_000 })
after(() => { Date.now = realDateNow })

function counterRedis(ttlSeconds = 42) {
  const store = new Map()
  return {
    store,
    incr: async key => { const next = (store.get(key) ?? 0) + 1; store.set(key, next); return next },
    incrby: async (key, amount) => { const next = (store.get(key) ?? 0) + amount; store.set(key, next); return next },
    decrby: async (key, amount) => { const next = (store.get(key) ?? 0) - amount; store.set(key, next); return next },
    expire: async () => 1,
    ttl: async () => ttlSeconds,
  }
}

function tokenFor(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.signature`
}

const userToken = tokenFor({ userId: 6 })
const agentToken = tokenFor({ userId: 6, agentId: 'agent-10150' })
const agentCtx = { user: { id: 6, email: 'owner@example.com' }, agentId: 'agent-10150', teamScope: null }
const humanCtx = { user: { id: 6, email: 'owner@example.com' }, agentId: null, teamScope: null }

function rateLimitHarness({ redis = counterRedis() } = {}) {
  const rate = loadModule('src/lib/mcp/auth/rateLimit.ts', {
    '@/lib/flags': stubFlags({
      'htpr-10873-rate-limit-headers': false,
      'htpr-10896-shared-agent-rate-limit': false,
      'htpr-11108-user-rate-limit-fallback': false,
    }),
    '@/lib/redis': { getRedis: async () => redis },
    './session': {
      extractBearerToken: value => value?.replace(/^Bearer /, '') ?? null,
      validateMcpAuth: async () => humanCtx,
    },
    '../operationContext': { getMcpOperationContext: () => undefined },
  })

  return {
    rate,
    redis,
    call: (token, ctx) => rate.checkMcpRateLimit(
      new NextRequest('http://fixture.test/api/mcp/tasks', { headers: { Authorization: `Bearer ${token}` } }),
      async () => ctx,
    ),
  }
}

async function spend(h, token, ctx, requests) {
  for (let index = 0; index < requests; index++) {
    const response = await h.call(token, ctx)
    assert.equal(response, null, `request ${index + 1} of ${requests} must be admitted`)
  }
  const limited = await h.call(token, ctx)
  assert.equal(limited?.status, 429, `request ${requests + 1} must be rate limited`)
  const retryAfter = Number(limited.headers.get('Retry-After'))
  assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `Retry-After is a live window value, got ${retryAfter}`)
  return limited
}

test('budget defaults are 600 and 2400, with 120 and 600 for the fallback tier', () => {
  const h = rateLimitHarness()
  assert.deepEqual(h.rate.mcpRateLimitBudget(false), { standard: 120, agent: 600 })
  assert.deepEqual(h.rate.mcpRateLimitBudget(true), { standard: 600, agent: 2400 })
})

test('environment overrides beat both budget tiers', () => {
  const h = rateLimitHarness()
  process.env.MCP_RATE_LIMIT_PER_MINUTE = '700'
  process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE = '3200'
  try {
    assert.deepEqual(h.rate.mcpRateLimitBudget(false), { standard: 700, agent: 3200 })
    assert.deepEqual(h.rate.mcpRateLimitBudget(true), { standard: 700, agent: 3200 })
  } finally {
    delete process.env.MCP_RATE_LIMIT_PER_MINUTE
    delete process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE
  }
})

test('a standard MCP token admits 600 per minute', async () => {
  const h = rateLimitHarness()
  await spend(h, userToken, humanCtx, 600)
})

test('an agent token admits 2400 per minute', async () => {
  const h = rateLimitHarness()
  await spend(h, agentToken, agentCtx, 2400)
})

test('an authenticated agent token keeps its counter when the local agent map is full', async () => {
  process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE = '3'
  try {
    const h = rateLimitHarness()
    for (let index = 0; index < 1000; index++) {
      assert.equal(await h.call(tokenFor({ userId: 6, agentId: `filler-${index}` }), null), null)
    }
    assert.equal(await h.call(agentToken, agentCtx), null)
    for (let index = 0; index < 1000; index++) {
      assert.equal(await h.call(tokenFor({ userId: 6, agentId: `late-${index}` }), null), null)
    }
    assert.equal(await h.call(agentToken, agentCtx), null, 'the second call continues the same counter')
    assert.equal(await h.call(agentToken, agentCtx), null, 'the third call continues the same counter')
    assert.equal((await h.call(agentToken, agentCtx))?.status, 429, 'the fourth call counts against the same counter')
  } finally {
    delete process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE
  }
})

test('an agent environment override applies on top of the default tier', async () => {
  process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE = '40'
  try {
    const h = rateLimitHarness()
    await spend(h, agentToken, agentCtx, 40)
  } finally {
    delete process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE
  }
})

test('an htk_ key gets the 2400 agent budget', async () => {
  const h = rateLimitHarness()
  await spend(h, 'htk_owner_cli_key', humanCtx, 2400)
})

function refreshHarness({ redis = counterRedis(37), verified = [] } = {}) {
  const signed = new Map(verified.map(payload => [tokenFor(payload), payload]))
  return loadModule('src/app/api/mcp/token/refresh/route.ts', {
    '@/lib/mcp/routeWrapper': { wrapMcpRoute: handler => handler },
    '@/lib/redis': { getRedis: async () => redis },
    '@/lib/mcp/auth': {
      checkMcpRateLimit: async () => null,
      verifyMcpJwtToken: token => signed.get(token) ?? null,
    },
    '@/lib/mcp/token/refresh': { handleMcpTokenRefresh: async () => ({ refreshed: true }) },
  })
}

function refreshRequest({ ip = '203.0.113.7', token } = {}) {
  const headers = { 'x-forwarded-for': ip }
  if (token) headers.Authorization = `Bearer ${token}`
  return new NextRequest('http://fixture.test/api/mcp/token/refresh', { method: 'POST', headers })
}

async function spendRefreshes(route, request, admitted) {
  for (let index = 0; index < admitted; index++) {
    assert.equal(
      (await route.POST(request)).status,
      undefined,
      `refresh ${index + 1} of ${admitted} must be admitted`,
    )
  }
  const limited = await route.POST(request)
  assert.equal(limited.status, 429, `refresh ${admitted + 1} must be rate limited`)
  return limited
}

test('a forged token claiming an Owner userId stays at the ceiling of 10', async () => {
  const route = refreshHarness()
  await spendRefreshes(route, refreshRequest({ ip: '198.51.100.4', token: tokenFor({ userId: 985 }) }), 10)
})

test('an unauthenticated request stays at the ceiling of 10', async () => {
  await spendRefreshes(refreshHarness(), refreshRequest(), 10)
})

test('a verified token admits 120 from one shared IP and another IP keeps its own budget', async () => {
  const route = refreshHarness({ verified: [{ userId: 7 }] })
  const limited = await spendRefreshes(route, refreshRequest({ token: tokenFor({ userId: 7 }) }), 120)
  assert.equal(limited.headers.get('Retry-After'), '37')
  const otherIp = await route.POST(refreshRequest({ ip: '198.51.100.9' }))
  assert.equal(otherIp.status, undefined, 'another IP keeps its own budget')
})

test('the refresh route honors MCP_REFRESH_RATE_LIMIT_PER_MINUTE for a verified token', async () => {
  process.env.MCP_REFRESH_RATE_LIMIT_PER_MINUTE = '3'
  try {
    const route = refreshHarness({ verified: [{ userId: 7 }] })
    await spendRefreshes(route, refreshRequest({ token: tokenFor({ userId: 7 }) }), 3)
  } finally {
    delete process.env.MCP_REFRESH_RATE_LIMIT_PER_MINUTE
  }
})
