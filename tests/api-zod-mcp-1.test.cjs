const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const base = 'src/app/api/mcp/'
const selection = 'agents/runs/[id]/activities/[activityId]/select'
const params = { params: Promise.resolve({ id: 'run-1', activityId: 'activity-1' }) }
function fixture(options = {}) {
  const calls = []
  const ctx = options.anonymous ? null : { user: { id: 7 }, agentId: 'agent-1', agentRuntimeGeneration: 1 }
  const wrapper = {
    wrapMcpRoute: handler => handler,
    checkMcpRouteRateLimit: async () => null,
    validateMcpRouteAuth: async () => ctx,
  }
  const stubs = {
    '@/lib/mcp/routeWrapper': wrapper,
    '@/lib/mcp/auth': {
      validateMcpAuth: async () => ctx,
      checkMcpRateLimit: async () => null,
      mcpUnauthorizedResponse: () => Response.json({ success: false }, { status: 401 }),
      createUnauthorizedResponse: () => Response.json({ success: false }, { status: 401 }),
    },
    '@/lib/flags': { isFeatureEnabled: async () => options.enabled !== false },
    '@/lib/agents/chatHeartbeat': { refreshAgentChatHeartbeat: async () => { calls.push('chat'); return options.missing ? null : new Date(0) } },
    '@/lib/aiFeedback/report': {
      AiFeedbackError: class extends Error {},
      fileAiFeedback: async body => { calls.push(body); return { success: true } },
    },
    '@/lib/mcp/tasks/batchTasks': { handleBatchBody: async (_request, _ctx, body) => { calls.push(body); return Response.json({ success: true }) } },
    '@/lib/agents/runtimeState': { saveAgentRuntimeSnapshot: async (_id, _generation, snapshot) => { calls.push(snapshot); return { status: 'saved' } } },
    '@/utils/controllers/projects/getAllIncludes': { getProjectWhere: () => ({}) },
    '@/utils/controllers/notifications/boardAccess': { notificationBoardAccessWhere: () => ({}) },
    '@/lib/realtime/server': { broadcastInboxChange: async () => {} },
    '@/lib/prisma': { default: {
      agent: { findFirst: async () => options.missing ? null : { id: 'agent-1', members: [{ projectId: 1 }] }, updateMany: async () => ({ count: 1 }) },
      task: { findMany: async query => { calls.push(query); return [] } },
      notification: { updateMany: async query => { calls.push(query); return { count: 1 } } },
    } },
    '@/lib/agentRuns/service': {
      authenticateAgentRunRequest: async () => ctx && ({ source: options.agent ? 'agent' : 'browser', credentialSource: 'cli-bearer' }),
      browserMutationIsSameOrigin: () => true,
      selectAgentRunActivity: async (...args) => { calls.push(args); return options.missing ? null : { selected: args[3] } },
    },
  }
  return {
    calls,
    async post(route, body, raw = false) {
      const { POST } = loadModule(`${base}${route}/route.ts`, stubs)
      const response = await POST(new Request('https://app.hypertask.ai/api/mcp/test', {
        method: 'POST', body: raw ? body : JSON.stringify(body),
      }), params)
      return { status: response.status, body: await response.json() }
    },
  }
}

const valid = [
  ['feedback', { surface: 'mcp', kind: 'bug', note: 'A short note' }],
  ['tasks/batch', { op: 'get', task_ids: [1, 2147483647] }],
  ['tasks/batch', { op: 'get', identifiers: [{ unique_index: 1, project_id: 1 }] }],
  ['tasks/batch', { op: 'update', updates: [{ task_id: 1, parent_task_id: null, assignee: [7] }] }],
  ['chat/heartbeat', {}],
  ['agents/runtime-heartbeat', { sequence: '1', queue: [{ board_id: '1', ticket: 'HTPR-1' }], cadence_seconds: 30 }],
  ['inbox/seen', { notification_ids: [null, true, -1, '1', 1, 2147483647, 2147483648] }],
  [selection, { value: ' yes ' }],
]
for (const [route, payload] of valid) {
  test(`${route} accepts compatible payload ${JSON.stringify(payload)}`, async () => {
    const f = fixture()
    const result = await f.post(route, payload)
    assert.equal(result.status, 200)
    assert.equal(result.body.success, true)
    assert.ok(f.calls.length)
    if (route === 'inbox/seen') assert.deepEqual(f.calls[0].where.id.in, [1, 2147483647])
    if (route === selection) assert.equal(result.body.selected, 'yes')
  })
}

const invalid = [
  ['feedback', { surface: 'mcp', extra: true }],
  ['tasks/batch', null, 'Request body must be a JSON object'],
  ['tasks/batch', { op: 'get', task_ids: [2147483648] }, 'task_ids must be an array of positive integers'],
  ['tasks/batch', { op: 'get', task_ids: [0] }, 'task_ids must be an array of positive integers'],
  ['tasks/batch', { op: 'get', identifiers: [{ project_id: 2147483648 }] }, 'project_id must be a positive integer'],
  ['tasks/batch', { op: 'update', updates: [{ task_id: 1, assignee: [2147483648] }] }, 'assignee must be a positive integer'],
  ['chat/heartbeat', { extra: true }, 'Expected an empty object'],
  ['chat/heartbeat', [], 'Expected an empty object'],
  ['agents/runtime-heartbeat', null, 'Invalid JSON'],
  ['agents/runtime-heartbeat', [], 'A positive runtime sequence is required'],
  ['agents/runtime-heartbeat', 1, 'A positive runtime sequence is required'],
  ['agents/runtime-heartbeat', {}, 'A positive runtime sequence is required'],
  ['agents/runtime-heartbeat', { sequence: 1, queue: [{ board_id: 2147483648 }] }, 'Invalid JSON'],
  ['inbox/seen', null, 'JSON body must be an object.'],
  ['inbox/seen', { notification_ids: [] }, 'notification_ids must be a non-empty array.'],
  ['inbox/seen', { notification_ids: [2147483648] }, 'Provide between 1 and 100 valid notification ids.'],
  [selection, { value: 'yes', extra: true }, 'value is required'],
  [selection, { value: ' ' }, 'value must be 1 to 256 characters'],
  [selection, { value: 'a'.repeat(257) }, 'value must be 1 to 256 characters'],
]
for (const [route, payload, error] of invalid) {
  test(`${route} rejects invalid payload ${JSON.stringify(payload)}`, async () => {
    const f = fixture()
    const result = await f.post(route, payload)
    assert.equal(result.status, 400)
    if (error) assert.equal(result.body.error, error)
    assert.deepEqual(f.calls, [])
  })
}
for (const route of new Set(valid.map(([route]) => route))) {
  test(`${route} safely rejects malformed JSON and authenticates first`, async () => {
    const f = fixture()
    assert.equal((await f.post(route, '{', true)).status, 400)
    assert.deepEqual(f.calls, [])
    assert.equal((await fixture({ anonymous: true }).post(route, '{', true)).status, 401)
  })
}
test('selection, chat and runtime retain forbidden and missing responses', async () => {
  assert.equal((await fixture({ agent: true }).post(selection, { value: 'yes' })).status, 403)
  assert.equal((await fixture({ enabled: false }).post('chat/heartbeat', {})).status, 404)
  assert.equal((await fixture({ missing: true }).post('chat/heartbeat', {})).status, 404)
  assert.equal((await fixture({ missing: true }).post('agents/runtime-heartbeat', { sequence: 1 })).status, 404)
  assert.equal((await fixture({ missing: true }).post(selection, { value: 'yes' })).status, 404)
})
