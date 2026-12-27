const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')
const { loader } = require('./htpr-6927-fixtures.cjs')

const DEFAULT_MAX_BYTES = 60_000
const TASKS_MAX_BYTES = 12_000
const LEAN_MAX_BYTES = 4_096
const CODE_MODE_TOOLS = ['hypertask_code_search', 'hypertask_code_execute', 'hypertask_code_query']
const stubs = {
  'server-only': {},
  '@/lib/prisma': { __esModule: true, default: {} },
  '@/lib/auth/getSessionUser': { getSessionUser: async () => null },
}
const { MCP_TOOLS } = loadModule('src/lib/mcp-server/tools/index.ts', stubs)
const { mcpHandler } = loader({
  'server-only': {},
  './tools': { MCP_TOOLS },
  '@/lib/mcp/auth': { extractBearerToken: () => 'fixture', validateMcpAuth: async () => ({ user: { id: 7 } }) },
  '@/lib/aiFeedback/automatic': { observeFeedbackTools: (tools) => tools, queueAiFeedback: () => {} },
  '@/lib/telemetry/mcpSseAnalytics': { recordLegacyMcpRequest: () => {} },
  '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }),
})('src/lib/mcp-server/handler.ts')

async function listTools(url, headers = {}) {
  const response = await mcpHandler(new Request(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }))
  const text = await response.text()
  assert.equal(response.status, 200, text.slice(0, 500))
  const body = JSON.parse(text)
  assert.equal(body.error, undefined)
  return { bytes: Buffer.byteLength(text), tools: body.result.tools }
}

test('default tools/list keeps every full schema inside its byte budget', async (context) => {
  const { bytes, tools } = await listTools('https://x.invalid/mcp')
  context.diagnostic(`default tools/list: ${bytes} bytes, ${tools.length} tools`)
  const tasks = tools.find(({ name }) => name === 'hypertask_tasks')
  const tasksBytes = Buffer.byteLength(JSON.stringify(tasks))
  assert.ok(tasks.inputSchema.properties.input.anyOf.length > 1)
  assert.ok(tasksBytes <= TASKS_MAX_BYTES, `hypertask_tasks is ${tasksBytes} bytes, over ${TASKS_MAX_BYTES}`)
  assert.deepEqual(tools.slice(-3).map(({ name }) => name), CODE_MODE_TOOLS)
  assert.ok(bytes <= DEFAULT_MAX_BYTES, `default tools/list is ${bytes} bytes, over ${DEFAULT_MAX_BYTES}`)
})

test('every field an action lists is defined by the action or by the shared fields', async () => {
  const { tools } = await listTools('https://x.invalid/mcp')
  for (const { name, inputSchema } of tools) {
    const { properties: shared, anyOf = [] } = inputSchema.properties.input ?? {}
    for (const variant of anyOf) for (const [field, own] of Object.entries(variant.properties ?? {})) {
      assert.ok(Object.keys({ ...shared[field], ...own }).length > 0, `${name}/${variant.title}/${field}`)
    }
  }
})

test('the short list still names every action and every field of the full catalog', async () => {
  const load = (file) => loadModule(file, stubs, { cache })
  const cache = new Map()
  const { resolvePortableTools } = load('src/lib/mcp-server/listQueryContract.ts')
  const { CALLER_CATALOG_OPTIONS, selectMcpTools } = load('src/lib/mcp-server/consolidated-tools.ts')
  const full = selectMcpTools(resolvePortableTools(MCP_TOOLS), true, { actAsAgent: true }, CALLER_CATALOG_OPTIONS).filter((tool) => !tool.hidden)
  const { tools } = await listTools('https://x.invalid/mcp')
  for (const { name, description, inputSchema } of full) {
    const listed = tools.find((tool) => tool.name === name)
    assert.equal(listed.description, description)
    const { action, input } = listed.inputSchema.properties
    assert.deepEqual(action.enum, inputSchema.properties.action.enum, name)
    for (const variant of inputSchema.properties.input.anyOf) {
      const matches = input.anyOf.filter(({ title }) => title.split('|').includes(variant.title))
      assert.equal(matches.length, 1, `${name}/${variant.title}`)
      assert.deepEqual(Object.keys(matches[0].properties ?? input.properties).sort(), Object.keys(variant.properties).sort(), `${name}/${variant.title}`)
      assert.deepEqual(matches[0].required ?? [], variant.required ?? [], `${name}/${variant.title}`)
    }
  }
})

test('feedback status is listed as an HTTP status code', async () => {
  const { tools } = await listTools('https://x.invalid/mcp')
  const { input } = tools.find(({ name }) => name === 'hypertask_report_feedback').inputSchema.properties
  const [report] = input.anyOf
  assert.equal((report.properties ?? input.properties).status.description, 'HTTP status code (100 to 599)')
})

for (const [label, url, headers] of [
  ['?mode=code', 'https://x.invalid/mcp?mode=code', {}],
  ['X-MCP-Mode: code', 'https://x.invalid/mcp', { 'X-MCP-Mode': 'code' }],
]) test(`${label} tools/list stays inside the lean byte budget`, async (context) => {
  const { bytes, tools } = await listTools(url, headers)
  context.diagnostic(`${label} tools/list: ${bytes} bytes`)
  assert.deepEqual(tools.map(({ name }) => name), CODE_MODE_TOOLS)
  for (const tool of tools) assert.ok(Object.keys(tool.inputSchema.properties).length > 0, tool.name)
  assert.ok(bytes <= LEAN_MAX_BYTES, `${label} tools/list is ${bytes} bytes, over ${LEAN_MAX_BYTES}`)
})
