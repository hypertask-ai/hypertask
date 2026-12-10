const test = require('node:test')
const { before, after } = test
const assert = require('node:assert/strict')
const { NextRequest } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')

const realDateNow = Date.now
before(() => { Date.now = () => 1_770_000_010_000 })
after(() => { Date.now = realDateNow })

const relaxedFlagKey = 'htpr-10150-relaxed-mcp-rate-limits'
const skipUpstashFlagKey = 'htpr-8978-agent-upstash-skip'
const exactCountFlagKey = 'htpr-7462-mcp-ratelimit-exact-count'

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

function rateLimitHarness({ flagOn, skipFlag = false, redis = counterRedis() } = {}) {
  const flags = { on: flagOn }
  const rate = loadModule('src/lib/mcp/auth/rateLimit.ts', {
    '@/lib/flags/keys': {
      HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG: relaxedFlagKey,
      HTPR_7462_MCP_RATELIMIT_EXACT_COUNT_FLAG: exactCountFlagKey,
      HTPR_8978_AGENT_UPSTASH_SKIP_FLAG: skipUpstashFlagKey,
    },
    '@/lib/flags': {
      isFeatureEnabled: async (key, userId) => {
        if (key === skipUpstashFlagKey) {
          assert.equal(userId, 6)
          return skipFlag
        }
        assert.equal(key, relaxedFlagKey)
        assert.equal(userId, 6)
        return flags.on
      },
      featureFlagCandidateUserIds: async () => [],
    },
    '@/lib/flags/modeCache': {
      withFeatureFlagSnapshot: run => run(),
      releaseFlagSnapshotUnless: () => {},
    },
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
    setFlag: value => { flags.on = value },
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

test('budget defaults raise only when the relaxed flag is on', () => {
  const h = rateLimitHarness({ flagOn: false })
  assert.deepEqual(h.rate.mcpRateLimitBudget(false), { standard: 120, agent: 600 })
  assert.deepEqual(h.rate.mcpRateLimitBudget(true), { standard: 600, agent: 2400 })
})

test('environment overrides beat both budget tiers', () => {
  const h = rateLimitHarness({ flagOn: true })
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

test('a standard MCP token still stops at 120 per minute with the flag off', async () => {
  const h = rateLimitHarness({ flagOn: false })
  await spend(h, userToken, humanCtx, 120)
})

test('a standard MCP token admits 600 per minute when the flag is on', async () => {
  const h = rateLimitHarness({ flagOn: true })
  await spend(h, userToken, humanCtx, 600)
})

test('an agent token admits 2400 per minute when the flag is on', async () => {
  const h = rateLimitHarness({ flagOn: true })
  await spend(h, agentToken, agentCtx, 2400)
})

test('an agent token keeps the 600 ceiling with the flag off', async () => {
  const h = rateLimitHarness({ flagOn: false })
  await spend(h, agentToken, agentCtx, 600)
})

test('an authenticated agent token keeps its counter when the local agent map is full', async () => {
  process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE = '3'
  try {
    const h = rateLimitHarness({ flagOn: false, skipFlag: true })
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

test('an agent environment override applies on top of the relaxed tier', async () => {
  process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE = '40'
  try {
    const h = rateLimitHarness({ flagOn: true })
    await spend(h, agentToken, agentCtx, 40)
  } finally {
    delete process.env.MCP_AGENT_RATE_LIMIT_PER_MINUTE
  }
})

test('an htk_ key gets the 2400 agent budget when the flag is on for its resolved owner', async () => {
  const h = rateLimitHarness({ flagOn: true })
  await spend(h, 'htk_owner_cli_key', humanCtx, 2400)
})

test('an htk_ key keeps the 600 ceiling with the flag off', async () => {
  const h = rateLimitHarness({ flagOn: false })
  await spend(h, 'htk_owner_cli_key', humanCtx, 600)
})

const OFF = 'OFF'
const OWNER_AND_QA = 'OWNER_AND_QA'
const EVERYONE = 'EVERYONE'

function refreshHarness({ mode = OFF, redis = counterRedis(37), verified = [] } = {}) {
  const signed = new Map(verified.map(payload => [tokenFor(payload), payload]))
  const flagLookups = []
  return {
    flagLookups,
    ...loadModule('src/app/api/mcp/token/refresh/route.ts', {
      '@/lib/mcp/routeWrapper': { wrapMcpRoute: handler => handler },
      '@/lib/redis': { getRedis: async () => redis },
      '@/lib/mcp/auth': {
        checkMcpRateLimit: async () => null,
        verifyMcpJwtToken: token => signed.get(token) ?? null,
      },
      '@/lib/mcp/token/refresh': { handleMcpTokenRefresh: async () => ({ refreshed: true }) },
      '@/lib/flags/keys': { HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG: relaxedFlagKey },
      '@/lib/flags': {
        isFeatureEnabled: async (key, userId) => {
          assert.equal(key, relaxedFlagKey)
          flagLookups.push(userId)
          if (mode === EVERYONE) return true
          return mode === OWNER_AND_QA && (userId === 6 || userId === 985)
        },
      },
    }),
  }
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

test('the refresh route keeps the legacy ceiling of 10 while the flag is off', async () => {
  const route = refreshHarness({ verified: [{ userId: 6 }] })
  const limited = await spendRefreshes(route, refreshRequest({ token: tokenFor({ userId: 6 }) }), 10)
  assert.equal(limited.headers.get('Retry-After'), '37')
  const otherIp = await route.POST(refreshRequest({ ip: '198.51.100.9' }))
  assert.equal(otherIp.status, undefined, 'another IP keeps its own budget')
})

test('a forged token claiming an Owner userId stays at the legacy ceiling of 10', async () => {
  for (const mode of [EVERYONE, OWNER_AND_QA]) {
    const route = refreshHarness({ mode })
    await spendRefreshes(route, refreshRequest({ ip: '198.51.100.4', token: tokenFor({ userId: 985 }) }), 10)
    assert.deepEqual(route.flagLookups, [], 'an unverified token never reaches the flag lookup')
  }
})

test('an unauthenticated request stays at the legacy ceiling of 10 when the flag is on for everyone', async () => {
  const route = refreshHarness({ mode: EVERYONE })
  await spendRefreshes(route, refreshRequest(), 10)
  assert.deepEqual(route.flagLookups, [], 'no token means no flag lookup')
})

test('a verified token admits 120 from one shared IP when the flag is on for everyone', async () => {
  const route = refreshHarness({ mode: EVERYONE, verified: [{ userId: 7 }] })
  await spendRefreshes(route, refreshRequest({ token: tokenFor({ userId: 7 }) }), 120)
})

test('Owner and QA tokens get 120 refreshes while everyone else keeps 10', async () => {
  const route = refreshHarness({ mode: OWNER_AND_QA, verified: [{ userId: 985 }, { userId: 7 }] })
  await spendRefreshes(route, refreshRequest({ ip: '198.51.100.1', token: tokenFor({ userId: 985 }) }), 120)
  await spendRefreshes(route, refreshRequest({ ip: '198.51.100.2', token: tokenFor({ userId: 7 }) }), 10)
  await spendRefreshes(route, refreshRequest({ ip: '198.51.100.3' }), 10)
})

test('the refresh route honors MCP_REFRESH_RATE_LIMIT_PER_MINUTE inside the relaxed rollout', async () => {
  process.env.MCP_REFRESH_RATE_LIMIT_PER_MINUTE = '3'
  try {
    const route = refreshHarness({ mode: EVERYONE, verified: [{ userId: 7 }] })
    await spendRefreshes(route, refreshRequest({ token: tokenFor({ userId: 7 }) }), 3)
  } finally {
    delete process.env.MCP_REFRESH_RATE_LIMIT_PER_MINUTE
  }
})
