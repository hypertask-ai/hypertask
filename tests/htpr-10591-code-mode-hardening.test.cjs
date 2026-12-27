const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')
const quickjs = require('quickjs-emscripten-core')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const SEARCH = 'hypertask_code_search', EXECUTE = 'hypertask_code_execute', QUERY = 'hypertask_code_query'
const state = { enabled: true, loads: 0, failNextLoad: false, calls: [] }
const loadSandbox = () => loadModule('src/lib/mcp-server/code-sandbox.ts', {
  'quickjs-emscripten-core': {
    ...quickjs,
    newQuickJSWASMModuleFromVariant: (variant) => {
      state.loads++
      if (state.failNextLoad) { state.failNextLoad = false; return Promise.reject(new Error('wasm load failed')) }
      return quickjs.newQuickJSWASMModuleFromVariant(variant)
    },
  },
})
const sandbox = loadSandbox()
const { appendCodeModeTools, isLeanCodeModeRequest } = loadModule('src/lib/mcp-server/code-mode.ts', {
  '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': () => { if (state.enabled instanceof Error) throw state.enabled; return state.enabled } }),
  './code-sandbox': sandbox,
})
const tool = (name, extra = {}) => ({
  name,
  description: `${name} fixture`,
  parameters: z.object({ value: z.string().default('') }),
  execute: async (args) => { state.calls.push([name, args]); return JSON.stringify({ tool: name, value: args.value }) },
  ...extra,
})
const tools = Object.freeze([tool('hypertask_echo'), tool('hypertask_labels'), tool('hypertask_secret', { hidden: true })])
const run = async (code) => JSON.parse(await (await appendCodeModeTools(tools, 1, { lean: true }))[1].execute({ code }, 'caller-token', { requestId: 'r' })).result
const refuses = (code, pattern) => assert.rejects(run(code), pattern)

test.beforeEach(() => { state.enabled = true; state.calls.length = 0 })

test('lean mode lists only the three Code Mode tools while keeping the caller catalog callable', async () => {
  const lean = await appendCodeModeTools(tools, 1, { lean: true })
  assert.deepEqual(lean.map(({ name }) => name), [SEARCH, EXECUTE, QUERY])
  const found = JSON.parse(await lean[0].execute({ query: 'echo' })).tools.map(({ name }) => name)
  assert.ok(found.includes('hypertask_echo'))
  assert.equal(JSON.stringify(JSON.parse(await lean[0].execute({ query: 'secret' }))).includes('hypertask_secret'), false)
  assert.deepEqual(await run("return hypertask.call('hypertask_echo', { value: 'hi' })"), { tool: 'hypertask_echo', value: 'hi' })
  assert.deepEqual(state.calls, [['hypertask_echo', { value: 'hi' }]])
  const full = await appendCodeModeTools(tools, 1)
  assert.deepEqual(full.map(({ name }) => name), [...tools.map(({ name }) => name), SEARCH, EXECUTE, QUERY])
})

test('lean mode falls back to the unchanged tool list when the flag is off or unreadable', async () => {
  for (const enabled of [false, new Error('flag store down')]) {
    state.enabled = enabled
    assert.equal(await appendCodeModeTools(tools, 1, { lean: true }), tools)
  }
})

test('isLeanCodeModeRequest reads the mode query or the X-MCP-Mode header', () => {
  assert.equal(isLeanCodeModeRequest(new Request('https://x.invalid/mcp?mode=code')), true)
  assert.equal(isLeanCodeModeRequest(new Request('https://x.invalid/mcp?mode=CODE')), true)
  assert.equal(isLeanCodeModeRequest(new Request('https://x.invalid/mcp', { headers: { 'x-mcp-mode': 'Code' } })), true)
  assert.equal(isLeanCodeModeRequest(new Request('https://x.invalid/mcp', { headers: { 'X-MCP-Mode': 'code' } })), true)
  assert.equal(isLeanCodeModeRequest(new Request('https://x.invalid/mcp')), false)
  assert.equal(isLeanCodeModeRequest(new Request('https://x.invalid/mcp?mode=full', { headers: { 'X-MCP-Mode': 'full' } })), false)
})

test('the WASM module loads once per process, recovers from a failed load, and never shares globals', async () => {
  const fresh = loadSandbox()
  const call = async () => null
  const before = state.loads
  state.failNextLoad = true
  await assert.rejects(fresh.executeCodeSandbox('return 1', call), /wasm load failed/)
  assert.equal(await fresh.executeCodeSandbox("globalThis.leaked = 1; Object.prototype.polluted = 1; return typeof leaked", call), 'number')
  assert.deepEqual(await fresh.executeCodeSandbox('return [typeof globalThis.leaked, typeof ({}).polluted]', call), ['undefined', 'undefined'])
  assert.equal(state.loads - before, 2)
})

for (const code of ['eval', 'Function', '(() => {}).constructor', '(async () => {}).constructor', '(function* () {}).constructor']) {
  test(`sandbox refuses dynamic code through ${code}`, async () => {
    await refuses(`return ${code}('return 1')()`, /not a function/)
  })
}

test('the host bridge is gone and the hypertask binding is frozen', async () => {
  assert.equal(await run('return typeof globalThis.__call'), 'undefined')
  assert.deepEqual(await run("globalThis.__call = () => 'fake'; return hypertask.call('hypertask_echo', { value: 'real' })"), { tool: 'hypertask_echo', value: 'real' })
  for (const code of ['hypertask.call = () => 1', 'hypertask.extra = 1', 'hypertask.call.extra = 1', 'globalThis.hypertask = {}', 'delete globalThis.hypertask']) {
    await refuses(code, /read-only|not extensible|could not delete|not configurable/)
  }
  assert.deepEqual(await run('return [Object.isFrozen(hypertask), Object.isFrozen(hypertask.call)]'), [true, true])
})

test('sandbox refuses recursive Code Mode, hidden tools and foreign tools without dispatching', async () => {
  for (const name of [EXECUTE, SEARCH]) await refuses(`return hypertask.call('${name}', { code: 'return 1' })`, /Recursive Code Mode calls are not allowed/)
  for (const name of ['hypertask_secret', 'hypertask_foreign']) await refuses(`return hypertask.call('${name}', {})`, /Tool is unavailable for this caller/)
  assert.deepEqual(state.calls, [])
})

test('sandbox enforces the call cap and the code length cap', async () => {
  const { maxCalls, maxCodeLength } = sandbox.CODE_MODE_LIMITS
  assert.equal(await run(`for (let i = 0; i < ${maxCalls}; i++) await hypertask.call('hypertask_echo', {}); return true`), true)
  state.calls.length = 0
  await refuses(`for (let i = 0; i <= ${maxCalls}; i++) await hypertask.call('hypertask_echo', {}); return true`, /Code Mode tool call limit exceeded/)
  assert.equal(state.calls.length, maxCalls)
  await assert.rejects(sandbox.executeCodeSandbox(' '.repeat(maxCodeLength + 1), async () => null), /Code Mode script is too long/)
  assert.equal(await run('return 42'), 42)
})

test('the MCP handler serves the lean list for ?mode=code and X-MCP-Mode, and the full list otherwise', async () => {
  const { loader } = require('./htpr-6927-fixtures.cjs')
  const stubs = { 'server-only': {}, '@/lib/prisma': { __esModule: true, default: {} }, '@/lib/auth/getSessionUser': { getSessionUser: async () => null } }
  const options = { cache: new Map() }
  const { MCP_TOOLS } = loadModule('src/lib/mcp-server/tools/index.ts', stubs, options)
  const { mcpHandler } = loader({
    'server-only': {},
    './tools': { MCP_TOOLS: loadModule('src/lib/mcp-server/listQueryContract.ts', stubs, options).resolvePortableTools(MCP_TOOLS) },
    '@/lib/mcp/auth': { extractBearerToken: () => 'fixture', validateMcpAuth: async () => ({ user: { id: 7 } }) },
    '@/lib/aiFeedback/automatic': { observeFeedbackTools: (list) => list, queueAiFeedback: () => {} },
    '@/lib/telemetry/mcpSseAnalytics': { recordLegacyMcpRequest: () => {} },
    '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }),
    './mcp-http': { handleMcpHttp: async (_request, { tools: served }) => Response.json(served.filter((entry) => !entry.hidden).map(({ name }) => name)) },
  })('src/lib/mcp-server/handler.ts')
  const names = async (url, headers = {}) => (await mcpHandler(new Request(url, { method: 'POST', body: '{}', headers: { Authorization: 'Bearer fixture', ...headers } }))).json()
  assert.deepEqual(await names('https://x.invalid/mcp?mode=code'), [SEARCH, EXECUTE, QUERY])
  assert.deepEqual(await names('https://x.invalid/mcp', { 'X-MCP-Mode': 'code' }), [SEARCH, EXECUTE, QUERY])
  const full = await names('https://x.invalid/mcp')
  assert.ok(full.length > 2 && full.includes('hypertask_tasks'))
  assert.deepEqual(full.slice(-3), [SEARCH, EXECUTE, QUERY])
})

test('the real MCP HTTP handler lists exactly the three Code Mode tools with full input schemas for ?mode=code', async () => {
  const { handleMcpHttp } = loadModule('src/lib/mcp-server/mcp-http.ts', { 'server-only': {}, '@/lib/mcp/auth': { extractBearerToken: () => 'fixture' } })
  const lean = await appendCodeModeTools(tools, 1, { lean: true })
  const response = await handleMcpHttp(new Request('https://x.invalid/mcp?mode=code', {
    method: 'POST',
    headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }), { authenticate: async () => ({ token: 'fixture', clientId: '7', scopes: [] }), tools: lean })
  const { result } = await response.json()
  assert.deepEqual(result.tools.map((entry) => entry.name), [SEARCH, EXECUTE, QUERY])
  const [search, execute] = result.tools
  for (const key of ['query', 'category', 'limit']) assert.ok(key in search.inputSchema.properties, key)
  assert.ok('code' in execute.inputSchema.properties)
  assert.ok(execute.inputSchema.required.includes('code'))
})
