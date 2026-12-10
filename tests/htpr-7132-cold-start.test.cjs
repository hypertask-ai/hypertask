const { withStubs } = require('./helpers/stub-map.cjs')
const { loadModule } = require('./helpers/loadModule.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createJiti } = require('jiti')
const { stubFlags } = createJiti(__filename, { interopDefault: true })(path.join(__dirname, 'helpers/flags.ts'))

function load(file, stubs) {
  const factories = withStubs({ '@/lib/auth/agentScope': () => require('./helpers/agent-board-scope.cjs').enforcedScope }, stubs)
  const imports = []
  const recorded = new Proxy(Object.create(null), {
    has: (_target, name) => name in factories,
    get: (_target, name) => { imports.push(name); return factories[name]() },
  })
  return { exports: loadModule(file, recorded), imports }
}

function sessionHarness({ authFails = false } = {}) {
  const user = { id: 7, email: 'cold@example.test', displayName: 'Fixture' }
  const context = { user, agentId: null }
  const verifiedKeys = []
  const sessionHeaders = []
  const permissions = load('src/lib/mcp/managementPermissions.ts', {}).exports
  const loaded = load('src/lib/mcp/auth/session.ts', {
    '@/lib/telemetry/analyticsIntents': () => ({ enqueueAnalyticsIntent: async () => "intent-key", processAnalyticsIntentSoon: () => {}, enqueueOutsideSaveAndProcessSoon: async (enqueue) => { await enqueue() } }),
    '@/lib/telemetry/activationOccurrences': () => ({ enqueueAuthenticatedConnection: async () => null }),
    '@/lib/prisma': () => ({ user: { findUnique: async () => user } }),
    jsonwebtoken: () => ({ decode: () => ({ aud: 'mcp-api' }) }),
    '@/lib/apiKeys': () => ({}),
    '@/lib/auth/betterAuth': () => {
      if (authFails) throw new Error('module unavailable')
      return { auth: { api: { verifyApiKey: async ({ body }) => {
        verifiedKeys.push(body.key)
        return { valid: true, key: { id: '1', referenceId: '7', prefix: 'htmk_', permissions: { tasks: ['read'] } } }
      } } } }
    },
    '@/lib/auth/getSessionUser': () => ({ getSessionUser: async headers => { sessionHeaders.push(headers); return { userId: 7 } } }),
    '@/lib/mcp/managementPermissions': () => permissions,
    '@/lib/mcp/clientTelemetry': () => ({ logMcpCliUsage: () => {} }),
    '@/lib/flags': () => ({}),
    '@/lib/mcp/managementKeyTeamScope': () => ({ ACCOUNT_MANAGEMENT_KEY_PREFIX: 'htmk_', TEAM_MANAGEMENT_KEY_PREFIX: 'httk_' }),
    './verifyJwt': () => ({ JWT_MCP_AUDIENCE: 'mcp-api', validateJwtToken: async token => token === 'jwt-fixture' ? context : null }),
    '../operationContext': () => ({ getMcpOperationContext: () => null }),
  })
  return { ...loaded, user, context, verifiedKeys, sessionHeaders }
}

const request = token => ({ headers: new Headers(token ? { Authorization: `Bearer ${token}` } : {}) })
const authModule = '@/lib/auth/betterAuth'
const sessionModule = '@/lib/auth/getSessionUser'

test('MCP JWT auth does not load Better Auth or browser sessions; management keys still verify', async () => {
  const h = sessionHarness()
  assert.equal(h.imports.includes(authModule), false)
  assert.equal(h.imports.includes(sessionModule), false)
  assert.deepEqual(await h.exports.validateMcpAuth(request('jwt-fixture')), h.context)
  assert.equal(h.imports.includes(authModule), false)
  assert.equal(h.imports.includes(sessionModule), false)
  const management = await h.exports.validateManagementApiKey('htmk_fixture')
  assert.deepEqual(management.user, h.user)
  assert.deepEqual(h.verifiedKeys, ['htmk_fixture'])
  assert.equal(h.imports.includes(authModule), true)
  assert.equal(h.imports.includes(sessionModule), false)
})

test('session fallback stays lazy and cannot upgrade a failed bearer credential', async () => {
  const h = sessionHarness()
  assert.equal(await h.exports.validateManagementOrSessionAuth(request('invalid')), null)
  assert.equal(h.imports.includes(sessionModule), false)
  const req = request()
  assert.deepEqual((await h.exports.validateManagementOrSessionAuth(req)).user, h.user)
  assert.deepEqual(h.sessionHeaders, [req.headers])
  assert.equal(h.imports.includes(authModule), false)
})

test('management-key module load failure fails closed', async () => {
  const h = sessionHarness({ authFails: true })
  assert.equal(await h.exports.validateManagementApiKey('htmk_fixture'), null)
  assert.deepEqual(h.verifiedKeys, [])
})

test('flag evaluation does not load sessions; admin owner check still resolves the session', async () => {
  const headers = new Headers()
  const calls = []
  const h = load('src/lib/flags.ts', {
    '@/lib/prisma': () => ({ featureFlag: { findUnique: async () => ({ mode: 'EVERYONE' }) }, user: { findUnique: async () => ({ email: 'valentin.yeo@gmail.com' }) } }),
    react: () => ({ cache: fn => fn }),
    '@/lib/flags/definitions': () => stubFlags(),
    '@/lib/flags/keys': () => ({}),
    [sessionModule]: () => ({ getSessionUser: async received => { calls.push(received); return { userId: 6 } } }),
  })
  assert.equal(h.imports.includes(sessionModule), false)
  assert.equal(await h.exports.isFeatureEnabled('fixture', 7), true)
  assert.equal(h.imports.includes(sessionModule), false)
  assert.equal(await h.exports.isFeatureFlagOwner(headers), true)
  assert.deepEqual(calls, [headers])
})
