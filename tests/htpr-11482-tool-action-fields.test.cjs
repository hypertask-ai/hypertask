const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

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
const { appendAgentChatTools } = load('src/lib/mcp-server/tools/chat-inbox.tool.ts')
const { withMetaToolsOver } = load('src/lib/mcp-server/deferred-tools.ts')
const { searchCodeCatalog } = load('src/lib/mcp-server/code-search.ts')
const { appendCodeModeTools } = load('src/lib/mcp-server/code-mode.ts')
const { executeToolResult } = load('src/lib/mcp-server/tool-response.ts')
const { mcpUnauthorizedResponse } = load('src/lib/mcp-server/stateless-http.ts')

let dispatched = []
test.beforeEach(() => { dispatched = [] })
const catalog = selectMcpTools(resolvePortableTools(MCP_TOOLS).map((tool) => ({
  ...tool, execute: async (args) => { dispatched.push(args); return JSON.stringify({ success: true }) },
})), true, { agent: true }, CALLER_CATALOG_OPTIONS)
const visible = catalog.filter((tool) => !tool.hidden)

async function call(name, args, tools = catalog) {
  const { isError, content, structuredContent } = await executeToolResult(tools.find((tool) => tool.name === name), args, 'token')
  return { failed: isError === true, text: content[0].text, data: structuredContent }
}

test('a time report refuses fields that belong to other actions', async () => {
  for (const args of [{ input: { date: '2026-12-29' } }, { date: '2026-12-29' }]) {
    const { text } = await call('hypertask_time', { action: 'report', ...args })
    assert.match(text, /^Remove unsupported fields date from input;.* Use "from" and "to" \(YYYY-MM-DD\) for a date range\. Accepted fields: /)
  }
  for (const [field, value] of [['minutes', 5], ['note', 'x'], ['timezone_offset_minutes', 60]]) {
    const { text } = await call('hypertask_time', { action: 'report', input: { [field]: value } })
    assert.match(text, new RegExp(`^Remove unsupported fields ${field} from input;`))
  }
  assert.deepEqual(dispatched, [])
})

test('every time action passes its own fields on', async () => {
  for (const [action, input, expected] of [
    ['report', { project_id: 15, user_id: 'me', team: 'team-a', from: '2026-12-01', to: '2026-12-02', running: false, task_identifier: 'HTPR-1' }, { board: 15, user: 'me', team: 'team-a', from: '2026-12-01', to: '2026-12-02', running: false, task: 'HTPR-1' }],
    ['running', {}, {}],
    ['log', { task_identifier: 'HTPR-1', minutes: 5, note: 'x', date: '2026-12-01' }, { task: 'HTPR-1', minutes: 5, note: 'x', date: '2026-12-01' }],
  ]) {
    const { failed, text } = await call('hypertask_time', { action, input })
    assert.equal(failed, false, text)
    assert.deepEqual(dispatched.at(-1), { action, ...expected })
  }
})

test('the time report sends its team filter to the route', async () => {
  const { TimeService } = load('src/lib/mcp-server/lib/services/time.service.ts')
  const paths = []
  await new TimeService({ makeRequest: async (path) => { paths.push(path); return { success: true, entries: [] } } }).report({ board: 15, team: 'team-a' })
  assert.deepEqual(paths, ['/mcp/time/report?board=15&team=team-a'])
})

test('time refusals name the fields the caller sent', async () => {
  for (const [args, expected] of [
    [{ action: 'start' }, /^Change input\.task_identifier: task_identifier is required\./],
    [{ action: 'report', input: { project_id: 'abc' } }, /^Change input\.project_id: project_id must be a positive integer\./],
    [{ action: 'start', input: { task_identifier: 'HTPR-1', project_id: 'abc' } }, /^Remove unsupported fields project_id from input;/],
  ]) {
    assert.match((await call('hypertask_time', args)).text, expected)
  }
  assert.deepEqual(dispatched, [])
})

test('Code Mode search lists only the fields a time report takes', () => {
  const [top] = searchCodeCatalog(visible, 'time report for yesterday', 5).tools
  assert.deepEqual([top.name, top.matchedActions], ['hypertask_time', ['report']])
  assert.deepEqual(Object.keys(top.inputFields.report.fields).sort(), ['from', 'project_id', 'running', 'task_identifier', 'team', 'to', 'user_id'])
})

test('listing sections or reports refuses a title and still takes its own fields', async () => {
  for (const name of ['hypertask_sections', 'hypertask_reports']) {
    const { text } = await call(name, { action: 'list', input: { project_id: 15, title: 'Doing' } })
    assert.match(text, /^Remove unsupported fields title from input;/)
  }
  assert.deepEqual(dispatched, [])
  for (const [name, args] of [
    ['hypertask_reports', { action: 'list', input: { project_id: 15 } }],
    ['hypertask_sections', { action: 'list', input: { project_id: 15, include_hidden: true, role: 'done', fields: 'id' }, limit: 5 }],
    ['hypertask_sections', { action: 'create', input: { project_id: 15, title: 'Doing' } }],
  ]) {
    const { failed, text } = await call(name, args)
    assert.equal(failed, false, text)
  }
})

test('meta search and describe reach the agent chat tools', async () => {
  const served = withMetaToolsOver(await appendAgentChatTools(catalog, { agentId: 'agent-1', user: { id: 7 } }))
  const search = async (query) => JSON.parse((await call('hypertask_search_tools', { query }, served)).text).tools.map(({ name }) => name)
  const found = await search('chat')
  for (const name of ['hypertask_chat_inbox', 'hypertask_chat_reply']) assert.ok(found.includes(name), name)
  assert.equal((await search('reply to an agent chat message'))[0], 'hypertask_chat_reply')
  const described = JSON.parse((await call('hypertask_describe_tool', { name: 'hypertask_chat_reply' }, served)).text)
  assert.ok(described.inputSchema.properties.session_id)
})

test('only a rejected bearer token gets invalid_token in the challenge', async () => {
  const challenge = async (headers) => (await mcpUnauthorizedResponse(new Request('https://app.hypertask.ai/mcp', { headers }))).headers.get('WWW-Authenticate')
  const anonymous = await challenge({})
  assert.match(anonymous, /^Bearer realm="hypertask-mcp", resource_metadata="/)
  assert.doesNotMatch(anonymous, /error=/)
  assert.match(await challenge({ Authorization: 'Bearer rejected' }), /^Bearer realm="hypertask-mcp", error="invalid_token", resource_metadata="/)
})

test('a write refused by the query tool is not reported as a started call', async () => {
  const tools = await appendCodeModeTools(visible, 7, { agentId: 'agent-1' })
  const refused = await call('hypertask_code_query', { code: "return hypertask.tasks.create({ project_id: 15, title: 'x' })" }, tools)
  assert.match(refused.text, /was not started/)
  assert.doesNotMatch(refused.text, /Calls started/)
  assert.deepEqual(refused.data.calls, [])
  const mixed = await call('hypertask_code_query', { code: 'await hypertask.projects.list(); return hypertask.tasks.create({})' }, tools)
  assert.match(mixed.text, /Calls started: #1 hypertask_projects list ok\.$/m)
  assert.deepEqual(mixed.data.calls.map(({ index, ok }) => [index, ok]), [[1, true]])
})
