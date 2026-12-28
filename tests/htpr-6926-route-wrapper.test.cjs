const { withStubs } = require('./helpers/stub-map.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const ts = require('typescript')
const jwt = require('jsonwebtoken')
const { NextRequest, NextResponse } = require('next/server')
const root = path.resolve(__dirname, '..')
const agentScope = require('./task-route-loader.cjs').load('src/lib/auth/agentScope.ts', {
  '@/lib/prisma': { default: { agent: { findFirst: async ({ where }) => ({ id: where.id, userId: where.userId, crossTeamHomeTeamId: null }) } } },
  '@/lib/flags': { isFeatureEnabled: async () => true },
  '@/lib/telemetry/signupAnalytics': { recordServerCapture: () => {} },
})
const dbTiming = require('./task-route-loader.cjs').load('src/lib/mcp/dbTiming.ts', {})
const refusal = require('./helpers/loadModule.cjs').loadModule('src/lib/api/refusal.ts', { '@/lib/planLimits': { isPlanLimitReachedError: () => false } })
const problemDetails = require('./helpers/loadModule.cjs').loadModule('src/lib/api/problemDetails.ts')
const requestId = require('./helpers/loadModule.cjs').loadModule('src/lib/api/requestId.ts')
const rateLimitHeaders = require('./helpers/loadModule.cjs').loadModule('src/lib/mcp/rateLimitHeaders.ts')
const routeQuery = require('./helpers/loadModule.cjs').loadModule('src/lib/mcp/routeQuery.ts')

function load(file, stubs, extra = '', env = {}, clock = performance) {
  stubs = withStubs({ '@/lib/mcp/rateLimitHeaders': rateLimitHeaders, '@/lib/mcp/routeQuery': routeQuery, '@/lib/api/problemDetails': problemDetails, '@/lib/api/requestId': requestId, '@/lib/api/refusalError': refusal, '@/lib/api/refusal': refusal, '@/lib/auth/agentScope': agentScope, './operationCrashReport': { reportMcpOperationCrash: () => {}, reportUnexplainedMcpServerError: () => {} }, './dbTiming': dbTiming, '@/lib/aiFeedback/automatic': { queueRestFailure: () => {} } }, stubs)
  const source = fs.readFileSync(path.join(root, file), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', 'process', 'performance', code + '\n' + extra)(mod, mod.exports, name => {
    assert.ok(name in stubs, `Unexpected import ${name} in ${file}`)
    return stubs[name]
  }, { env }, clock)
  return mod.exports
}

function harness({ legacy = false, count = 1, revoked = false, agent = false, userId = 6, env = {}, clock = performance } = {}) {
  const events = []
  const secret = crypto.randomBytes(32).toString('hex')
  const user = { id: userId, email: 'fixture@example.test', mcpTokensRevokedAt: null }
  const authContext = { user, agentId: null }
  let authCalls = 0
  let verifyCalls = 0
  let connections = 0
  const flags = { isFeatureEnabled: async () => true }
  const context = load('src/lib/mcp/operationContext.ts', { 'node:async_hooks': require('node:async_hooks') })
  const permissions = load('src/lib/mcp/managementPermissions.ts', {})
  const oauth = load('src/lib/mcp/oauthTokenContract.ts', { jsonwebtoken: jwt })
  const db = {
    user: { findUnique: async ({ where }) => { events.push('user'); return { ...user, id: where.id } }, findFirst: async () => user },
    revokedToken: { findFirst: async () => { events.push('revocation'); return revoked ? { jti: 'fixture' } : null } },
    oAuthClient: { findUnique: async () => ({ client_id: 'fixture' }) },
    agent: { findFirst: async () => agent ? { id: 'agent-fixture', mcpTokenHash: verify.hashAgentToken(token), mcpTokenJti: 'fixture', runtimeGeneration: 7 } : null },
  }
  const verify = load('src/lib/mcp/auth/verifyJwt.ts', {
    '@/lib/prisma': db, jsonwebtoken: jwt, crypto,
    '@/utils/controllers/logs/createLog': async () => { connections++ },
    '@prisma/client': { LogType: { Signup: 'Signup' }, Status: { Normal: 'Normal' } },
    '@/lib/mcp/oauthTokenContract': oauth, '@/lib/flags': flags,
    '@/lib/mcp/managementKeyTeamScope': {},
  }, 'module.exports.__maps = { boundedJwtLogThrottle, boundedConnectionLogThrottle, mcpConnectionLogThrottle };', { JWT_SECRET: secret })
  const telemetry = load('src/lib/mcp/clientTelemetry.ts', { crypto })
  const session = load('src/lib/mcp/auth/session.ts', {
    '@/lib/telemetry/analyticsIntents': { enqueueAnalyticsIntent: async () => "intent-key", processAnalyticsIntentSoon: () => {}, enqueueOutsideSaveAndProcessSoon: async (enqueue) => { await enqueue() } },
    '@/lib/telemetry/activationOccurrences': { enqueueAuthenticatedConnection: async () => null },
    'next/server': { NextRequest }, '@/lib/prisma': db, jsonwebtoken: jwt,
    '@/lib/apiKeys': {}, '@/lib/auth/betterAuth': {}, '@/lib/auth/getSessionUser': {},
    '@/lib/mcp/managementPermissions': permissions, '@/lib/mcp/clientTelemetry': telemetry,
    '@/lib/flags': flags,
    '@/lib/mcp/managementKeyTeamScope': { ACCOUNT_MANAGEMENT_KEY_PREFIX: 'htmk_', TEAM_MANAGEMENT_KEY_PREFIX: 'httk_' },
    './verifyJwt': verify, '../operationContext': context,
  })
  const errors = load('src/lib/mcp/auth/mcpAuthErrors.ts', {
    'next/server': { NextRequest, NextResponse }, '@/lib/prisma': db, jsonwebtoken: jwt,
    '@/lib/mcp/managementPermissions': permissions, '@/lib/mcp/oauthTokenContract': oauth,
    './session': session, './verifyJwt': { ...verify, verifyMcpJwtToken: token => { verifyCalls++; return verify.verifyMcpJwtToken(token) } },
  })
  const decision = load('src/lib/mcp/rateLimitDecision.ts', {})
  const rate = load('src/lib/mcp/auth/rateLimit.ts', {
    'next/server': { NextRequest, NextResponse }, crypto,
    '@/lib/flags/keys': {},
    '@/lib/flags/definitions/htpr-11108-user-rate-limit-fallback': { HTPR_11108_USER_RATE_LIMIT_FALLBACK_FLAG: 'htpr-11108-user-rate-limit-fallback' },
    '@/lib/flags': { featureFlagCandidateUserIds: async () => null },
    '@/lib/flags/modeCache': { flagCacheCommand: operation => operation },
    '@/lib/redis': { getRedis: async () => ({ incr: async () => { events.push('rate'); return count }, expire: async () => {} }) },
    '@/lib/mcp/rateLimitDecision': decision, './session': { ...session, validateMcpAuth: async request => { authCalls++; return session.validateMcpAuth(request) } },
    '../operationContext': context,
  })
  const problemDetails = load('src/lib/api/problemDetails.ts', { 'node:crypto': crypto, 'node:http': require('node:http'), 'next/server': { NextResponse } })
  const fieldError = load('src/lib/mcp/fieldError.ts', { '../api/problemDetails': problemDetails })
  const json = load('src/lib/mcp/readJsonBody.ts', { 'next/server': { NextResponse }, '@/lib/mcp/fieldError': fieldError })
  const lease = load('src/lib/mcp/tasks/agentMutationLeaseAdoption.ts', {
    'node:async_hooks': require('node:async_hooks'), './lease': { MIN_LEASE_TTL_SECONDS: 30, clampLeaseTtlSeconds: n => n },
  })
  const auth = { ...session, ...rate, ...errors, validateMcpAuth: async (request, options) => { authCalls++; events.push('auth'); return session.validateMcpAuth(request, options) } }
  const wrapper = load('src/lib/mcp/routeWrapper.ts', {
    'node:async_hooks': require('node:async_hooks'), 'node:crypto': crypto, jsonwebtoken: jwt,
    './operationContext': context, '@/lib/mcp/auth': auth, '@/lib/mcp/readJsonBody': json, '@/lib/mcp/tasks/agentMutationLeaseAdoption': lease,
  }, '', env, clock)
  if (legacy) wrapper.wrapMcpRoute = handler => handler
  const token = jwt.sign({ userId: user.id, aud: 'mcp-api', iss: 'hypertask', jti: 'fixture', ...(agent ? { agentId: 'agent-fixture' } : {}) }, secret)
  const request = (body = '{}', bearer = token) => new NextRequest('http://mcp.test/api/mcp/tasks/create', {
    method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' }, body,
  })
  return { wrapper, auth, errors, session, context, verify, telemetry, lease, db, request, events, authContext,
    counts: () => ({ authCalls, verifyCalls, connections }) }
}

const legacyWire = (result, reference = result) => {
  if (!(result.status >= 400)) return result
  const { type, title, status, detail, instance, ...reply } = JSON.parse(result.body)
  const legacyKeys = Object.keys(JSON.parse(reference.body))
  const body = Object.fromEntries(Object.entries(reply).filter(([key]) => legacyKeys.includes(key)))
  return { ...result, headers: result.headers.filter(([name]) => name !== 'content-type'), body: result.status === 500 ? typeof body.error : body }
}
const withoutTiming = headers => [...headers].filter(([name]) => !['server-timing', 'x-request-id'].includes(name))

async function quiet(run) {
  const original = { log: console.log, info: console.info, error: console.error }
  console.log = console.info = console.error = () => {}
  try { return await run() } finally { Object.assign(console, original) }
}

function scaffold(h, run = async () => NextResponse.json({ success: true })) {
  return h.wrapper.wrapMcpRoute(async request => {
    const limited = await h.wrapper.checkMcpRouteRateLimit(request)
    if (limited) return limited
    const ctx = await h.wrapper.validateMcpRouteAuth(request)
    if (!ctx) return h.wrapper.mcpRouteUnauthorizedResponse(request)
    const parsed = await h.wrapper.readMcpRouteJsonBody(request)
    if (!parsed.ok) return parsed.response
    try { return await run(ctx, parsed.body, request) }
    catch { return NextResponse.json({ error: 'domain failure' }, { status: 500 }) }
  })
}

test('opaque keys, missing bearer, email-only and ambiguous claims retain the unwrapped path without authenticating during selection', async () => {
  const h = harness()
  const candidates = ['htk_fixture', 'htmk_fixture', 'httk_fixture', 'garbage', jwt.sign({ userId: '6' }, 'fixture'), jwt.sign({ sub: 'fixture@example.test' }, 'fixture')]
  for (const bearer of candidates) assert.equal(await h.wrapper.shouldUseMcpRouteWrapper(h.request('{}', bearer)), false)
  assert.equal(await h.wrapper.shouldUseMcpRouteWrapper(new NextRequest('http://mcp.test')), false)
  assert.deepEqual(h.events, [])
})

test('permanent wrapper authenticates and consumes rate exactly once, including tier resolution and repeated scaffold calls', () => quiet(async () => {
  const h = harness({ count: 121 })
  const response = await scaffold(h)(h.request())
  assert.equal(response.status, 429)
  assert.equal(h.counts().authCalls, 1)
  assert.deepEqual(h.events.filter(e => e === 'rate'), ['rate'])
  const low = harness()
  await low.wrapper.wrapMcpRoute(async request => {
    await low.wrapper.checkMcpRouteRateLimit(request)
    await low.wrapper.checkMcpRouteRateLimit(request)
    const a = await low.wrapper.validateMcpRouteAuth(request)
    assert.equal(await low.wrapper.validateMcpRouteAuth(request), a)
    assert.ok(a)
    return NextResponse.json({ success: true })
  })(low.request())
  assert.equal(low.counts().authCalls, 1)
  assert.deepEqual(low.events.filter(e => ['rate', 'auth'].includes(e)), ['rate', 'auth'])
}))

test('new path preserves guarded JSON error mapping and parses the body once', () => quiet(async () => {
  const h = harness()
  const response = await scaffold(h)(h.request('{bad'))
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /not valid JSON/)
  let parses = 0
  const req = h.request()
  req.json = async () => { parses++; return { fixture: true } }
  await h.wrapper.wrapMcpRoute(async request => {
    assert.equal(await request.json(), await request.json())
    return NextResponse.json({ success: true })
  })(req)
  assert.equal(parses, 1)
}))

test('forged unsigned owner JWT selects the new path but fails full auth with the legacy 401 keys and headers', () => quiet(async () => {
  const h = harness()
  const forged = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ userId: 6, aud: 'mcp-api', iss: 'hypertask' })).toString('base64url') + '.'
  assert.equal(await h.wrapper.shouldUseMcpRouteWrapper(h.request('{}', forged)), true)
  const response = await scaffold(h)(h.request('{}', forged))
  const before = h.counts()
  assert.equal(before.authCalls, 1)
  assert.equal(before.verifyCalls, 0, 'failure classification must reuse verification even when it failed')
  const req = h.request('{}', forged)
  assert.equal(await h.session.validateMcpAuth(req), null)
  const legacy = await h.errors.mcpUnauthorizedResponse(req)
  assert.equal(response.status, 401)
  const wire = async reply => ({ status: reply.status, headers: withoutTiming(reply.headers), body: await reply.text() })
  const reference = await wire(legacy)
  assert.deepEqual(legacyWire(await wire(response), reference), legacyWire(reference))
  assert.equal(h.events.includes('user'), false, 'a forged JWT must not probe the claimed user')
}))

test('failed authenticated revocation classification reuses the JWT verification, not another auth pass', () => quiet(async () => {
  const h = harness({ revoked: true })
  const response = await scaffold(h)(h.request())
  assert.equal(response.status, 401)
  assert.equal((await response.json()).reason, 'token_revoked')
  assert.equal(h.counts().authCalls, 1)
  assert.equal(h.counts().verifyCalls, 0)
  assert.equal(h.events.filter(e => e === 'user').length, 1)
  assert.equal(h.events.filter(e => e === 'revocation').length, 1)
}))

test('auth is isolated across requests and trusted internal contexts survive wrapping', () => quiet(async () => {
  const h = harness()
  await Promise.all([scaffold(h)(h.request()), scaffold(h)(h.request())])
  assert.equal(h.counts().authCalls, 2)
  const req = h.request()
  h.context.bindMcpOperationContext(req, h.authContext, true)
  const before = h.events.length
  assert.equal((await scaffold(h)(req)).status, 200)
  assert.equal(h.events.slice(before).includes('rate'), false)
  assert.equal(h.events.slice(before).includes('user'), false)
}))

test('adopted lease cleanup runs on throw and cleanup failure cannot overwrite success', () => quiet(async () => {
  const h = harness()
  const releases = []
  const db = { $executeRaw: async (strings, ...values) => { releases.push({ sql: strings.join('?'), values }) } }
  const response = await scaffold(h, async ctx => h.wrapper.withMcpRouteMutationLease(db, { agentId: 'agent', userId: ctx.user.id }, async () => {
    assert.ok(h.lease.consumeAgentMutationLeaseAdoption('agent', ctx.user.id, 123))
    h.lease.recordAgentMutationLeaseToken('agent', ctx.user.id, 123, 'lease-fixture', 'reference-fixture')
    throw new Error('write failure')
  }))(h.request())
  assert.equal(response.status, 500)
  assert.equal(releases.length, 2)
  assert.ok(releases.every(r => r.values.includes('lease-fixture')))
  const value = await h.wrapper.withMcpRouteMutationLease({ $executeRaw: async () => { throw new Error('cleanup failed') } }, { agentId: 'agent', userId: 6 }, async () => {
    h.lease.consumeAgentMutationLeaseAdoption('agent', 6, 123)
    h.lease.recordAgentMutationLeaseToken('agent', 6, 123, 'lease-fixture', 'reference-fixture')
    return 'committed'
  })
  assert.equal(value, 'committed')
}))

test('JWT requests always use the wrapper without a feature flag lookup', () => quiet(async () => {
  const h = harness()
  assert.equal(h.wrapper.shouldUseMcpRouteWrapper(h.request()), true)
  const response = await scaffold(h)(h.request())
  assert.equal(response.status, 200)
  assert.equal(h.counts().authCalls, 1)
  assert.ok(response.headers.has('Server-Timing'))
}))

test('bounded auth logs cap unverified strings and arrays, throttle identical JWT failures, expire and evict', async () => {
  const h = harness()
  const original = console.log
  const output = []
  console.log = (...args) => output.push(args)
  try {
    h.verify.boundedMcpAuthLog('fixture', { sub: 's'.repeat(1000), aud: Array(100).fill('a'.repeat(1000)) })
    assert.equal(output[0][1].sub.length, 200)
    assert.equal(output[0][1].aud.length, 10)
    assert.equal(output[0][1].aud[0].length, 200)
    h.verify.boundedMcpAuthLog('fixture', { sub: 's'.repeat(1000), aud: Array(100).fill('a'.repeat(1000)) })
    assert.equal(output.length, 1)
    const invalid = jwt.sign({ userId: 6, sub: 'u'.repeat(1000), iss: 'i'.repeat(1000), aud: 'a'.repeat(1000) }, 'wrong-fixture')
    h.verify.verifyMcpJwtToken(invalid, { boundedLogging: true })
    const first = output.length
    h.verify.verifyMcpJwtToken(invalid, { boundedLogging: true })
    assert.equal(output.length, first)
    for (let i = 0; i <= 1000; i++) h.verify.boundedMcpAuthLog('eviction', i)
    assert.equal(h.verify.__maps.boundedJwtLogThrottle.size, 1000)
    const before = output.length
    h.verify.boundedMcpAuthLog('fixture', { sub: 's'.repeat(1000), aud: Array(100).fill('a'.repeat(1000)) })
    assert.equal(output.length, before + 1)
    const now = Date.now
    Date.now = () => now() + 30_001
    try {
      h.verify.boundedMcpAuthLog('fixture', { sub: 's'.repeat(1000), aud: Array(100).fill('a'.repeat(1000)) })
      assert.equal(output.length, before + 2)
    } finally { Date.now = now }
    h.verify.verifyMcpJwtToken(invalid)
    assert.ok(output.some(args => args[0] === '[MCP Auth] Token has an unsupported audience:' && args[1]?.length === 1000), 'legacy logging must remain uncapped')
  } finally { console.log = original }
})

test('bounded connection audit map evicts while the legacy map and throttle stay unchanged', () => quiet(async () => {
  const h = harness()
  const valid = userId => jwt.sign({ userId, aud: 'mcp-api', iss: 'hypertask', jti: 'fixture' }, 'fixture')
  const decode = jwt.verify
  jwt.verify = token => jwt.decode(token)
  try {
    for (let userId = 1; userId <= 1001; userId++) await h.verify.validateJwtToken(valid(userId), { boundedLogging: true })
    assert.equal(h.verify.__maps.boundedConnectionLogThrottle.size, 1000)
    assert.equal(h.verify.__maps.boundedConnectionLogThrottle.has(1), false)
    assert.equal(h.verify.__maps.mcpConnectionLogThrottle.size, 0)
    assert.equal(h.counts().connections, 1001)
    await h.verify.validateJwtToken(valid(1001), { boundedLogging: true })
    assert.equal(h.counts().connections, 1001)
    await h.verify.validateJwtToken(valid(1), { boundedLogging: true })
    assert.equal(h.counts().connections, 1002)
    await h.verify.validateJwtToken(valid(1))
    assert.equal(h.verify.__maps.mcpConnectionLogThrottle.size, 1)
    assert.equal(h.counts().connections, 1003)
  } finally { jwt.verify = decode }
}))

test('CLI auth telemetry string fields are bounded only when explicitly opted in', async () => {
  const h = harness()
  const output = []
  const req = new NextRequest('http://mcp.test/' + 'p'.repeat(1000), { headers: { 'User-Agent': 'hypertask-cli/1.2.3-' + 'v'.repeat(1000) } })
  const original = console.log
  console.log = (...args) => output.push(args)
  try {
    h.telemetry.logMcpCliUsage(req, 'fixture', h.authContext, h.verify.boundedMcpAuthLog)
    assert.equal(output[0][1].version.length, 200)
    assert.equal(output[0][1].path.length, 200)
  } finally { console.log = original }
})

test('all adopted REST methods preserve unwrapped wire results and scaffold order', async () => {
  const cp = require('node:child_process')
  const { loadRouteWrapper } = require('./helpers/mcp-route-wrapper.cjs')
  const walk = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(dir + '/' + entry.name) : [dir + '/' + entry.name])
  const files = [...walk('src/lib/mcp/operations'), ...walk('src/app/api/mcp')].filter(file => file.endsWith('.ts') && fs.readFileSync(path.join(root, file), 'utf8').includes('return wrapMcpRoute('))
  let compared = 0
  const compiled = new Map()
  let activeAuth
  const json = require('./task-route-loader.cjs').load('src/lib/mcp/readJsonBody.ts', {})
  const lease = require('./task-route-loader.cjs').load('src/lib/mcp/tasks/agentMutationLeaseAdoption.ts', {})
  const sharedRegistries = Object.fromEntries(['list-fields', 'user', 'webhooks'].map(name => [`@/lib/mcp/registry/${name}`, require('./task-route-loader.cjs').load(`src/lib/mcp/registry/${name}.ts`, {})]))
  const authForwarder = Object.fromEntries(['checkMcpRateLimit', 'validateMcpAuth', 'mcpUnauthorizedResponse', 'createUnauthorizedResponse'].map(name => [name, (...args) => activeAuth[name](...args)]))
  const wrapper = loadRouteWrapper({ '@/lib/aiFeedback/automatic': { queueRestFailure: () => {} }, '@/lib/mcp/auth': authForwarder, '@/lib/mcp/readJsonBody': json, '@/lib/mcp/tasks/agentMutationLeaseAdoption': lease })
  let legacyBase = null
  try { legacyBase = cp.execFileSync('git', ['merge-base', 'HEAD', 'origin/production'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null } catch {}
  await quiet(async () => {
    for (const file of files) {
      const current = fs.readFileSync(path.join(root, file), 'utf8')
      let original = current
      if (legacyBase) {
        try { original = cp.execFileSync('git', ['show', `${legacyBase}:${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch {}
      }
      const sf = ts.createSourceFile(file, original, ts.ScriptTarget.Latest, true)
      const methods = sf.statements.filter(s => ts.isFunctionDeclaration(s) && s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) && /^(GET|POST|PATCH|PUT|DELETE)$/.test(s.name.text)).map(s => s.name.text)
      for (const method of methods) {
        for (const scenario of ['limited', 'unauthorized', 'malformed', 'scalar']) {
          function execute(source, mode) {
            const events = []
            let initializing = true
            const opaque = new Proxy(function () {
              if (!initializing) throw new Error('mocked domain boundary')
              return opaque
            }, { get: (_target, key) => key === 'then' ? undefined : key === '__esModule' ? true : opaque })
            const auth = {
              checkMcpRateLimit: async () => { events.push('rate'); return scenario === 'limited' ? NextResponse.json({ limited: true }, { status: 429, headers: { 'Retry-After': '31' } }) : null },
              validateMcpAuth: async () => { events.push('auth'); return scenario === 'unauthorized' ? null : { user: { id: 42, email: 'fixture@example.test' }, agentId: null } },
              mcpUnauthorizedResponse: async () => NextResponse.json({ unauthorized: true }, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } }),
              createUnauthorizedResponse: () => NextResponse.json({ unauthorized: true }, { status: 401 }),
              extractBearerToken: header => header?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null,
              isManagementKeyToken: token => /^(htmk_|httk_)/.test(token),
            }
            const mocks = Object.fromEntries(sf.statements.filter(ts.isImportDeclaration).map(s => [s.moduleSpecifier.text, opaque]))
            Object.assign(mocks, {
              'next/server': { NextRequest, NextResponse },
              '@/lib/mcp/auth': auth,
              '@/lib/api/problemDetails': problemDetails,
              '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: () => {} },
              '@/lib/flags': { isFeatureEnabled: async () => false, isFeatureFlagOwnerUserId: async () => false },
              '@/lib/flags/keys': {},
              '@/lib/mcp/agents/scopes': { requireRole: async () => null },
              '@/lib/mcp/agents/readRoleGuard': { requireAgentWriteRole: async () => null },
              '@/lib/mcp/readJsonBody': json,
              '@/lib/mcp/tasks/agentMutationLeaseAdoption': lease,
              ...sharedRegistries,
            })
            const loadSource = (relativePath, dependencies) => {
              const sourceCode = fs.readFileSync(path.join(root, relativePath), 'utf8')
              const transpiled = ts.transpileModule(sourceCode, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
              const loaded = { exports: {} }
              new Function('module', 'exports', 'require', transpiled)(loaded, loaded.exports, name => dependencies[name] ?? opaque)
              return loaded.exports
            }
            mocks['@/lib/flags/http'] = loadSource('src/lib/flags/http.ts', { 'next/server': { NextResponse } })
            mocks['@/lib/flags/agentAuthorization'] = loadSource('src/lib/flags/agentAuthorization.ts', mocks)
            activeAuth = auth
            mocks['@/lib/mcp/routeWrapper'] = mode === 'wrapped' ? wrapper : {
              ...wrapper, wrapMcpRoute: handler => handler,
              checkMcpRouteRateLimit: auth.checkMcpRateLimit, validateMcpRouteAuth: auth.validateMcpAuth,
              mcpRouteUnauthorizedResponse: auth.mcpUnauthorizedResponse, readMcpRouteJsonBody: json.readJsonBody,
            }
            if (!compiled.has(source)) compiled.set(source, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
            const code = compiled.get(source)
            const mod = { exports: {} }
            new Function('module', 'exports', 'require', code)(mod, mod.exports, name => mocks[name] ?? opaque)
            initializing = false
            const request = new NextRequest('http://mcp.test/api/mcp/' + file, {
              method: method === 'GET' ? 'GET' : method,
              headers: { Authorization: `Bearer ${jwt.sign({ userId: 6 }, 'fixture')}` },
              ...(method === 'GET' ? {} : { body: scenario === 'scalar' ? 'null' : '{bad' }),
            })
            return Promise.resolve().then(() => mod.exports[method](request, { params: Promise.resolve({ projectId: '15', taskId: '123', fieldId: 'field', comment_id: '1', draft_id: 'draft', id: '1', roomId: 'room', sessionId: 'session', skill_id: 'skill', viewId: '1', sectionId: '1' }) })).then(async response => ({ status: response.status, headers: withoutTiming(response.headers), body: await response.text(), events }), error => ({ thrown: error.message, events }))
          }
          const legacy = await execute(original, 'unwrapped')
          assert.deepEqual(legacyWire(await execute(current, 'wrapped'), legacy), legacyWire(legacy), `${file}:${method}:${scenario}`)
        }
        compared++
      }
    }
  })
  assert.equal(files.length, 118)
  assert.equal(compared, 158)
})


test('agent tokens skip the shared rate counter and authenticate once on the wrapped and legacy paths', () => quiet(async () => {
  const on = harness({ count: 121, agent: true })
  const off = harness({ legacy: true, count: 121, agent: true })
  const a = await scaffold(on)(on.request())
  const b = await scaffold(off)(off.request())
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.equal(await a.text(), await b.text())
  assert.deepEqual(withoutTiming(a.headers), withoutTiming(b.headers))
  assert.equal(on.counts().authCalls, 1)
  assert.equal(off.counts().authCalls, 1)
  assert.equal(on.events.filter(e => e === 'rate').length, 0)
  assert.equal(off.events.filter(e => e === 'rate').length, 0)
}))

test('wrapped responses carry existing and diagnostic Server-Timing names without caller identity', () => quiet(async () => {
  const h = harness({ userId: 9876543210 })
  const req = h.request()
  const response = await scaffold(h)(req)
  const header = response.headers.get('Server-Timing')
  assert.match(header, /^auth;dur=\d+\.\d, auth_jwt;dur=\d+\.\d, auth_db;dur=\d+\.\d, ratelimit;dur=\d+\.\d, handler;dur=\d+\.\d, wrap_flag;dur=\d+\.\d, total;dur=\d+\.\d, age;dur=\d+\.\d, inst;desc="[0-9a-f]{8}", region;desc="unknown", db_q;dur=0\.0;desc="0", db_max;dur=0\.0, db_conn;dur=0\.0;desc="0", db_wait;dur=0\.0$/)
  const bearer = req.headers.get('Authorization').slice('Bearer '.length)
  const assertPrivate = value => {
    assert.equal(value.includes(bearer), false)
    assert.equal(value.includes(String(h.authContext.user.id)), false)
    assert.equal(value.includes(h.authContext.user.email), false)
    assert.equal(value.includes('fixture'), false)
  }
  assertPrivate(header)
  assert.throws(() => assertPrivate(`${header}, token;desc="${bearer}"`), assert.AssertionError)
  assert.throws(() => assertPrivate(`${header}, user;desc="${h.authContext.user.id}"`), assert.AssertionError)
  const legacy = await h.wrapper.wrapMcpRoute(async () => NextResponse.json({}))(new NextRequest('http://mcp.test/api/mcp/x'))
  assert.equal(legacy.headers.has('Server-Timing'), false)
}))

test('every reply carries the caller request id, or a fresh one when it is missing or unusable', () => quiet(async () => {
  const h = harness()
  const send = async (supplied, handler = async () => NextResponse.json({}), url = 'http://mcp.test/api/mcp/x') => {
    const reply = await h.wrapper.wrapMcpRoute(handler)(new NextRequest(url, { headers: supplied === undefined ? {} : { 'x-request-id': supplied } }))
    return { status: reply.status, id: reply.headers.get('x-request-id') }
  }
  const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
  assert.equal((await send('trace-7')).id, 'trace-7')
  assert.equal((await send('a'.repeat(128))).id, 'a'.repeat(128))
  for (const unusable of [undefined, '', 'a'.repeat(129), 'caf\u00e9']) assert.match((await send(unusable)).id, uuid)
  assert.notEqual((await send()).id, (await send()).id)
  const refused = async () => NextResponse.json({ error: 'no' }, { status: 403 })
  assert.deepEqual(await send('trace-8', refused), { status: 403, id: 'trace-8' })
  const authenticated = await scaffold(h)(h.request())
  assert.match(authenticated.headers.get('x-request-id'), uuid)
}))

test('timing excludes wrapper setup from handler, and instance age advances across requests', async () => {
  let now = 100
  const h = harness({ clock: { now: () => now }, env: { VERCEL_REGION: 'iad1' } })
  now = 150
  const response = NextResponse.json({ unchanged: true }, { status: 201, headers: { 'X-Fixture': 'kept' } })
  const run = h.wrapper.wrapMcpRoute(async () => { now += 25; return response })
  assert.equal(await run(h.request()), response)
  const first = response.headers.get('Server-Timing')
  const id = first.match(/inst;desc="([0-9a-f]{8})"/)[1]
  assert.equal(first, `handler;dur=25.0, wrap_flag;dur=0.0, total;dur=25.0, age;dur=75.0, inst;desc="${id}", region;desc="iad1", db_q;dur=0.0;desc="0", db_max;dur=0.0, db_conn;dur=0.0;desc="0", db_wait;dur=0.0`)
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('X-Fixture'), 'kept')
  assert.deepEqual(await response.json(), { unchanged: true })
  now += 10
  const second = await h.wrapper.wrapMcpRoute(async () => { now += 5; return NextResponse.json({}) })(h.request())
  assert.equal(second.headers.get('Server-Timing'), `handler;dur=5.0, wrap_flag;dur=0.0, total;dur=5.0, age;dur=90.0, inst;desc="${id}", region;desc="iad1", db_q;dur=0.0;desc="0", db_max;dur=0.0, db_conn;dur=0.0;desc="0", db_wait;dur=0.0`)
})

test('instance id is four random bytes generated only once per module load', async () => {
  let calls = 0
  const wrapper = load('src/lib/mcp/routeWrapper.ts', {
    'node:async_hooks': require('node:async_hooks'), jsonwebtoken: jwt,
    'node:crypto': { randomBytes: size => { assert.equal(size, 4); calls++; return Buffer.from('89abcdef', 'hex') } },
    './operationContext': { getMcpOperationContext: () => undefined }, '@/lib/mcp/auth': {}, '@/lib/mcp/readJsonBody': {}, '@/lib/mcp/tasks/agentMutationLeaseAdoption': {},
  })
  const request = new NextRequest('http://mcp.test', { headers: { Authorization: `Bearer ${jwt.sign({ userId: 6 }, 'fixture')}` } })
  for (let i = 0; i < 2; i++) {
    const response = await wrapper.wrapMcpRoute(async () => NextResponse.json({}))(request)
    assert.match(response.headers.get('Server-Timing'), /inst;desc="89abcdef"/)
  }
  assert.equal(calls, 1)
})

test('region description escapes quotes and backslashes without injecting timing metrics or invalid headers', async () => {
  const h = harness({ env: { VERCEL_REGION: 'iad1"\\, injected;dur=9\r\n\u2603' } })
  const response = await h.wrapper.wrapMcpRoute(async () => NextResponse.json({}))(h.request())
  const header = response.headers.get('Server-Timing')
  assert.ok(header.includes('region;desc="iad1\\"\\\\, injected;dur=9"'))
  assert.doesNotMatch(header, /[\r\n\u2603]/)
})

test('diagnostics preserve internal responses, immutable headers, non-responses and thrown errors', async () => {
  const h = harness()
  const internal = h.request()
  h.context.bindMcpOperationContext(internal, h.authContext, true)
  const trusted = await h.wrapper.wrapMcpRoute(async () => NextResponse.json({}))(internal)
  assert.equal(trusted.headers.has('Server-Timing'), false)
  const immutable = Response.redirect('http://mcp.test/redirect')
  assert.equal(await h.wrapper.wrapMcpRoute(async () => immutable)(h.request()), immutable)
  assert.equal(immutable.headers.has('Server-Timing'), false)
  const value = { fixture: true }
  assert.equal(await h.wrapper.wrapMcpRoute(async () => value)(h.request()), value)
  const failed = await h.wrapper.wrapMcpRoute(async () => { throw new Error('Invalid `prisma.task` call') })(h.request())
  assert.equal(failed.status, 500)
  assert.ok(failed.headers.get('X-Request-Id'))
  assert.doesNotMatch(await failed.text(), /prisma/)
})
