const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { NextRequest, NextResponse } = require('next/server')
const root = path.resolve(__dirname, '..')
const tick = () => new Promise(resolve => setImmediate(resolve))

function load(file, stubs, extras = {}, append = '') {
  const sourcePath = file === 'src/lib/mcp/auth/rateLimit.ts' && process.env.MCP_RATE_LIMIT_TEST_SOURCE
    ? process.env.MCP_RATE_LIMIT_TEST_SOURCE : path.join(root, file)
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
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

function harness({ initial = 0, env = {}, agent = true, store = new Map() } = {}) {
  let now = 120_000
  let hold = false
  let checked = false
  let authCalls = 0
  let connectionWait
  let connectionFails = false
  let expiryFails = false
  const increments = []
  const expires = []
  const pending = []
  const warnings = []
  class Clock extends Date { static now() { return now } }
  const increment = (key, amount, method) => {
    increments.push({ key, amount, method })
    const result = (store.get(key) ?? initial) + amount
    store.set(key, result)
    return hold ? new Promise((resolve, reject) => pending.push({ resolve, reject, result })) : Promise.resolve(result)
  }
  const redis = {
    incr: key => increment(key, 1, 'incr'),
    incrby: (key, amount) => increment(key, amount, 'incrby'),
    decrby: async (key, amount) => {
      const result = (store.get(key) ?? initial) - amount
      store.set(key, result)
      return result
    },
    expire: async (...args) => {
      expires.push(args)
      if (expiryFails) throw new Error('Fixture expiry failure')
      return 1
    },
  }
  const rate = load('src/lib/mcp/auth/rateLimit.ts', {
    'next/server': { NextRequest, NextResponse },
    crypto: require('node:crypto'),
    '@/lib/flags/keys': { HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG: 'htpr-10150-relaxed-mcp-rate-limits' },
    '@/lib/flags': {},
    '@/lib/redis': { getRedis: async () => {
      const wait = connectionWait
      connectionWait = undefined
      if (wait) await wait
      if (connectionFails) throw new Error('Fixture connection failure')
      return redis
    } },
    '@/lib/mcp/rateLimitDecision': decision,
    './session': {
      extractBearerToken: value => value?.replace(/^Bearer /, '') ?? null,
      validateMcpAuth: async () => { authCalls++; return { agentId: agent ? 'fixture-agent' : null } },
    },
    '../operationContext': { getMcpOperationContext: () => checked ? { rateLimitChecked: true } : undefined },
  }, { Date: Clock, process: { env }, console: { warn: (...args) => warnings.push(args) } },
  'module.exports.__counts = typeof localCounts === \'undefined\' ? undefined : localCounts;')
  const request = (token = 'fixture-token') => new NextRequest('http://fixture.test/api/mcp/tasks', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  return {
    rate, request, increments, expires, pending, warnings, store,
    call: token => rate.checkMcpRateLimit(request(token)),
    hold: () => { hold = true },
    release: (index = 0) => { const [item] = pending.splice(index, 1); item.resolve(item.result) },
    reject: () => { pending.shift().reject(new Error('Fixture Redis failure')) },
    advance: ms => { now += ms },
    jump: value => { store.set(increments[0].key, value) },
    count: () => store.get(increments[0].key),
    failExpiry: () => { expiryFails = true },
    failConnection: () => { connectionFails = true },
    holdConnection: () => {
      let release
      connectionWait = new Promise(resolve => { release = resolve })
      return () => release()
    },
    setChecked: () => { checked = true },
    stats: () => ({ authCalls }),
  }
}

async function observe(call) {
  let settled = false
  const result = call.then(value => { settled = true; return value })
  await tick()
  return { result, settled }
}

test('first call awaits plain INCR and sets expiry before returning', async () => {
  const h = harness()
  h.hold()
  const first = await observe(h.call())
  assert.equal(first.settled, false)
  assert.deepEqual(h.increments.map(({ method, amount }) => [method, amount]), [['incr', 1]])
  h.release()
  assert.equal(await first.result, null)
  assert.deepEqual(h.expires, [[h.increments[0].key, 60]])
  assert.equal(h.count(), 1)
})

test('known count at the anonymous limit still uses plain INCR and the next call is refused', async () => {
  const h = harness({ initial: 119, agent: false })
  await h.call()
  assert.equal(h.count(), 120)
  h.hold()
  const next = await observe(h.call())
  assert.equal(next.settled, false)
  assert.equal(h.increments.at(-1).method, 'incr')
  h.release()
  const response = await next.result
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('Retry-After'), '60')
})

test('shared jump to 699 blocks every later call synchronously with unchanged 429', async () => {
  const h = harness()
  await h.call()
  h.jump(699)
  h.hold()
  for (let i = 0; i < 3; i++) {
    const next = await observe(h.call())
    assert.equal(next.settled, false)
    assert.equal(h.increments.at(-1).method, 'incr')
    h.release()
    const response = await next.result
    assert.equal(response.status, 429)
    assert.equal(response.headers.get('Retry-After'), '60')
    assert.deepEqual(await response.json(), { message: 'Rate limit exceeded. Please slow down and try again shortly.' })
  }
})

test('two instances sharing Redis admit at most 120 of 130 interleaved anonymous calls, never overshooting', async () => {
  const store = new Map()
  const instances = [harness({ store, agent: false }), harness({ store, agent: false })]
  let admitted = 0
  let blocked = 0
  for (let i = 0; i < 130; i++) {
    const h = instances[i % 2]
    const result = await h.call()
    if (result === null) admitted++
    else { assert.equal(result.status, 429); blocked++ }
    assert.ok(h.count() >= admitted, `shared count covers ${admitted} admitted calls`)
    assert.ok(admitted <= 120)
  }
  assert.ok(admitted >= 120 - 2 * 9, 'only unused prepaid slots may block early')
  assert.ok(blocked >= 10)
  assert.equal(admitted + blocked, 130)
  assert.notEqual(instances[0].rate.__counts, instances[1].rate.__counts)
})

test('new window starts a fresh key and sets expiry on its first plain INCR', async () => {
  const h = harness()
  await h.call()
  await h.call()
  h.advance(60_000)
  h.hold()
  const next = await observe(h.call())
  assert.equal(next.settled, false)
  assert.notEqual(h.increments[0].key, h.increments[2].key)
  assert.equal(h.increments[2].method, 'incr')
  h.release()
  assert.equal(await next.result, null)
  assert.equal(h.expires.length, 2)
})

test('awaited Redis and first-write expiry errors clear entries and fail open', async () => {
  const h = harness()
  await h.call()
  h.hold()
  const awaiting = await observe(h.call())
  h.reject()
  assert.equal(await awaiting.result, null)
  assert.equal(h.warnings.length, 1)
  assert.equal(h.rate.__counts.size, 0)
  const next = await observe(h.call())
  assert.equal(next.settled, false)
  assert.equal(h.increments.at(-1).method, 'incr')
  h.release()
  assert.equal(await next.result, null)
  const expiry = harness()
  expiry.failExpiry()
  assert.equal(await expiry.call(), null)
  assert.equal(expiry.warnings.length, 1)
  assert.equal(expiry.rate.__counts.size, 0)
})

test('connection errors clear known entries and fail open', async () => {
  const h = harness({ initial: 50 })
  await h.call()
  h.failConnection()
  assert.equal(await h.call(), null)
  assert.equal(h.rate.__counts.size, 0)
  assert.equal(h.warnings.length, 1)
})

test('missing tokens and internally checked calls retain the existing no-increment exemption', async () => {
  const h = harness()
  assert.equal(await h.call(null), null)
  h.setChecked()
  assert.equal(await h.call(), null)
  assert.equal(h.increments.length, 0)
})

test('retired htpr-7133-mcp-ratelimit-fast flag is absent from definitions and production snapshot', () => {
  assert.equal(fs.existsSync(path.join(root, 'src/lib/flags/definitions/htpr-7133-mcp-ratelimit-fast.ts')), false)
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'e2e/smoke/production-flag-modes.json'), 'utf8'), /7133-mcp-ratelimit-fast/)
})

test('anonymous-tier counts still resolve auth and enforce 120, while agents can reach 600', async () => {
  for (const [agent, limited] of [[false, true], [true, false]]) {
    const h = harness({ agent, initial: 120 })
    const result = await h.call()
    assert.equal(result?.status === 429, limited)
    assert.equal(h.stats().authCalls, 1)
  }
})
