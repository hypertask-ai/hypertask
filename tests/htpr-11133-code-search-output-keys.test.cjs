const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const heldOutQueries = require('./fixtures/code-mode-heldout-queries.json')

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
const { CONSOLIDATED_TOOL_DESCRIPTIONS } = load('src/lib/mcp-server/config/consolidated-descriptions.ts')
const { executeToolResult, formatToolResponse } = load('src/lib/mcp-server/tool-response.ts')
const { assertToolProjection } = load('src/lib/mcp-server/projectionFields.ts')
const { CODE_OUTPUTS } = load('src/lib/mcp-server/code-output-keys.ts')
const { buildCodeActionIndex, searchCodeCatalog } = load('src/lib/mcp-server/code-search.ts')

const ticketRow = {
  id: 1, ticketNumber: 'HTPR-1', title: 'Ticket', section: 'Doing', priority: 2, assignees: [], dueDate: null, description: 'Body',
}
const tools = selectMcpTools(resolvePortableTools(MCP_TOOLS).map((tool) => ({
  ...tool,
  execute: async () => JSON.stringify({ success: true, tasks: [ticketRow] }),
})), true, {}, CALLER_CATALOG_OPTIONS)
const catalog = tools.filter((tool) => !tool.hidden)
const search = (query, limit = 5) => searchCodeCatalog(catalog, query, limit)

test('list tasks returns one tool with its row keys and call signature in under 1,800 bytes', () => {
  const payload = search('list tasks')
  assert.equal(payload.tools.length, 1)
  const [{ rowKeys, callSignature }] = payload.tools
  for (const key of ['ticket', 'status', 'title']) assert.ok(rowKeys.includes(key), key)
  assert.equal(callSignature, "hypertask.call('hypertask_tasks', { action: 'list', input: { ... } })")
  const bytes = Buffer.byteLength(JSON.stringify(payload))
  assert.ok(bytes < 1800, `${bytes} bytes`)
})

test('a call signature names required input fields and leaves out the action for a tool without actions', () => {
  assert.equal(search('hypertask_comments update').tools[0].callSignature, "hypertask.call('hypertask_comments', { action: 'update', input: { comment_id, text, ... } })")
  const plain = { name: 'hypertask_plain', description: 'Plain', inputSchema: { type: 'object', required: ['body'], properties: { body: { type: 'string' } } } }
  const [hit] = searchCodeCatalog([plain], 'plain', 5).tools
  assert.equal(hit.callSignature, "hypertask.call('hypertask_plain', { body, ... })")
  assert.equal(hit.rowKeys, undefined)
})

test('close scores and a blank query keep every result up to the limit', () => {
  for (const query of ['', 'list']) {
    for (const limit of [2, 4]) assert.equal(search(query, limit).tools.length, limit, `"${query}" with limit ${limit}`)
  }
  assert.equal(search('hypertask_tasks hypertask_comments list').tools.length, 2)
})

test('held-out phrases reach the expected tool and action first', () => {
  assert.equal(heldOutQueries.length, 24)
  for (const { query, tool, action, guidance: expected, forbidden = [] } of heldOutQueries) {
    const { tools: hits, guidance } = search(query)
    if (tool === null) {
      assert.deepEqual(hits, [], query)
      assert.ok(guidance.startsWith(expected), query)
      continue
    }
    assert.deepEqual([hits[0].name, hits[0].matchedActions], [tool, [action]], query)
    for (const { name, matchedActions } of hits) {
      for (const banned of forbidden) assert.ok(!matchedActions.includes(banned), `"${query}" offers ${name} ${banned}`)
    }
  }
})

test('row keys are fields the projection layer accepts', () => {
  const sources = { status: 'section', assignee: 'assignees', due: 'dueDate' }
  for (const [tool, action, legacyName] of [
    ['hypertask_tasks', 'list', 'hypertask_list_tasks'],
    ['hypertask_tasks', 'get', 'hypertask_get_tasks'],
    ['hypertask_projects', 'list', 'hypertask_list_projects'],
    ['hypertask_sections', 'list', 'hypertask_section'],
    ['hypertask_labels', 'list', 'hypertask_list_labels'],
    ['hypertask_agents', 'list', 'hypertask_list_agents'],
  ]) {
    const ticket = tool === 'hypertask_tasks'
    const fields = CODE_OUTPUTS[tool][action].keys.map((key) => ticket ? sources[key] ?? key : key)
    assert.doesNotThrow(() => assertToolProjection(legacyName, { fields }), `${tool}.${action}`)
    assert.throws(() => assertToolProjection(legacyName, { fields: ['nonsense'] }), /not known/, legacyName)
  }
})

test('a concise ticket read returns exactly the listed row keys', async () => {
  const tasks = tools.find((tool) => tool.name === 'hypertask_tasks')
  const result = await executeToolResult(tasks, { action: 'list', input: { project_id: 15 } }, 'token')
  assert.deepEqual(Object.keys(result.structuredContent.data.tasks[0]), [...CODE_OUTPUTS.hypertask_tasks.list.keys])
})

test('every listed key belongs to a real read action and survives the concise format', () => {
  const definitions = new Map(CONSOLIDATED_TOOL_DESCRIPTIONS.map((definition) => [definition.name, definition]))
  for (const [tool, outputs] of Object.entries(CODE_OUTPUTS)) {
    for (const [action, { path, keys }] of Object.entries(outputs)) {
      assert.equal(definitions.get(tool)?.actions[action]?.read_only, true, `${tool}.${action}`)
      if (keys.includes('ticket')) continue
      const row = Object.fromEntries(keys.map((key) => [key, 'value']))
      const collection = path.replace(/^data\.?/, '').replace('[]', '')
      const body = !collection ? row : { [collection]: path.endsWith('[]') ? [row] : row }
      const { data } = JSON.parse(formatToolResponse(JSON.stringify(body), 'concise', true, 20, 0, false))
      const shown = !collection ? data : path.endsWith('[]') ? data[collection][0] : data[collection]
      assert.deepEqual(Object.keys(shown), [...keys], `${tool}.${action}`)
    }
  }
})

test('the action index names every tool and action in at most 1,200 characters', () => {
  const index = buildCodeActionIndex()
  assert.ok(index.length <= 1200, `${index.length} characters`)
  const lines = new Map(index.split('\n').map((line) => line.split(': ')))
  for (const { name, actions } of CONSOLIDATED_TOOL_DESCRIPTIONS) {
    assert.deepEqual(lines.get(name.replace('hypertask_', ''))?.split(','), Object.keys(actions), name)
  }
})
