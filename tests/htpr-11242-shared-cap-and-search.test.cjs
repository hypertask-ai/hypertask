const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const QUERY = 'hypertask_code_query'
const KEY = 'mcp:code-mode:scripts:7:agent-a'

function fakeRedis() {
  const slots = new Map()
  const redis = {
    now: 1_000_000,
    slots,
    evals: [],
    eval: async (script, keyCount, key, slot, limit, ttl) => {
      redis.evals.push({ script, keyCount, key, limit, ttl })
      const held = slots.get(key) ?? new Map()
      for (const [id, expiresAt] of held) if (expiresAt <= redis.now) held.delete(id)
      if (held.size >= limit) return 0
      slots.set(key, held.set(slot, redis.now + ttl))
      return 1
    },
    zrem: async (key, slot) => Number(slots.get(key)?.delete(slot) ?? false),
  }
  return redis
}

function server(getRedis, respond = async () => ({ ok: true })) {
  const { executeToolResult } = loadModule('src/lib/mcp-server/tool-response.ts')
  const { appendCodeModeTools } = loadModule('src/lib/mcp-server/code-mode.ts', {
    '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }),
    '@/lib/redis': { getRedis },
  })
  const tasks = {
    name: 'hypertask_tasks', description: 'Tasks', parameters: z.looseObject({}), outputSchema: { type: 'object' },
    execute: async () => JSON.stringify(await respond()),
  }
  return async (code, agentId = 'agent-a') => {
    const tool = (await appendCodeModeTools([tasks], 7, { agentId })).find(({ name }) => name === QUERY)
    const response = await executeToolResult(tool, { code }, 'caller-token')
    return { failed: response.isError === true, text: response.content[0].text, data: response.structuredContent ?? {} }
  }
}

function heldCalls(expected) {
  const releases = []
  let ready
  const held = new Promise((resolve) => { ready = resolve })
  return {
    held,
    respond: () => new Promise((resolve) => { if (releases.push(() => resolve({ ok: true })) === expected) ready() }),
    releaseAll: () => releases.forEach((release) => release()),
  }
}

test('two servers share one cap of two scripts per caller and free the slots afterwards', async () => {
  const redis = fakeRedis()
  const calls = heldCalls(2)
  const [first, second] = [server(async () => redis, calls.respond), server(async () => redis, calls.respond)]
  const running = [first('return hypertask.tasks.list()'), second('return hypertask.tasks.list()')]
  await calls.held
  for (const run of [first, second]) {
    const third = await run('return 1')
    assert.equal(third.failed, true)
    assert.match(third.text, /^too_many_concurrent_scripts: 2 scripts are already running/)
  }
  assert.equal((await second('return 1', 'agent-b')).data.result, 1)
  calls.releaseAll()
  for (const { failed, text } of await Promise.all(running)) assert.equal(failed, false, text)
  assert.equal(redis.slots.get(KEY).size, 0)
  assert.match((await first("throw new Error('boom')")).text, /^boom/)
  assert.equal(redis.slots.get(KEY).size, 0)
  assert.equal((await second('return 1')).data.result, 1)
})

test('a slot left by a crashed server expires after 60 seconds even while the caller keeps trying', async () => {
  const redis = fakeRedis()
  redis.slots.set(KEY, new Map([['crashed-1', redis.now + 60_000], ['crashed-2', redis.now + 60_000]]))
  const run = server(async () => redis)
  redis.now += 59_999
  assert.equal((await run('return 1')).failed, true)
  redis.now += 1
  assert.equal((await run('return 1')).data.result, 1)
  const [{ script, keyCount, key, limit, ttl }] = redis.evals
  assert.deepEqual([keyCount, key, limit, ttl], [1, KEY, 2, 60_000])
  assert.match(script, /ZREMRANGEBYSCORE[\s\S]*ZCARD[\s\S]*return 0[\s\S]*ZADD[\s\S]*PEXPIRE/)
})

for (const [name, getRedis] of [
  ['Redis is down', async () => { throw new Error('redis down') }],
  ['Redis hangs', () => new Promise(() => {})],
  ['the claim fails', async () => ({ eval: async () => { throw new Error('READONLY') } })],
]) {
  test(`the cap still holds on one server when ${name}`, async (t) => {
    t.mock.method(console, 'warn', () => {})
    const calls = heldCalls(2)
    const run = server(getRedis, calls.respond)
    const running = [run('return hypertask.tasks.list()'), run('return hypertask.tasks.list()')]
    await calls.held
    assert.match((await run('return 1')).text, /^too_many_concurrent_scripts/)
    calls.releaseAll()
    for (const { failed, text } of await Promise.all(running)) assert.equal(failed, false, text)
    assert.equal((await run('return 1')).data.result, 1)
  })
}

test('a failed release never replaces the script result', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const redis = { ...fakeRedis(), zrem: async () => { throw new Error('connection lost') } }
  assert.equal((await server(async () => redis)('return 1')).data.result, 1)
})

const stubs = {
  'server-only': {},
  '@/lib/prisma': { __esModule: true, default: {} },
  '@/lib/auth/getSessionUser': { getSessionUser: async () => null },
  '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }),
}
const options = { cache: new Map() }
const load = (file) => loadModule(file, stubs, options)
const { MCP_TOOLS } = load('src/lib/mcp-server/tools/index.ts')
const { resolvePortableTools } = load('src/lib/mcp-server/listQueryContract.ts')
const { CALLER_CATALOG_OPTIONS, selectMcpTools } = load('src/lib/mcp-server/consolidated-tools.ts')
const { searchCodeCatalog } = load('src/lib/mcp-server/code-search.ts')
const { InboxService } = load('src/lib/mcp-server/lib/services/inbox.service.ts')
const catalog = selectMcpTools(resolvePortableTools(MCP_TOOLS), true, {}, CALLER_CATALOG_OPTIONS).filter((tool) => !tool.hidden)

test('who is waiting on me finds the inbox list and its waiting_on field', () => {
  const { tools: [top], guidance } = searchCodeCatalog(catalog, 'who is waiting on me', 5)
  assert.deepEqual([top.name, top.matchedActions], ['hypertask_inbox', ['list']])
  assert.ok('waiting_on' in top.inputFields.list.fields)
  assert.match(guidance, /waiting_on: "me".*data\.blockers/)
})

test('the inbox list asks the blockers route for tickets waiting on me', async () => {
  const paths = []
  const service = new InboxService({ makeRequest: async (url) => { paths.push(url); return { success: true, blockers: [], total: 0 } } })
  await service.listInbox({ waiting_on: 'me' })
  await service.listInbox({ waiting_on: 8, project_id: 15 })
  assert.deepEqual(paths, ['/mcp/inbox/list?waiting_on=me', '/mcp/inbox/list?waiting_on=8&projectId=15'])
  await assert.rejects(service.listInbox({ waiting_on: 'me', user_id: 8 }))
  assert.equal(paths.length, 2)
})

test('billing, email, export and account deletion are refused with a reason', () => {
  for (const [query, reason] of [
    ['change my billing plan', /billing/], ['cancel our subscription', /billing/], ['show me the latest invoice', /billing/], ['update payment', /billing/],
    ['send an email to a customer', /sends email/], ['email the customer', /sends email/],
    ['export tickets to csv', /CSV/], ['csv export', /CSV/],
    ['delete my account', /account/], ['close my account', /account/], ['how do I erase my account', /account/],
  ]) {
    const { tools, guidance } = searchCodeCatalog(catalog, query, 5)
    assert.deepEqual(tools, [], query)
    assert.match(guidance, reason, query)
  }
})

test('tickets and webhooks that only mention those words still find their tool', () => {
  for (const [query, expected] of [
    ['create a ticket about billing', 'hypertask_tasks'],
    ['list the invoice tickets', 'hypertask_tasks'],
    ['create a ticket to send an email to a customer', 'hypertask_tasks'],
    ['create a ticket about csv export', 'hypertask_tasks'],
    ['attach an invoice to a ticket', 'hypertask_attachments'],
    ['manage webhook subscriptions', 'hypertask_webhooks'],
  ]) assert.equal(searchCodeCatalog(catalog, query, 5).tools[0]?.name, expected, query)
})

test('restoring a deleted ticket is never matched to the description restore', () => {
  for (const query of ['restore a deleted ticket', 'recover the deleted card', 'restore a ticket from the trash']) {
    const { tools, guidance } = searchCodeCatalog(catalog, query, 5)
    assert.deepEqual(tools, [], query)
    assert.match(guidance, /^No tool restores a deleted ticket\..*Trash/)
  }
  const [top] = searchCodeCatalog(catalog, 'restore the last description of a ticket', 5).tools
  assert.deepEqual([top.name, top.matchedActions], ['hypertask_tasks', ['restore']])
})
