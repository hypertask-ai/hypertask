const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { NextRequest, NextResponse } = require('next/server')
const root = path.resolve(__dirname, '..')

function load(file, stubs, extras = {}, append = '') {
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', ...Object.keys(extras), code + '\n' + append)(
    mod, mod.exports, name => {
      assert.ok(name in stubs, `Unexpected import ${name}`)
      return stubs[name]
    }, ...Object.values(extras),
  )
  return mod.exports
}

const decision = load('src/lib/mcp/rateLimitDecision.ts', {})

function harness({ agent = false, redisFails = false } = {}) {
  const store = new Map()
  const writes = []
  const expiries = []
  const warnings = []
  let now = 120_000
  let checked = false
  class Clock extends Date { static now() { return now } }
  const increment = (key, amount, method) => {
    writes.push({ key, amount, method })
    if (redisFails) throw new Error('Fixture Redis increment failure')
    const count = (store.get(key) ?? 0) + amount
    store.set(key, count)
    return count
  }
  const redis = {
    incr: async key => increment(key, 1, 'incr'),
    incrby: async (key, amount) => increment(key, amount, 'incrby'),
    decrby: async (key, amount) => increment(key, -amount, 'decrby'),
    expire: async (...args) => { expiries.push(args); return 1 },
  }
  const instances = Array.from({ length: 8 }, () => load('src/lib/mcp/auth/rateLimit.ts', {
    'next/server': { NextRequest, NextResponse },
    crypto: require('node:crypto'),
    '@/lib/flags/keys': {},
    '@/lib/flags': {},
    '@/lib/redis': { getRedis: async () => redis },
    '@/lib/mcp/rateLimitDecision': decision,
    './session': {
      extractBearerToken: value => value?.replace(/^Bearer /, '') ?? null,
      validateMcpAuth: async () => ({ user: { id: 6 }, agentId: agent ? 'fixture-agent' : null }),
    },
    '../operationContext': { getMcpOperationContext: () => checked ? { rateLimitChecked: true } : undefined },
  }, { Date: Clock, process: { env: {} }, console: { warn: (...args) => warnings.push(args) } },
  'module.exports.__counts = localCounts;'))
  const request = token => new NextRequest('http://fixture.test/api/mcp/tasks', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  return {
    instances, store, writes, expiries, warnings,
    call: (instance = 5, token = 'shared-user-jwt') => instances[instance].checkMcpRateLimit(request(token)),
    setChecked: () => { checked = true },
  }
}

async function earlyHoldersIdle(h, limit) {
  assert.equal(h.instances.length, 8)
  let allowed = 0
  for (let instance = 0; instance < 5; instance++) {
    for (let request = 0; request < 2; request++) {
      assert.equal(await h.call(instance), null)
      allowed++
    }
  }
  while (allowed <= limit) {
    const response = await h.call(5)
    if (response) return { allowed, response }
    allowed++
  }
  assert.fail('the next request above the tier limit must be refused')
}

async function assertRefused(response) {
  assert.equal(response.status, 429, 'now refused')
  assert.equal(response.headers.get('Retry-After'), '60')
  assert.deepEqual(await response.json(), {
    message: 'Rate limit exceeded. Please slow down and try again shortly.',
  })
}

test('idle holders allow exactly 120 user requests and request 121 is refused', async () => {
  const h = harness()
  const { allowed, response } = await earlyHoldersIdle(h, 120)
  assert.equal(allowed, 120)
  await assertRefused(response)
  assert.equal(h.store.size, 1, 'all instances share one token and fixed window')
  assert.equal([...h.store.values()][0], 121)
  assert.equal(h.writes.length, 121)
  assert.ok(h.writes.every(({ method, amount }) => method === 'incr' && amount === 1))
  assert.equal(h.expiries.length, 1)
  assert.equal(h.expiries[0][1], 60)
  assert.ok(h.instances.every(instance => instance.__counts.size === 0), 'no local reservations')
})

test('agent tier is still allowed 600 requests and request 601 is refused', async () => {
  const h = harness({ agent: true })
  const { allowed, response } = await earlyHoldersIdle(h, 600)
  assert.equal(allowed, 600, 'the agent quota is unchanged')
  await assertRefused(response)
  assert.equal(h.writes.length, 601)
  assert.ok(h.writes.every(({ method }) => method === 'incr'))
})

test('Redis increment failure still fails open', async () => {
  const h = harness({ redisFails: true })
  assert.equal(await h.call(), null)
  assert.deepEqual(h.writes.map(({ method }) => method), ['incr'])
  assert.equal(h.warnings.length, 1)
  assert.match(h.warnings[0][0], /failing open/)
})

test('missing tokens and rateLimitChecked still skip all counting', async () => {
  const h = harness()
  assert.equal(await h.call(5, null), null)
  h.setChecked()
  assert.equal(await h.call(), null)
  assert.equal(h.writes.length, 0)
})
