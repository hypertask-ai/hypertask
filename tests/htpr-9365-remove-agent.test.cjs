const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest } = require('next/server')
const { loader } = require('./htpr-6927-fixtures.cjs')
const user = { id: 6, email: 'fixture@example.com', displayName: 'Fixture Person', photoURL: null }
let state
const prisma = {
  featureFlag: { findUnique: async () => state.flagMode ?? null },
  task: {
    findMany: async ({ where }) => {
      state.scopes.push(where.project)
      const ids = where.OR ? where.OR[0].id.in : where.id.in
      return state.accessible ? state.tasks.filter((task) => ids.includes(task.id)) : []
    },
    findUnique: async ({ where }) => state.tasks.find((task) => task.id === where.id),
    findUniqueOrThrow: async ({ where }) => state.tasks.find((task) => task.id === where.id),
    update: async () => { state.writes.push('task') },
  },
  user: { findUnique: async () => user },
  section: { findUnique: async () => state.sectionInfo ?? null, findMany: async () => [] },
  agent: { findUnique: async () => ({ id: 'lead', userId: 6, displayName: 'Lead' }), findFirst: async () => ({ id: 'lead', displayName: 'Lead' }) },
  assignees: {
    findMany: async ({ where }) => state.assignees.filter((row) => where.agentId === null
      ? row.agentId === null : row.agentId && (!where.agentId?.in || where.agentId.in.includes(row.agentId))),
    deleteMany: async ({ where }) => {
      state.assignees = state.assignees.filter((row) => !where.id.in.includes(row.id))
    },
  },
  subscribedDevices: { findMany: async () => [] },
  notification: { deleteMany: async () => {} },
  $transaction: async (run) => {
    const before = structuredClone(state.assignees)
    try { return await run(prisma) } catch (error) { state.assignees = before; throw error }
  },
}
const load = loader({
  '@/lib/prisma': { __esModule: true, default: prisma },
  '@/lib/mcp/auth': { checkMcpRateLimit: async () => null, validateMcpAuth: async () => state.ctx },
  '@/utils/controllers/projects/getAllIncludes': { getProjectWhere: (...args) => ({ scope: args }) },
  '@/lib/agents/visibility': { boardAgentVisibilityWhere: (userId) => ({ ownerUserId: userId }) },
  '@/lib/mcp/tasks/agentMutationFence': { assertAgentAssignmentChangeAllowed: async () => {} },
  '@/lib/auth/session': { SESSION_COOKIE: 'fixture_session', signSession: () => 'fixture-token' },
  '@/lib/mcp/tasks/mappers': { taskDetailInclude: () => ({}), mapTaskToDetail: (task) => task },
  '@/lib/mcp/tasks/broadcastTaskUpdates': { broadcastTaskUpdates: async () => {} },
  '@/lib/planLimits': { isPlanLimitReachedError: () => false },
  '@/utils': { taskBaseUri: 'https://fixture.example/detail/' },
  'src/utils/controllers/FCM/index.ts': {},
  'src/utils/controllers/activities/createAssignedActivity.ts': { __esModule: true, default: async () => 1, assignmentActivityUserSelect: {} },
  'src/utils/controllers/notifications/creation-service/check-reminder_create-notification.ts': {},
  'src/utils/controllers/notifications/agentActionRecipients.ts': {},
  'src/utils/controllers/notifications/sendAssignEmail.ts': {},
  '@/utils/controllers/agents/boardMembers': {},
  '@/lib/mcp/tasks/services': {},
  '@/lib/agents/publicAgent': {},
  '@/lib/agentWebhooks/outbox': {
    persistAgentWebhookEvent: async (_, event) => {
      if (event.agentId === state.failAgent) throw new Error('outbox failed')
      return null
    },
    publishAgentWebhookDeliveries: async () => {},
  },
  '@/lib/mcp/webhooks/outbox': { persistBoardWebhookEvent: async () => [], publishBoardWebhookDeliveries: async () => {} },
})
const executor = load('src/lib/mcp/tasks/updateTask.ts').executeTaskUpdate
const agent = (id, displayName = id) => ({ id, agentId: id, userId: 6, agent: { id, userId: 6, displayName }, user })
async function execute(body, extra = {}) {
  state = {
    accessible: true, scopes: [], writes: [], tasks: [{ id: 101, projectId: 15, sectionId: 10, status: 'Normal', title: 'Before' }],
    assignees: [agent('design', 'Design Runner'), agent('lead', 'Lead'), { id: 3, agentId: null, userId: 985 }],
    ctx: { user, agentId: 'lead', teamScope: null }, ...extra,
  }
  const previous = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    state.writes.push([new URL(url).pathname, JSON.parse(options.body)])
    return Response.json({ success: true })
  }
  try {
    const request = new NextRequest('http://localhost/api/mcp/tasks/update', {
      method: 'POST', headers: { Authorization: 'Bearer fixture-token' }, body: JSON.stringify(body),
    })
    const result = await executor({ request, ctx: state.ctx, requestBody: structuredClone(body) })
    return { status: result.response.status, body: await result.response.json() }
  } finally { globalThis.fetch = previous }
}
const remaining = () => state.assignees.map((row) => row.agentId)
test('removes by case-insensitive name or id without touching another agent or person; retry is harmless', async () => {
  for (const ref of ['design runner', 'design']) {
    assert.equal((await execute({ task_id: 101, remove_agents: [ref] })).status, 200)
    assert.deepEqual(remaining(), ['lead', null])
  }
  assert.equal((await execute({ task_id: 101, remove_agents: ['Gone Runner'] })).status, 200)
  assert.deepEqual(remaining(), ['design', 'lead', null])
})
test('ambiguous removals accompanying title, status and assignee updates write nothing', async () => {
  const after = await execute({ task_id: 101, title: 'After', status: 'Archive', assignee: [], remove_agents: ['design', 'Runner'] }, {
    assignees: [agent('design'), agent('a', 'Runner'), agent('b', 'Runner')],
  })
  assert.equal(after.status, 400)
  assert.equal(after.body.field, 'remove_agents')
  assert.match(after.body.error, /Pass the agent id/)
  assert.deepEqual(state.writes, [])
  assert.deepEqual(remaining(), ['design', 'a', 'b'])
})
test('missing and cross-board sections refuse without removing agents or changing other fields', async () => {
  for (const sectionInfo of [null, { projectId: 16, section_title: 'Other board' }]) {
    const after = await execute({ task_id: 101, sectionId: 999, title: 'After', remove_agents: ['design'] }, { sectionInfo })
    assert.equal(after.status, 400)
    assert.equal(after.body.field, 'sectionId')
    assert.deepEqual(remaining(), ['design', 'lead', null])
    assert.deepEqual(state.writes, [])
  }
})
test('failure on the second removal rolls back the whole batch before other fields change', async () => {
  const after = await execute({ task_id: 101, title: 'After', remove_agents: ['design', 'lead'] }, { failAgent: 'lead' })
  assert.equal(after.status, 500)
  assert.deepEqual(remaining(), ['design', 'lead', null])
  assert.deepEqual(state.writes, [])
})
test('a multi-agent removal and a people assignment keep only the requested people', async () => {
  const after = await execute({ task_id: 101, assignee: [985], remove_agents: ['design', 'lead'] }, {
    assignees: [agent('design'), agent('lead'), { id: 3, agentId: null, userId: 2547 }],
  })
  assert.equal(after.status, 200, JSON.stringify(after.body))
  assert.deepEqual(remaining(), [null])
  assert.deepEqual(state.writes.map(([, body]) => body), [
    { task_id: 101, user_ids: [2547], mode: 'multiple', intent: 'unassign' },
    { task_id: 101, user_ids: [985], mode: 'multiple', intent: 'assign' },
  ])
})
test('inaccessible board, archived task and disabled flag refuse without writes', async () => {
  for (const [extra, status] of [
    [{ accessible: false }, 404],
    [{ tasks: [{ id: 101, projectId: 15, status: 'Archive' }] }, 409],
    [{ flagMode: { mode: 'OFF' } }, 400],
  ]) {
    const after = await execute({ task_id: 101, remove_agents: ['design'] }, extra)
    assert.equal(after.status, status, JSON.stringify(after.body))
    if (status !== 400) assert.deepEqual(state.scopes[0], { scope: [6, 'lead', null] })
    assert.deepEqual(remaining(), ['design', 'lead', null])
    assert.deepEqual(state.writes, [])
  }
})
test('invalid remove_agents lists refuse without writes', async () => {
  for (const value of [[], [''], 'design', [6], [true], Array(21).fill('design')]) {
    const after = await execute({ task_id: 101, remove_agents: value })
    assert.equal(after.status, 400)
    assert.equal(after.body.field, 'remove_agents')
    assert.deepEqual(state.writes, [])
  }
})
