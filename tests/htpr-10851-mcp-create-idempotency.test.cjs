const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { stubModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const root = path.resolve(__dirname, '..')
const jiti = require('jiti')(__filename, { alias: { '@': path.join(root, 'src') }, cache: false })
const load = (file) => jiti(path.join(root, file))
const context = load('src/lib/mcp/operationContext.ts')
const auth = { user: { id: 42, email: 'fixture@example.com' }, agentId: 'agent-fixture', agentRuntimeGeneration: 7 }
const token = 'fixture-token'
const invocation = { requestId: 'request-fixture', clientFingerprint: 'fixture-principal', sessionId: 'session-fixture' }
const responses = {
  '/mcp/pages/create': { page: { id: 1, publicId: 'page-fixture', title: 'Fixture' } },
  '/mcp/reports/create': { success: true, report: { id: 2, slug: 'fixture' } },
  '/mcp/reports/update': { success: true, report: { id: 2, slug: 'fixture' } },
  '/mcp/reports/delete': { success: true },
  '/mcp/teams/7/boards': { success: true, team_id: 7, board: { id: 3, title: 'Fixture' }, sections: [], labels: [], tasks: [] },
}
let calls = []

function stub(file, exports) {
  stubModule({ after() {} }, path.join(root, file), exports)
}
stub('src/lib/flags.ts', stubFlags({
  'htpr-9816-mcp-code-mode': false,
  'htpr-10657-mcp-abuse-limits': false,
  'htpr-7742-agent-chat-all': false,
}))
stub('src/lib/prisma.ts', { default: {} })
stub('src/lib/auth/agentScope.ts', { prepareAgentScope: async () => {}, withAgentScopeRequest: (req, fn) => fn() })
stub('src/lib/mcp/auth.ts', { validateMcpAuth: async () => auth, checkMcpRateLimit: async () => null })
stub('src/lib/mcp/operations/index.ts', {
  executeMcpOperation: async (request) => {
    const endpoint = request.nextUrl.pathname
    assert.ok(responses[endpoint], `Unexpected operation ${endpoint}`)
    calls.push({ endpoint, key: request.headers.get('Idempotency-Key'), body: await request.json() })
    return Response.json(responses[endpoint])
  },
})
const { MCP_TOOLS } = load('src/lib/mcp-server/tools/index.ts')

async function send(name, args, identity) {
  calls = []
  const tool = MCP_TOOLS.find((candidate) => candidate.name === name)
  await context.withMcpExecutionContext(token, auth, () => tool.execute(args, token, identity))
  assert.equal(calls.length, 1)
  return calls[0]
}

const report = { project_id: 15, slug: 'fixture', title: 'Fixture', body_html: '<p>Fixture</p>' }
const creates = [
  {
    name: 'hypertask_create_page',
    endpoint: '/mcp/pages/create',
    args: { task_id: 91, title: 'Fixture', content: 'Fixture' },
    changed: { content: 'Changed' },
  },
  {
    name: 'hypertask_report',
    endpoint: '/mcp/reports/create',
    args: { action: 'create', ...report },
    changed: { body_html: '<p>Changed</p>' },
  },
  {
    name: 'hypertask_create_board',
    endpoint: '/mcp/teams/7/boards',
    args: { team_id: 7, title: 'Fixture', sections: [{ title: 'To do' }] },
    changed: { title: 'Changed' },
  },
]

for (const { name, endpoint, args, changed } of creates) {
  test(`${name} replays one invocation with the same guard key`, async () => {
    const first = await send(name, args, invocation)
    const replay = await send(name, args, { ...invocation })
    assert.equal(first.endpoint, endpoint)
    assert.match(first.key, /^mcp-invocation-[0-9a-f]{64}$/)
    assert.deepEqual(replay, first)
  })

  test(`${name} gives separate invocations and payloads separate guard keys`, async () => {
    const keys = [
      await send(name, args, invocation),
      await send(name, args, { ...invocation, requestId: 'another-request' }),
      await send(name, args, { ...invocation, clientFingerprint: 'another-principal' }),
      await send(name, args, { ...invocation, sessionId: 'another-session' }),
      await send(name, { ...args, ...changed }, invocation),
    ].map(({ key }) => key)
    assert.equal(new Set(keys).size, keys.length)
  })

  test(`${name} sends no guard key without an invocation`, async () => {
    assert.equal((await send(name, args)).key, null)
  })
}

test('report updates and deletes send no guard key', async () => {
  const update = await send('hypertask_report', { action: 'update', ...report }, invocation)
  const removal = await send('hypertask_report', { action: 'delete', project_id: 15, slug: 'fixture' }, invocation)
  assert.deepEqual([update.key, removal.key], [null, null])
})
