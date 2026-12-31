const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')
const { NextRequest } = require('next/server')
const { load } = require('./task-route-loader.cjs')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const spec = require('../src/generated/openapi.json')

const row = (id, projectId, taskId, extra = {}) => ({ id, type: 'Comment', status: 'Normal', projectId, taskId, userId: 6, seen: false, agentId: null, createdAt: '2026-01-01T00:00:00Z', project: { id: projectId, title: `Board ${projectId}` }, ...extra })
const rows = [
  row(1, 15, 5), row(2, 15, 6, { seen: true }), row(3, 16, 7),
  row('-126845', 15, 126845, { type: 'TaskReminder', seen: true, waitingOnSynthetic: true }),
]
const FILTERS = [
  [{}, [1, 2, 3, '-126845']], [{ project_id: 1 }, []], [{ project_id: 15 }, [1, 2, '-126845']], [{ task_id: 7 }, [3]],
  [{ user_id: 6 }, [1, 2, 3, '-126845']], [{ user_id: 7 }, []], [{ state: 'all' }, [1, 2, 3, '-126845']],
  [{ state: 'unread' }, [1, 3]], [{ state: 'read' }, [2]], [{ state: 'waiting' }, ['-126845']], [{ project_id: 15, state: 'unread' }, [1]],
]

function route(agentId = null, waitingTasks = []) {
  const queries = []
  const { GET } = load('src/lib/mcp/operations/inbox/list/operation.ts', {
    '@/lib/mcp/routeWrapper': { wrapMcpRoute: (run) => run, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId, teamScope: null }) },
    '@/lib/auth/agentScope': { recordAgentBoardScopeMiss() {} },
    '@/lib/mcp/auth': {}, '@/lib/mcp/agents': {},
    '@/lib/prisma': { default: { task: { findMany: async (query) => { queries.push(query); return waitingTasks } } } },
    '@/utils/controllers/projects/getAllIncludes': { getProjectListingWhere: () => ({}) },
    '@/utils/controllers/notifications/getAll': { default: async () => ({ status: 200, json: { structuredData: { tabs: [], data: [] }, notifications: rows } }) },
    '@/utils/controllers/notifications/getStructuredInboxForAgent': { getStructuredInboxForAgent: async () => ({ ok: true, structuredData: { tabs: [], data: [] }, notifications: rows }) },
  })
  const get = async (path) => {
    const response = await GET(new NextRequest(`https://app.hypertask.ai/api${path}`))
    return { status: response.status, body: await response.json() }
  }
  return { get, queries }
}
const ids = (list) => list.map(({ id }) => id)

for (const agentId of [null, 'agent-1']) {
  test(`every inbox filter narrows the rows for ${agentId ?? 'a person'} over REST and MCP`, async () => {
    const { InboxService } = load('src/lib/mcp-server/lib/services/inbox.service.ts')
    const { get } = route(agentId)
    const service = new InboxService({ makeRequest: async (path) => (await get(path)).body })
    for (const [filter, expected] of FILTERS) {
      const rest = await get(`/mcp/inbox/list?${new URLSearchParams(filter)}`)
      assert.equal(rest.status, 200)
      for (const body of [rest.body, await service.listInbox(filter)]) {
        assert.deepEqual(ids(body.user_notifications), expected, JSON.stringify(filter))
        if (agentId) assert.deepEqual(ids(body.agent_notifications), expected, JSON.stringify(filter))
        const tabs = body.structuredData ?? body.user_structured_data
        assert.ok(tabs.data.flat().every((index) => index < expected.length), JSON.stringify(filter))
      }
    }
    for (const alias of ['project', 'projectId']) assert.deepEqual(ids((await get(`/mcp/inbox/list?${alias}=16`)).body.user_notifications), [3])
  })
}

test('bad inbox filters are refused with the allowed states', async () => {
  const { get, queries } = route()
  const { status, body } = await get('/mcp/inbox/list?state=zzz')
  assert.deepEqual([status, body.field, body.allowed_values], [400, 'state', ['all', 'unread', 'read', 'waiting']])
  const blockers = await get('/mcp/inbox/list?waiting_on=me&state=unread')
  assert.deepEqual([blockers.status, blockers.body.allowed_values], [400, ['waiting', 'answered', 'no-question']])
  for (const query of ['state=answered', 'project=x', 'projectId=0', 'waiting_on=me&user_id=6', 'waiting_on=me&task_id=x']) assert.equal((await get(`/mcp/inbox/list?${query}`)).status, 400, query)
  assert.equal((await get('/mcp/inbox/list?waiting_on=me&project_id=1&task_id=9')).status, 200)
  assert.deepEqual([queries[0].where.projectId, queries[0].where.id], [{ in: [1] }, 9])
})

test('the published blockers schema covers every field the route returns', async () => {
  const { inboxListOperation } = load('src/lib/mcp/registry/inbox.ts')
  const task = {
    id: 126845, uniqueIndex: 11482, ticketNumber: 'HTPR-11482', title: 'Ship it', section: 'Doing', projectId: 15, waitingOnSetAt: new Date('2026-12-30T10:00:00Z'),
    blockerCommentId: 9, waitingOnAgentId: null, project: { title: null, name: 'Board 15' }, priority: { Priority_Value: 'High' }, comments: [],
    blockerComment: { id: 9, taskId: 126845, text: 'Question: Ship it?', commentText: 'Question: Ship it?', activity: null, createdAt: new Date('2026-12-30T10:00:00Z'), reactions: [] },
  }
  const bare = { ...task, id: 7, ticketNumber: null, waitingOnSetAt: null, blockerCommentId: null, blockerComment: null, priority: null }
  for (const tasks of [[], [task, bare]]) {
    const { status, body } = await route(null, tasks).get('/mcp/inbox/list?waiting_on=me')
    assert.deepEqual([status, body.total], [200, tasks.length])
    assert.deepEqual(inboxListOperation.response.parse(body), body)
    for (const blocker of body.blockers) assert.deepEqual(Object.keys(blocker).sort(), Object.keys(spec.components.schemas.BlockerItemSummary.properties).sort())
  }
  const { anyOf } = spec.paths['/api/mcp/inbox/list'].get.responses['200'].content['application/json'].schema.anyOf[1]
  assert.equal(anyOf[2].properties.blockers.items.$ref, '#/components/schemas/BlockerItemSummary')
})

test('the published schemas match what the routes take and return', () => {
  const { id, waitingOnSynthetic } = spec.components.schemas.InboxItemSummary.properties
  assert.deepEqual([id.anyOf.map(({ type }) => type), waitingOnSynthetic.type], [['integer', 'string'], 'boolean'])
  for (const path of ['tasks/create', 'tasks/update', 'comments']) {
    assert.equal(spec.paths[`/api/mcp/${path}`].post.requestBody.content['application/json'].schema.properties.dry_run.type, 'boolean', path)
  }
  const { section_id } = spec.paths['/api/mcp/tasks/update'].post.requestBody.content['application/json'].schema.properties
  assert.deepEqual([section_id.type, section_id.minimum, section_id.maximum], ['integer', 1, 2147483647])
  const report = Object.fromEntries(spec.paths['/api/mcp/time/report'].get.parameters.map(({ name, schema }) => [name, schema]))
  assert.deepEqual(report.board, { type: 'integer', minimum: 1, maximum: 2147483647 })
  assert.equal(report.running.type, 'boolean')
})

test('the spec loads from any origin and OPTIONS advertises only the methods it serves', async () => {
  const { GET, OPTIONS } = loadModule('src/app/openapi.json/route.ts')
  const { headers } = OPTIONS()
  for (const response of [await GET(), OPTIONS()]) assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*')
  for (const name of ['Allow', 'Access-Control-Allow-Methods']) assert.equal(headers.get(name), 'GET, HEAD, OPTIONS')
})

test('Code Mode refuses an empty search and warns about writes only where it can write', async () => {
  const { executeToolResult } = loadModule('src/lib/mcp-server/tool-response.ts')
  const { appendCodeModeTools } = loadModule('src/lib/mcp-server/code-mode.ts', { '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }) })
  const tools = await appendCodeModeTools([{ name: 'hypertask_tasks', description: 'Tasks', parameters: z.looseObject({}), execute: async () => '{}' }], 7)
  const run = async (name, args) => (await executeToolResult(tools.find((tool) => tool.name === name), args, 'token')).content[0].text
  for (const args of [{}, { query: '' }, { query: '  ' }]) assert.match(await run('hypertask_code_search', args), /query is required/)
  const loop = { code: 'while (true) {}' }
  assert.match(await run('hypertask_code_execute', loop), /ms of CPU; check any in-flight writes/)
  assert.doesNotMatch(await run('hypertask_code_query', loop), /in-flight writes/)
})
