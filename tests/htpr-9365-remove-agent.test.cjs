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
  },
  user: { findUnique: async () => user },
  section: { findUnique: async () => state.sectionInfo ?? null, findMany: async () => [] },
  label: { findMany: async () => state.labels ?? [] },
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
  $queryRaw: async (_, id, projectId) => (state.parents ?? []).filter((row) => row.id === id && row.projectId === projectId && row.status !== 'Deleted'),
  $transaction: async (run) => {
    const before = structuredClone(state.assignees)
    try { return await run(prisma) } catch (error) { state.assignees = before; throw error }
  },
}
const load = loader({
  '@/lib/prisma': { __esModule: true, default: prisma },
  '@/utils/controllers/projects/getAllIncludes': { getProjectWhere: (...args) => ({ scope: args }) },
  '@/lib/agents/visibility': { boardAgentVisibilityWhere: (userId) => ({ ownerUserId: userId }) },
  '@/lib/mcp/tasks/agentMutationFence': { assertAgentAssignmentChangeAllowed: async () => {} },
  '@/lib/auth/session': { SESSION_COOKIE: 'fixture_session', signSession: () => 'fixture-token' },
  '@/lib/mcp/tasks/mappers': { taskDetailInclude: () => ({}), mapTaskToDetail: (task) => task },
  '@/lib/mcp/tasks/broadcastTaskUpdates': { broadcastTaskUpdates: async () => {} },
  '@/lib/planLimits': { isPlanLimitReachedError: () => false },
  '@/utils': { taskBaseUri: 'https://fixture.example/detail/' },
  'src/utils/controllers/FCM/index.ts': {},
  '../activities/createAssignedActivity': { __esModule: true, default: async () => 1, assignmentActivityUserSelect: {} },
  'src/utils/controllers/notifications/creation-service/check-reminder_create-notification.ts': {},
  'src/utils/controllers/notifications/agentActionRecipients.ts': {},
  'src/utils/controllers/notifications/sendAssignEmail.ts': {},
  '@/utils/controllers/agents/boardMembers': {},
  '@/lib/mcp/tasks/services': {
    resolveLabelIds: async (projectId, labels) => {
      const ids = labels.map((label) => state.labels.find((row) => row.value === label)?.id)
      if (ids.includes(undefined)) throw new Error('Unknown label')
      return ids
    },
    setTaskLabels: async (taskId, projectId, labels) => { state.writes.push(['labels', { labels }]) },
    mutateTaskLabels: async (taskId, projectId, changes) => { state.writes.push(['labels', changes]) },
  },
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
    ctx: { user, agentId: 'lead', teamScope: null }, labels: [], ...extra,
  }
  const previous = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname
    if (path === '/api/tasks/(un)archive' && state.statusRefusal) return Response.json(state.statusRefusal, { status: 409 })
    state.writes.push([path, JSON.parse(options.body)])
    return Response.json({ success: true })
  }
  try {
    const request = new NextRequest('http://localhost/api/mcp/tasks/update', { headers: { Authorization: 'Bearer fixture-token' } })
    const result = await executor({ request, ctx: state.ctx, requestBody: structuredClone(body) })
    return { status: result.response.status, body: await result.response.json() }
  } finally { globalThis.fetch = previous }
}
const remaining = () => state.assignees.map((row) => row.agentId)
async function refuses(body, extra = {}, status = 400, field) {
  const after = await execute({ task_id: 101, remove_agents: ['design'], ...body }, extra)
  assert.equal(after.status, status, JSON.stringify(after.body))
  if (field) assert.equal(after.body.field, field)
  assert.deepEqual(state.writes, [])
  assert.deepEqual(remaining(), (extra.assignees ?? [agent('design'), agent('lead'), { agentId: null }]).map((row) => row.agentId))
  return after.body
}
test('every ambiguous target is resolved before any removal or other field write', async () => {
  for (const body of [
    { remove_agents: ['design', 'Runner'] },
    { remove_agents: ['Runner', 'design'] },
    { title: 'After', status: 'Archive', assignee: [], remove_agents: ['design', 'Runner'] },
    { title: 'After', sectionId: 20, remove_agents: ['design', 'Runner'] },
  ]) {
    const after = await refuses(body, {
      assignees: [agent('design'), agent('a', 'Runner'), agent('b', 'Runner')],
      sectionInfo: { projectId: 15, section_title: 'Ready' },
    }, 400, 'remove_agents')
    assert.match(after.error, /Pass the agent id/)
  }
})
test('invalid parents, sections, labels and dates leave state unchanged', async () => {
  for (const parents of [[], [{ id: 999, projectId: 15, status: 'Deleted' }], [{ id: 999, projectId: 16, status: 'Normal' }]]) {
    await refuses({ parent_task_id: 999, title: 'After', status: 'Archive' }, { parents }, 404, 'parent_task_id')
  }
  for (const sectionInfo of [null, { projectId: 16, section_title: 'Other board' }]) {
    await refuses({ sectionId: 999, title: 'After' }, { sectionInfo }, 400, 'sectionId')
  }
  for (const field of ['labels', 'add_labels', 'remove_labels']) {
    await refuses({ title: 'After', [field]: ['other-board-label'] }, {}, 500)
  }
  await refuses({ add_labels: ['Shipped'], skip_if_labels_present: ['Missing'] }, { labels: [{ id: 'label-1', value: 'Shipped' }] }, 500)
  await refuses({ due_date: 'not-a-date' }, {}, 400, 'due_date')
})
test('runtime archive refusals and batch failures leave assignments unchanged', async () => {
  await refuses({ title: 'After', remove_agents: ['design', 'lead'] }, { failAgent: 'lead' }, 500)
  for (const code of ['OPEN_OBSERVATION_GATE', 'TASK_IDENTITY_CONFLICT']) {
    const after = await refuses({ status: 'Archive', title: 'After' }, { statusRefusal: { code, message: 'Archive refused' } }, 409)
    assert.equal(after.code, code)
  }
})
test('allowed ids, names, retries and mixed updates preserve unrelated agents and people', async () => {
  for (const [body, extra, agents] of [
    [{ remove_agents: [' design runner '] }, {}, ['lead', null]],
    [{ remove_agents: ['design'] }, {}, ['lead', null]],
    [{ remove_agents: ['Gone Runner'] }, {}, ['design', 'lead', null]],
    [{ remove_agents: ['design'], sectionId: 20, labels: ['Shipped'] }, { sectionInfo: { projectId: 15, section_title: 'Ready' }, labels: [{ id: 'label-1', value: 'Shipped' }] }, ['lead', null]],
    [{ remove_agents: ['design'], status: 'Archive' }, {}, ['lead', null]],
    [{ remove_agents: ['design'], parent_task_id: 999 }, { parents: [{ id: 999, projectId: 15, status: 'Normal' }] }, ['lead', null]],
    [{ remove_agents: ['design'], parent_task_id: null }, {}, ['lead', null]],
    [{ remove_agents: ['design', 'lead'], assignee: [985] }, { assignees: [agent('design'), agent('lead'), { id: 3, agentId: null, userId: 2547 }] }, [null]],
  ]) {
    const after = await execute({ task_id: 101, ...body }, extra)
    assert.equal(after.status, 200, JSON.stringify(after.body))
    assert.deepEqual(remaining(), agents)
    if (body.sectionId) assert.equal(state.writes.filter(([, value]) => value?.sectionId === 20).length, 1)
    if (body.assignee) assert.deepEqual(state.writes.map(([, value]) => value), [
      { task_id: 101, user_ids: [2547], mode: 'multiple', intent: 'unassign' },
      { task_id: 101, user_ids: [985], mode: 'multiple', intent: 'assign' },
    ])
  }
})
test('inaccessible board, archived task and disabled flag refuse without writes', async () => {
  for (const [extra, status] of [
    [{ accessible: false }, 404],
    [{ tasks: [{ id: 101, projectId: 15, status: 'Archive' }] }, 409],
    [{ flagMode: { mode: 'OFF' } }, 400],
  ]) {
    await refuses({}, extra, status)
    if (status !== 400) assert.deepEqual(state.scopes[0], { scope: [6, 'lead', null] })
  }
})
test('invalid remove_agents lists refuse without writes', async () => {
  for (const value of [[], [''], 'design', [6], [true], Array(21).fill('design'), ['x'.repeat(121)]]) {
    await refuses({ remove_agents: value }, {}, 400, 'remove_agents')
  }
})
