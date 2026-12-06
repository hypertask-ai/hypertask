const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const token = '11111111-1111-4111-8111-111111111111'
function fixture(name, options = {}) {
  const writes = []
  const ctx = { user: { id: 6 }, agentId: token, ...options.ctx }
  const save = async ({ data }) => { writes.push(data); return data }
  const db = {
    taskEvidence: { create: save },
    taskSession: { findUnique: async () => options.session ?? null, create: save, update: save },
    task: { findUnique: async () => ({ status: 'Normal' }) },
    $queryRaw: async () => [{ taskId: 42, holder: 6, agentId: token, token }],
  }
  db.$transaction = async (run) => run(db)
  const route = loadModule(`src/app/api/mcp/tasks/${name}/route.ts`, {
    '@/lib/prisma': { default: db },
    '@/lib/mcp/routeWrapper': {
      wrapMcpRoute: (run) => run,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => options.unauthorized ? null : ctx,
    },
    '@/lib/mcp/agents/readRoleGuard': { requireAgentWriteRole: async () => null },
    '@/lib/mcp/tasks/agentMutationFence': {
      TaskTeamScopeError: class extends Error {},
      lockAgentMutationFence: async () => {},
      lockTaskTeamScope: async () => {},
    },
    '@/lib/mcp/tasks/resolveTask': {
      findTaskByIdentifier: async () => options.missing ? null : { id: 42 },
      taskIdentifierErrorResponse: () => null,
    },
    '@/utils/controllers/projects/getAllIncludes': { getProjectWhere: () => ({}) },
  })
  return {
    writes,
    post: (body, malformed = false) => route.POST({ json: async () => {
      if (malformed) throw new SyntaxError('bad JSON')
      return body
    } }),
  }
}
const payloads = {
  evidence: { task_id: 42, summary: ' proof ', type: 'deploy' },
  session: { task_id: 42, session_id: ' session ', status: 'idle', resume_command: null },
  'lease/heartbeat': { task_id: 42, lease_token: token, ttl_seconds: 0.5 },
  'lease/claim': { task_id: 42, lease_token: token, require_assignment: false },
}
for (const [name, payload] of Object.entries(payloads)) {
  test(`${name}: rejects malformed bodies and out-of-range IDs; accepts valid payloads`, async () => {
    const f = fixture(name)
    const malformed = await f.post(null, true)
    assert.equal(malformed.status, 400)
    assert.equal((await malformed.json()).error, 'Request body must be valid JSON')
    for (const body of [null, [], 'text']) {
      const result = await f.post(body)
      assert.equal(result.status, 400)
      assert.equal((await result.json()).error, 'Request body must be a JSON object')
    }
    for (const task_id of [0, -1, 1.5, '42', 2147483648]) {
      assert.equal((await f.post({ ...payload, task_id })).status, 400)
    }
    assert.equal(f.writes.length, 0)
    assert.equal((await f.post({ ...payload, task_id: 2147483647, session_id: ' session ', extra: true })).status, name === 'evidence' ? 201 : 200)
    if (name === 'evidence') assert.equal(f.writes[0].type, 'Deploy')
    if (name === 'session') assert.equal(f.writes[0].status, 'Idle')
    assert.equal((await fixture(name, { unauthorized: true }).post(null, true)).status, 401)
    const missing = await fixture(name, { missing: true }).post(payload)
    assert.equal(missing.status, 404)
    assert.equal((await missing.json()).error, 'Task not found or access denied')
  })
}
test('identifier alternatives, optional ID bounds, and existing field errors', async () => {
  for (const name of ['evidence', 'session']) {
    const payload = { ...payloads[name], task_id: undefined, ticket_number: 'HTPR-10014' }
    assert.equal((await fixture(name).post(payload)).status, name === 'evidence' ? 201 : 200)
    assert.equal((await fixture(name).post({ ...payload, project_id: 2147483648 })).status, 400)
  }
  assert.equal((await fixture('evidence').post({ unique_index: 1, project_id: 15, title: 'proof' })).status, 201)
  assert.equal((await fixture('evidence').post({ unique_index: 2147483648, project_id: 15, title: 'proof' })).status, 400)
  for (const [name, change, error] of [
    ['evidence', { url: 'ftp://example.com' }, 'url must be http or https'],
    ['session', { session_id: '' }, 'session_id is required'],
    ['session', { resume_command: 4 }, 'resume_command must be a string'],
    ['lease/heartbeat', { lease_token: null }, 'lease_token must be a UUID'],
    ['lease/claim', { ttl_seconds: '60' }, 'ttl_seconds must be a finite number'],
    ['lease/claim', { require_assignment: 1 }, 'assignment preconditions must be booleans'],
    ['lease/claim', { require_assignment: true, require_unassigned: true }, 'assignment preconditions are mutually exclusive'],
  ]) {
    const response = await fixture(name).post({ ...payloads[name], ...change })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, error)
  }
  assert.equal((await fixture('lease/claim', { ctx: { agentId: null } }).post(payloads['lease/claim'])).status, 403)
  assert.equal((await fixture('session', { session: { taskId: 42, agentId: 'other' } }).post(payloads.session)).status, 403)
})
