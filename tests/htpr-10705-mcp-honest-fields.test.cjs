const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const { phrases } = require('../.claude/skills/verify-mcp-api/data/search-battery.json')

const stubs = {
  'server-only': {},
  '@/lib/prisma': { __esModule: true, default: {} },
  '@/lib/auth/getSessionUser': { getSessionUser: async () => null },
  '@/lib/flags': stubFlags({}),
}
const options = { cache: new Map() }
const load = (file) => loadModule(file, stubs, options)
const { MCP_TOOLS } = load('src/lib/mcp-server/tools/index.ts')
const { resolvePortableTools } = load('src/lib/mcp-server/listQueryContract.ts')
const { selectMcpTools } = load('src/lib/mcp-server/consolidated-tools.ts')
const { executeToolResult } = load('src/lib/mcp-server/tool-response.ts')
const { searchCodeCatalog } = load('src/lib/mcp-server/code-search.ts')
const { mcpServerVersion } = load('src/lib/mcp-server/stateless-http.ts')
const { parseFields, projectRows } = load('src/lib/mcp/listQuery.ts')

const task = { id: 1, ticketNumber: 'HTPR-10705', title: 'Honest fields', section: 'Doing', description: 'Body', assignees: [{ id: 6 }], dueDate: '2026-12-26' }

function catalog(envelope = { tasks: [task] }) {
  const calls = []
  const [[key, rows]] = Object.entries(envelope)
  const tools = resolvePortableTools(MCP_TOOLS).map((tool) => ({ ...tool, execute: async (args) => {
    calls.push(tool.name)
    return JSON.stringify({ success: true, [key]: projectRows(rows, parseFields(args.fields)) })
  } }))
  return { calls, tools: selectMcpTools(tools, true, {}, { flatSchema: true }) }
}
const call = ({ tools }, name, args) => executeToolResult(tools.find((tool) => tool.name === name), args, 'token')

for (const [name, action, input, known] of [
  ['hypertask_tasks', 'list', { project_id: 15 }, 'ticketNumber'],
  ['hypertask_tasks', 'get', { ticket_number: 'HTPR-10705' }, 'ticketNumber'],
  ['hypertask_search', 'tasks', { query: 'fields' }, 'ticketNumber'],
  ['hypertask_projects', 'list', {}, 'uniqueIdentifier'],
  ['hypertask_sections', 'list', { project_id: 15 }, 'section_title'],
  ['hypertask_labels', 'list', { project_id: 15 }, 'name'],
  ['hypertask_agents', 'list', {}, 'display_name'],
]) {
  test(`${name} ${action} refuses an unknown field and lists the allowed ones`, async () => {
    const fixture = catalog()
    const result = await call(fixture, name, { action, input: { ...input, fields: 'nonsense' } })
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /input\.fields: .*subset of: id, /)
    assert.match(result.content[0].text, /not known: nonsense/)
    assert.ok(result.content[0].text.includes(known))
    assert.deepEqual(fixture.calls, [])
  })
}

test('the older tool names refuse an unknown field too', async () => {
  const fixture = catalog()
  const result = await call(fixture, 'hypertask_list_tasks', { project_id: 15, fields: 'nonsense' })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /not known: nonsense/)
  assert.deepEqual(fixture.calls, [])
})

test('only the requested fields come back, under the requested names', async () => {
  for (const response_format of ['concise', 'detailed']) {
    const read = async (fields) => (await call(catalog(), 'hypertask_tasks', { action: 'list', response_format, input: { project_id: 15, fields } })).structuredContent.data.tasks
    assert.deepEqual(await read('ticket_number,title'), [{ ticket_number: 'HTPR-10705', title: 'Honest fields' }])
    assert.deepEqual(await read(['ticketNumber', 'description']), [{ ticketNumber: 'HTPR-10705', description: 'Body' }])
    assert.deepEqual(await read('due_date,priority'), [{ due_date: '2026-12-26', priority: null }])
  }
})

test('snake_case rows accept camelCase names', async () => {
  const result = await call(catalog({ agents: [{ id: 'a', display_name: 'Bot', revoked: false }] }), 'hypertask_agents', { action: 'list', input: { fields: 'displayName,revoked' } })
  assert.deepEqual(result.structuredContent.data.agents, [{ displayName: 'Bot', revoked: false }])
})

test('a read without fields keeps the concise ticket row', async () => {
  const result = await call(catalog(), 'hypertask_tasks', { action: 'list', input: { project_id: 15 } })
  assert.deepEqual(result.structuredContent.data.tasks, [{ id: 1, ticket: 'HTPR-10705', title: 'Honest fields', status: 'Doing', assignee: [{ id: 6 }], due: '2026-12-26' }])
})

test('move explains a column change on the same board in the catalog and in Code Mode search', () => {
  const { tools } = catalog()
  const tasks = tools.find((tool) => tool.name === 'hypertask_tasks')
  const [hit] = searchCodeCatalog(tools.filter((tool) => !tool.hidden), 'move task', 3).tools
  for (const text of [tasks.description, hit.inputFields.move.description, tools.find((tool) => tool.name === 'hypertask_move_task_between_boards').description]) {
    assert.match(text, /same board/i)
    assert.match(text, /current board/)
    assert.match(text, /target_project_id/)
    assert.match(text, /target_section_id/)
  }
})

test('every battery phrase finds its tool and action in the real catalog', () => {
  const tools = catalog().tools.filter((tool) => !tool.hidden)
  const misses = Object.entries(phrases).filter(([query, expect]) => !searchCodeCatalog(tools, query, 5).tools.slice(0, 3)
    .some((tool) => tool.matchedActions.some((action) => expect.includes(`${tool.name}.${action}`))))
  assert.deepEqual(misses, [])
})

test('the server version carries the deployed commit when there is one', () => {
  assert.equal(mcpServerVersion({ VERCEL_GIT_COMMIT_SHA: '623e6bc879aabbcc' }), '1.0.0+623e6bc')
  assert.equal(mcpServerVersion({}), '1.0.0')
})
