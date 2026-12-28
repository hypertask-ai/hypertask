const test = require('node:test')
const assert = require('node:assert/strict')
const Ajv = require('ajv')
const addFormats = require('ajv-formats')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const { loader } = require('./htpr-6927-fixtures.cjs')

const CATALOG_BYTES = 60_000
const DESCRIPTION_CHARACTERS = 2_048
const HINTS = ['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint']
const READ_VERBS = ['list', 'get', 'search', 'status', 'versions', 'hello', 'running', 'members', 'velocity', 'context', 'tree', 'next']
const WRITE_VERBS = [
  'create', 'update', 'delete', 'archive', 'unarchive', 'move', 'move_task', 'assign', 'revoke', 'start', 'stop', 'publish',
  'send', 'test', 'apply', 'restore', 'add', 'set', 'share', 'link', 'unlink', 'mint', 'rotate', 'replay', 'import', 'attach',
]
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const ADDITIVE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
const DESTRUCTIVE = { ...ADDITIVE, destructiveHint: true }
const EXPECTED = {
  hypertask_search: READ,
  hypertask_attachments: { ...ADDITIVE, openWorldHint: true },
  hypertask_custom_fields: DESTRUCTIVE,
  hypertask_decisions: DESTRUCTIVE,
  hypertask_labels: ADDITIVE,
  hypertask_report_feedback: ADDITIVE,
  hypertask_time: ADDITIVE,
  hypertask_user_context: DESTRUCTIVE,
  hypertask_agents: DESTRUCTIVE,
  hypertask_comments: DESTRUCTIVE,
  hypertask_drafts: DESTRUCTIVE,
  hypertask_inbox: DESTRUCTIVE,
  hypertask_pages: DESTRUCTIVE,
  hypertask_projects: DESTRUCTIVE,
  hypertask_reports: DESTRUCTIVE,
  hypertask_sections: DESTRUCTIVE,
  hypertask_skills: { ...DESTRUCTIVE, openWorldHint: true },
  hypertask_tasks: DESTRUCTIVE,
  hypertask_tokens: DESTRUCTIVE,
  hypertask_views: DESTRUCTIVE,
  hypertask_webhooks: { ...DESTRUCTIVE, openWorldHint: true },
}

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
const { selectMcpTools } = load('src/lib/mcp-server/consolidated-tools.ts')
const { CONSOLIDATED_TOOL_DESCRIPTIONS: definitions } = load('src/lib/mcp-server/config/consolidated-descriptions.ts')
const { READ_ONLY_ACTIONS_BY_TOOL, isConsolidatedActionReadOnly, resolveToolAnnotations } = load('src/lib/mcp-server/tool-annotations.ts')
const { appendAgentChatTools } = load('src/lib/mcp-server/tools/chat-inbox.tool.ts')
const { appendCodeModeTools } = load('src/lib/mcp-server/code-mode.ts')
const { mcpHandler } = loader({
  'server-only': {},
  './tools': { MCP_TOOLS },
  '@/lib/mcp/auth': { extractBearerToken: () => 'fixture', validateMcpAuth: async () => ({ user: { id: 7 } }) },
  '@/lib/aiFeedback/automatic': { observeFeedbackTools: (tools) => tools, queueAiFeedback: () => {} },
  '@/lib/telemetry/mcpSseAnalytics': { recordLegacyMcpRequest: () => {} },
  '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }),
})('src/lib/mcp-server/handler.ts')

const visibleTools = (caller) => selectMcpTools(resolvePortableTools(MCP_TOOLS), true, caller).filter((tool) => !tool.hidden)

async function listCatalog() {
  const response = await mcpHandler(new Request('https://x.invalid/mcp', {
    method: 'POST',
    headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }))
  const text = await response.text()
  assert.equal(response.status, 200, text.slice(0, 500))
  return { bytes: Buffer.byteLength(text), tools: JSON.parse(text).result.tools }
}

test('every catalog action is classified, and no classification outlives its action', () => {
  assert.deepEqual(Object.keys(READ_ONLY_ACTIONS_BY_TOOL).sort(), definitions.map(({ name }) => name).sort())
  for (const { name, actions } of definitions) {
    const catalog = Object.fromEntries(Object.entries(actions).map(([action, { read_only }]) => [action, read_only]))
    assert.deepEqual({ ...READ_ONLY_ACTIONS_BY_TOOL[name] }, catalog, name)
  }
})

test('read verbs are read-only and write verbs never are', () => {
  for (const { name, actions } of definitions) {
    for (const action of Object.keys(actions)) {
      if (READ_VERBS.includes(action)) assert.equal(isConsolidatedActionReadOnly(name, action), true, `${name}.${action}`)
      if (WRITE_VERBS.includes(action)) assert.equal(isConsolidatedActionReadOnly(name, action), false, `${name}.${action}`)
    }
  }
})

test('look-alike action names keep their own classification', () => {
  for (const [name, action, expected] of [
    ['hypertask_time', 'report', true], ['hypertask_report_feedback', 'report', false],
    ['hypertask_tasks', 'links', true], ['hypertask_tasks', 'link', false],
    ['hypertask_tasks', 'share_state', true], ['hypertask_tasks', 'share', false],
    ['hypertask_time', 'status', true], ['hypertask_reports', 'status_update', false],
  ]) assert.equal(isConsolidatedActionReadOnly(name, action), expected, `${name}.${action}`)
})

test('unknown tools and actions are never read-only', () => {
  for (const [name, action] of [
    ['hypertask_tasks', 'unknown'], ['hypertask_unknown', 'list'], ['hypertask_tasks', 'constructor'],
    ['constructor', 'name'], ['hypertask_code_execute', 'list'], ['hypertask_tasks', ''],
  ]) assert.equal(isConsolidatedActionReadOnly(name, action), false, `${name}.${action}`)
  assert.equal(resolveToolAnnotations('hypertask_search', ['tasks', 'unknown']).readOnlyHint, false)
  assert.throws(() => resolveToolAnnotations('hypertask_unknown'), /Missing action classification/)
  assert.throws(() => resolveToolAnnotations('hypertask_search', []), /Missing action classification/)
})

test('each consolidated tool advertises the hints its actions earn', () => {
  const tools = visibleTools({})
  assert.deepEqual(tools.map(({ name }) => name).sort(), Object.keys(EXPECTED).sort())
  for (const { name, annotations } of tools) {
    assert.deepEqual({ ...annotations }, EXPECTED[name], name)
    assert.deepEqual({ ...resolveToolAnnotations(name) }, EXPECTED[name], name)
  }
})

test('hints follow the actions a read-only agent can still call', () => {
  const tools = visibleTools({ agent: true, agentRole: 'read' })
  assert.ok(tools.some(({ name }) => name === 'hypertask_tasks'))
  for (const { name, annotations } of tools) {
    assert.deepEqual({ ...annotations }, name === 'hypertask_report_feedback' ? ADDITIVE : READ, name)
  }
})

test('discovery tools are read-only and Code Mode execution is open-world', () => {
  for (const name of ['hypertask_search_tools', 'hypertask_describe_tool', 'hypertask_code_search']) {
    assert.deepEqual({ ...resolveToolAnnotations(name) }, READ, name)
  }
  assert.deepEqual({ ...resolveToolAnnotations('hypertask_code_execute') }, { ...DESTRUCTIVE, openWorldHint: true })
})

test('every served tool, chat and Code Mode included, takes all four hints from the one table', async () => {
  const served = await appendCodeModeTools(await appendAgentChatTools(visibleTools({}), { agentId: 'agent-a' }), 7)
  const names = served.map(({ name }) => name)
  const extras = ['chat_inbox', 'chat_reply', 'code_search', 'code_execute', 'code_query'].map((name) => `hypertask_${name}`)
  assert.deepEqual(names.toSorted(), [...Object.keys(EXPECTED), ...extras].sort())
  for (const { name, annotations } of served) {
    assert.deepEqual(Object.keys(annotations).sort(), HINTS, name)
    assert.deepEqual({ ...annotations }, { ...resolveToolAnnotations(name) }, name)
  }
  for (const name of ['hypertask_chat_inbox', 'hypertask_chat_reply']) {
    assert.deepEqual({ ...resolveToolAnnotations(name) }, { ...ADDITIVE, idempotentHint: true }, name)
  }
})

test('the served catalog fits Claude Tool Search and stays under 60 KB', async (context) => {
  const { bytes, tools } = await listCatalog()
  context.diagnostic(`tools/list: ${bytes} bytes, ${tools.length} tools`)
  assert.ok(bytes < CATALOG_BYTES, `tools/list is ${bytes} bytes, limit ${CATALOG_BYTES}`)
  const ajv = addFormats(new Ajv({ strict: false }))
  for (const { name, description, inputSchema, annotations } of tools) {
    assert.match(name, /^[a-zA-Z0-9_-]{1,64}$/)
    assert.ok(description.length > 0 && description.length <= DESCRIPTION_CHARACTERS, `${name}: ${description.length} characters`)
    assert.equal(inputSchema.type, 'object', name)
    for (const keyword of ['anyOf', 'oneOf', 'allOf']) assert.equal(keyword in inputSchema, false, `${name} has a top-level ${keyword}`)
    assert.doesNotThrow(() => ajv.compile(inputSchema), name)
    assert.deepEqual(Object.keys(annotations).sort(), HINTS, name)
    if (name in EXPECTED) assert.deepEqual(annotations, EXPECTED[name], name)
  }
})
