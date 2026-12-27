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
const fixtureTask = { id: 91, ticketNumber: 'DEMO-1', projectId: 15, title: 'Fixture' }
const responses = {
  '/mcp/tasks/create': { success: true, task: fixtureTask },
  '/mcp/tasks/update': { success: true, task: fixtureTask },
  '/mcp/pages/create': { page: { id: 1, publicId: 'page-fixture', title: 'Fixture' } },
  '/mcp/reports/create': { success: true, report: { id: 2, slug: 'fixture' } },
  '/mcp/reports/update': { success: true, report: { id: 2, slug: 'fixture' } },
  '/mcp/reports/delete': { success: true },
  '/mcp/drafts': { success: true, draft: { id: 4, taskId: 91, draftType: 'comment' } },
  '/mcp/decisions': { success: true, decision_request: { id: 5, taskId: 91 } },
  '/mcp/skills': { success: true, skill: { id: 6, slug: 'fixture' } },
  '/mcp/projects/15/sections': { success: true, section: { id: 7, section_title: 'Fixture' } },
  '/mcp/projects/15/labels': { success: true, label: { id: 'label-fixture', name: 'Fixture' } },
  '/mcp/view': { success: true, view: { id: 'view-fixture' } },
  '/mcp/admin/tokens': { success: true, token: 'token-fixture' },
  '/mcp/agents/create': { success: true, agent: { id: 'agent-created', display_name: 'Fixture' } },
  '/mcp/tasks/attachments': { success: true, attachments: [{ id: 8 }] },
  '/mcp/time/start': { success: true },
  '/mcp/time/stop': { success: true },
  '/mcp/time/log': { success: true },
  '/mcp/teams/7/boards': { success: true, team_id: 7, board: { id: 3, title: 'Fixture' }, sections: [], labels: [], tasks: [] },
}
let calls = []
let savedSectionId
let completedUpdates = new Map()

function stub(file, exports) {
  stubModule({ after() {} }, path.join(root, file), exports)
}
stub('src/lib/flags.ts', stubFlags({ 'htpr-9816-mcp-code-mode': false,
  'htpr-10657-mcp-abuse-limits': false }))
stub('src/lib/prisma.ts', { default: {} })
stub('src/lib/auth/agentScope.ts', { prepareAgentScope: async () => {}, withAgentScopeRequest: (req, fn) => fn() })
stub('src/lib/mcp/auth.ts', { validateMcpAuth: async () => auth, checkMcpRateLimit: async () => null })
stub('src/lib/mcp/operations/index.ts', {
  executeMcpOperation: async (request) => {
    const endpoint = request.nextUrl.pathname
    assert.ok(responses[endpoint], `Unexpected operation ${endpoint}`)
    const key = request.headers.get('Idempotency-Key')
    const body = await request.json()
    calls.push({ endpoint, key, body })
    if (endpoint === '/mcp/tasks/update') {
      if (completedUpdates.has(key)) return Response.json({ ...completedUpdates.get(key), idempotent_replayed: true })
      savedSectionId = body.sectionId
      if (key) completedUpdates.set(key, responses[endpoint])
    }
    return Response.json(responses[endpoint])
  },
})
const { MCP_TOOLS } = load('src/lib/mcp-server/tools/index.ts')
const { handleStatelessMcpRequest } = load('src/lib/mcp-server/stateless-http.ts')

async function send(name, args, identity) {
  calls = []
  const tool = MCP_TOOLS.find((candidate) => candidate.name === name)
  await context.withMcpExecutionContext(token, auth, () => tool.execute(args, token, identity))
  assert.equal(calls.length, 1)
  return calls[0]
}

async function callOverJsonRpc(name, args, { id = 1, sessionId } = {}) {
  const request = new Request('https://mcp.example.invalid/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  })
  const response = await context.withMcpExecutionContext(token, auth, () =>
    handleStatelessMcpRequest(request, { token, clientId: '42' }, MCP_TOOLS, {
      recordAnalytics() {},
      ...(sessionId ? { sessionId } : {}),
    }))
  const { result } = await response.json()
  assert.ok(result, 'the call must return a JSON-RPC result')
  assert.notEqual(result.isError, true, result.content?.[0]?.text)
  return JSON.parse(result.content[0].text)
}

const report = { project_id: 15, slug: 'fixture', title: 'Fixture', body_html: '<p>Fixture</p>' }
const creates = [
  { name: 'hypertask_create_task', endpoint: '/mcp/tasks/create', args: { project_id: 15, title: 'Fixture' }, changed: { title: 'Changed' } },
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
  { name: 'hypertask_draft', endpoint: '/mcp/drafts', args: { action: 'create', task_id: 91, draft_type: 'comment', text: '<p>Fixture</p>' }, changed: { text: '<p>Changed</p>' } },
  { name: 'hypertask_decision_request', endpoint: '/mcp/decisions', args: { action: 'create', task_id: 91, question: 'Ship?', options: ['Yes', 'No'] }, changed: { question: 'Wait?' } },
  { name: 'hypertask_create_skill', endpoint: '/mcp/skills', args: { scope: 'user', name: 'Fixture', slug: 'fixture', body: 'Fixture' }, changed: { body: 'Changed' } },
  { name: 'hypertask_section', endpoint: '/mcp/projects/15/sections', args: { action: 'create', project_id: 15, title: 'Fixture' }, changed: { title: 'Changed' } },
  { name: 'hypertask_create_label', endpoint: '/mcp/projects/15/labels', args: { project_id: 15, name: 'Fixture' }, changed: { name: 'Changed' } },
  { name: 'hypertask_create_view', endpoint: '/mcp/view', args: { project_id: 15, title: 'Fixture' }, changed: { title: 'Changed' } },
  { name: 'hypertask_mint_token', endpoint: '/mcp/admin/tokens', args: { expires_in_days: 7 }, changed: { expires_in_days: 8 } },
  { name: 'hypertask_create_agent', endpoint: '/mcp/agents/create', args: { display_name: 'Fixture', project_ids: [15] }, changed: { display_name: 'Changed' } },
  { name: 'hypertask_attach_files', endpoint: '/mcp/tasks/attachments', args: { task_id: 91, files: [{ filename: 'a.png', content_type: 'image/png', data: 'iVBORw0KGgo=' }] }, changed: { task_id: 92 } },
  { name: 'hypertask_time', endpoint: '/mcp/time/start', args: { action: 'start', task: 'DEMO-1' }, changed: { task: 'DEMO-2' } },
  { name: 'hypertask_time', endpoint: '/mcp/time/log', args: { action: 'log', task: 'DEMO-1', minutes: 30 }, changed: { minutes: 45 } },
]

for (const { name, endpoint, args, changed } of creates) {
  test(`${name} ${endpoint} replays one invocation with the same guard key`, async () => {
    const first = await send(name, args, invocation)
    const replay = await send(name, args, { ...invocation })
    assert.equal(first.endpoint, endpoint)
    assert.match(first.key, /^mcp-invocation-[0-9a-f]{64}$/)
    assert.deepEqual(replay, first)
  })

  test(`${name} ${endpoint} gives separate invocations and payloads separate guard keys`, async () => {
    const keys = [
      await send(name, args, invocation),
      await send(name, args, { ...invocation, requestId: 'another-request' }),
      await send(name, args, { ...invocation, clientFingerprint: 'another-principal' }),
      await send(name, args, { ...invocation, sessionId: 'another-session' }),
      await send(name, { ...args, ...changed }, invocation),
    ].map(({ key }) => key)
    assert.equal(new Set(keys).size, keys.length)
  })

  test(`${name} ${endpoint} sends no guard key without an invocation`, async () => {
    assert.equal((await send(name, args)).key, null)
  })
}

test('creates without a session send no guard key', async () => {
  for (const { name, args } of creates) {
    for (const sessionId of [undefined, '', '  ']) assert.equal((await send(name, args, { ...invocation, sessionId })).key, null)
  }
})

test('two stateless clients that reuse a JSON-RPC id both create their task', async () => {
  calls = []
  const args = { project_id: 15, title: 'Fixture' }
  await callOverJsonRpc('hypertask_create_task', args)
  await callOverJsonRpc('hypertask_create_task', args)
  assert.deepEqual(calls.map(({ endpoint, key }) => [endpoint, key]), [['/mcp/tasks/create', null], ['/mcp/tasks/create', null]])
})

for (const [transport, sessionId] of [['a stateless transport', undefined], ['one session', 'session-fixture']]) {
  test(`a repeated task move with a colliding JSON-RPC id is saved again over ${transport}`, async () => {
    completedUpdates = new Map()
    calls = []
    const moveToDone = { ticket_number: 'DEMO-1', sectionId: 20 }
    await callOverJsonRpc('hypertask_update_task', moveToDone, { sessionId })
    assert.equal(savedSectionId, 20)

    const reopenedSectionId = 10
    savedSectionId = reopenedSectionId
    const repeated = await callOverJsonRpc('hypertask_update_task', moveToDone, { sessionId })

    assert.equal(savedSectionId, 20)
    assert.equal(repeated.idempotent_replayed, undefined)
    assert.deepEqual(calls.map(({ key }) => key), [null, null])
  })
}

test('stopping a timer sends no guard key', async () => {
  assert.equal((await send('hypertask_time', { action: 'stop', task: 'DEMO-1' }, invocation)).key, null)
})

test('report updates and deletes send no guard key', async () => {
  const update = await send('hypertask_report', { action: 'update', ...report }, invocation)
  const removal = await send('hypertask_report', { action: 'delete', project_id: 15, slug: 'fixture' }, invocation)
  assert.deepEqual([update.key, removal.key], [null, null])
})
