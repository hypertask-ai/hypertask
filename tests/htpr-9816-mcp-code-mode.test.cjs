const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')
const { CODE_MODE_LIMITS: limits } = loadModule('src/lib/mcp-server/code-sandbox.ts')
const { executeToolResult } = loadModule('src/lib/mcp-server/tool-response.ts')
const { selectMcpTools } = loadModule('src/lib/mcp-server/consolidated-tools.ts', {
  './utils/actAsAgent': { runAsAgent: async () => { throw new Error('Unexpected impersonation') } },
})
const SEARCH = 'hypertask_code_search', EXECUTE = 'hypertask_code_execute'
async function fixture({ enabled = true, role = 'write', slow = false, managementPermissions } = {}) {
  const state = { enabled, calls: [], labels: [], touched: [], release: null }
  const context = loadModule('src/lib/mcp/operationContext.ts')
  const auth = { user: { id: 985 }, agentId: 'agent-a', agentRole: role, teamScope: { teamId: 'team-a', accessBinding: 'fixture' } }
  const boards = [{ id: 15, teamId: 'team-a', agentId: 'agent-a' }, { id: 16, teamId: 'team-b', agentId: 'agent-a' }, { id: 17, teamId: 'team-a', agentId: 'other' }]
  function matches(board, where) {
    if (where.AND && !where.AND.every((clause) => matches(board, clause))) return false
    if (where.OR && !where.OR.some((clause) => matches(board, clause))) return false
    if (where.id !== undefined && where.id !== board.id) return false
    if (typeof where.teamId === 'string' && where.teamId !== board.teamId) return false
    const member = where.members?.some
    return !member || (member.agentId === board.agentId && member.status === 'Accepted' && member.agent.userId === 985 && member.agent.revokedAt === null)
  }
  const stubs = Object.fromEntries([
    '@/lib/constants/constants', '@/lib/agents/visibility', '@/utils/controllers/notifications/visibleInboxScope',
    '@/lib/agents/writingEnforcement', '@/lib/telemetry/savedWork', '@/utils/controllers/projects/archivedBoardTickets', './mappers',
    '@/lib/mcp/labelMessages', '@/lib/mcp/boards/sectionLookup', '@/utils/controllers/urls/extractUrlsFromContent',
    '@/lib/auth/session', '@/lib/auth/slimUserCookie', '@/lib/agentWebhooks/outbox',
  ].map((name) => [name, {}]))
  Object.assign(stubs, {
    '@/lib/flags': { isFeatureEnabled: async () => { if (state.enabled instanceof Error) throw state.enabled; return state.enabled } },
    '@/lib/planLimits': { isPlanLimitReachedError: () => false },
    '@/lib/prisma': { default: {
      project: { findFirst: async ({ where }) => boards.find((board) => matches(board, where)) ?? null },
      label: {
        findMany: async ({ where }) => { state.touched.push(where.projectId); return state.labels.filter((row) => row.projectId === where.projectId) },
        findFirst: async ({ where }) => state.labels.find((row) => row.projectId === where.projectId && row.value === where.value) ?? null,
        create: async ({ data }) => { state.touched.push(data.projectId); const row = { id: `label-${state.labels.length + 1}`, ...data }; state.labels.push(row); return row },
      },
    } },
    '@/lib/mcp/operationContext': context,
    '@/lib/auth/crossTeamContext': { crossTeamRequestFence: () => null },
    '@/lib/auth/agentScope': { agentScopeEnforced: () => true, recordAgentBoardScopeMiss() {} },
    '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (_request, error) => { throw error } },
    '@/lib/realtime/server': { broadcastBoardChange() {} },
    '@/utils/controllers/reports/reportService': { REPORT_CAPABILITIES: '' },
    '@/lib/agents/writing': { AgentWritingError: class extends Error {} },
    '@vercel/functions': { waitUntil() {} },
    '@/utils/controllers/activities/createLabelActivity': { default: () => {} },
    '@/lib/mcp/auth': { validateMcpAuth: async () => { throw new Error('Caller context lost') }, checkMcpRateLimit: async () => null },
    '@/lib/mcp/routeWrapper': {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async (request) => { const inherited = context.getMcpOperationContext(request)?.auth; assert.equal(inherited, auth); return inherited },
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
  })
  stubs['@/utils/controllers/projects/getAllIncludes'] = loadModule('src/utils/controllers/projects/getAllIncludes.ts', stubs)
  stubs['@/lib/mcp/tasks/services'] = loadModule('src/lib/mcp/tasks/services.ts', stubs)
  const handlers = loadModule('src/lib/mcp/operations/projects/[projectId]/labels/operation.ts', stubs)
  stubs['@/lib/mcp/operations'] = { executeMcpOperation: (request) => handlers[request.method](request, { params: Promise.resolve({ projectId: new URL(request.url).pathname.split('/')[3] }) }) }
  stubs['@/lib/mcp/directOperationClient'] = loadModule('src/lib/mcp/directOperationClient.ts', {
    ...stubs, './auth': stubs['@/lib/mcp/auth'], './operationContext': context, './operations': stubs['@/lib/mcp/operations'],
  })
  const raw = ['list', 'create'].map((action) => {
    const tool = loadModule(`src/lib/mcp-server/tools/${action}-label${action === 'list' ? 's' : ''}.tool.ts`, stubs)[`${action}Label${action === 'list' ? 's' : ''}Tool`]
    return { ...tool, execute: async (...args) => { state.calls.push(args); if (slow) await new Promise((resolve) => { state.release = resolve }); return tool.execute(...args) } }
  })
  const base = selectMcpTools(raw, true, { agent: true, agentRole: role, managementPermissions })
  const { appendCodeModeTools } = loadModule('src/lib/mcp-server/code-mode.ts', stubs)
  const tools = await appendCodeModeTools(base, 985)
  const invoke = (name, args = {}) => context.withMcpExecutionContext('caller-token', auth, () => executeToolResult(tools.find((tool) => tool.name === name), args, 'caller-token', { requestId: '9816', clientFingerprint: 'caller' }))
  return { state, base, tools, invoke, run: (code) => invoke(EXECUTE, { code }) }
}
function result(response) {
  assert.notEqual(response.isError, true, response.content[0]?.text)
  return response.structuredContent.result
}
const list = (projectId = 15) => `hypertask.call('hypertask_labels', { action: 'list', input: { project_id: ${projectId} } })`
test('access-risk rollout fails closed and stale tools refuse after flag off', async () => {
  const { default: flag } = loadModule('src/lib/flags/definitions/htpr-9816-mcp-code-mode.ts')
  assert.deepEqual([flag.kind, flag.defaultMode, flag.releaseRisk.highRisk, flag.releaseRisk.harmEvidence.harm], ['feature', 'OWNER_AND_QA', 'access', 'auth-bypass'])
  for (const enabled of [false, new Error('Flag store unavailable')]) {
    const f = await fixture({ enabled }); assert.equal(f.tools, f.base)
    assert.equal(f.tools.some((tool) => [SEARCH, EXECUTE].includes(tool.name)), false)
  }
  const f = await fixture(); f.state.enabled = false
  for (const name of [SEARCH, EXECUTE]) assert.equal((await f.invoke(name, name === EXECUTE ? { code: 'return 1' } : {})).isError, true)
  assert.equal(f.state.calls.length, 0)
})
test('authorized search and multi-step execution retain schemas, caller context and distinct write identities', async () => {
  const f = await fixture()
  const specs = (await f.invoke(SEARCH, { query: 'label', category: 'labels', limit: 1 })).structuredContent.tools
  assert.equal(specs[0].name, 'hypertask_labels'); assert.equal(specs[0].inputSchema.type, 'object')
  assert.deepEqual((await f.invoke(SEARCH, { category: 'tasks' })).structuredContent.tools, [])
  for (const tool of f.base) assert.equal(f.tools.find(({ name }) => name === tool.name), tool)
  assert.deepEqual(result(await f.run(`const before = await ${list()}; for (const name of ['One', 'Two']) await hypertask.call('hypertask_labels', { action: 'create', input: { project_id: 15, name } }); return [before.data.labels.length, (await ${list()}).data.labels.length];`)), [0, 2])
  assert.deepEqual(f.state.calls.map(([, token, invocation]) => [token, invocation.requestId]), [1, 2, 3, 4].map((index) => ['caller-token', `9816:code:${index}`]))
  assert.deepEqual(f.state.touched, [15, 15, 15, 15])
})
test('scope refusals preserve still-allowed search and execution', async () => {
  for (const projectId of [16, 17]) {
    const f = await fixture()
    for (const code of [`return ${list(projectId)}`, `return hypertask.call('hypertask_labels', { action: 'create', input: { project_id: ${projectId}, name: 'Denied' } })`]) assert.equal((await f.run(code)).isError, true)
    assert.deepEqual(f.state.touched, []); assert.deepEqual(result(await f.run(`return (await ${list()}).data.labels`)), [])
  }
  const f = await fixture({ role: 'read' })
  assert.doesNotMatch(JSON.stringify((await f.invoke(SEARCH)).structuredContent), /"create"/)
  assert.deepEqual(result(await f.run(`return (await ${list()}).data.labels`)), [])
  assert.equal((await f.run(`return hypertask.call('hypertask_labels', { action: 'create', input: { project_id: 15, name: 'Denied' } })`)).isError, true)
  const managed = await fixture({ managementPermissions: { management: ['read'] } })
  assert.deepEqual((await managed.invoke(SEARCH)).structuredContent.tools, []); assert.equal((await managed.run(`return ${list()}`)).isError, true)
})
for (const code of [
  'return process.env', 'return globalThis.process.env', 'return env', "return require('node:fs').readFileSync('/etc/passwd')",
  "return fs.readFileSync('/etc/passwd')", "return fetch('https://example.com')", "import fs from 'node:fs'; return fs",
  "return import('node:fs')", "return import('https://example.com/escape.js')", "return Function('return process')()", "return eval('process.env')",
  ...['(() => {})', 'hypertask.call', '(async () => {})', '(function* () {})', '(async function* () {})'].map((value) => `return ${value}.constructor('return process')()`),
  `const value = await ${list()}; return value.constructor.constructor('return process')()`,
  "try { await hypertask.call('missing') } catch (error) { return error.constructor.constructor('return process')() }",
  'hypertask.call = () => 1; return hypertask.call()',
  `return hypertask.call('${EXECUTE}', { code: 'return 1' })`, `return hypertask.call('${SEARCH}')`,
  "return hypertask.call('hypertask_list_labels', { project_id: 15 })", "return hypertask.call('missing')",
  "return hypertask.call('hypertask_labels', { action: 'list', input: { project_id: 'bad' } })",
  "return hypertask.call('hypertask_labels', { action: 'delete', input: {} })",
  "const values = []; for (;;) values.push('x'.repeat(100000))", `return 'x'.repeat(${limits.maxJsonLength + 1})`,
  `return hypertask.call('hypertask_labels', { action: 'list', input: { payload: 'x'.repeat(${limits.maxJsonLength}) } })`,
  ' '.repeat(limits.maxCodeLength + 1), 'function recurse() { return recurse() } return recurse()',
]) test(`sandbox refuses ${code.slice(0, 100)}`, async () => {
  const f = await fixture(); const response = await f.run(code)
  assert.equal(response.isError, true); assert.doesNotMatch(response.content[0].text, /caller-token/)
  assert.equal(f.state.calls.length, code.startsWith('const value = await') ? 1 : 0)
  assert.equal(result(await f.run('return 42')), 42)
})
test('host globals are absent, the bridge is frozen, and invocations cannot share mutations', async () => {
  const f = await fixture()
  assert.deepEqual(result(await f.run(`return ['process', 'require', 'fetch', 'fs', 'env', 'Buffer', 'module', 'WebAssembly', 'XMLHttpRequest', '__call'].map(key => typeof globalThis[key])`)), Array(10).fill('undefined'))
  assert.deepEqual(result(await f.run('return [Object.isFrozen(hypertask), Object.isFrozen(hypertask.call), Object.getPrototypeOf(hypertask), Object.getPrototypeOf(globalThis), typeof bridge]')), [true, true, null, null, 'undefined'])
  result(await f.run("globalThis.secret = 'prior'; Object.prototype.leaked = true; return true"))
  assert.deepEqual(result(await f.run('return [typeof secret, typeof ({}).leaked]')), ['undefined', 'undefined'])
})
for (const code of ['while (true) {}', `await ${list()}; while (true) {}`, 'while (true) await Promise.resolve()', 'await new Promise(() => {})']) {
  test(`deadline stops ${code}`, { timeout: limits.timeoutMs + 10_000 }, async () => {
    const f = await fixture(); const started = Date.now()
    assert.equal((await f.run(code)).isError, true); assert.ok(Date.now() - started < limits.timeoutMs + 5000)
    assert.equal(result(await f.run('return 42')), 42)
  })
}
test('call cap allows the exact limit and refuses excess concurrent calls', async () => {
  const f = await fixture()
  assert.equal(result(await f.run(`for (let i = 0; i < ${limits.maxCalls}; i++) await ${list()}; return true`)), true)
  assert.equal(f.state.calls.length, limits.maxCalls)
  f.state.calls.length = 0
  assert.equal((await f.run(`return Promise.all(Array.from({ length: ${limits.maxCalls + 1} }, () => ${list()}))`)).isError, true)
  assert.ok(f.state.calls.length <= limits.maxCalls)
})
test('timeout abandons queued calls and safely handles late results', { timeout: limits.timeoutMs + 10_000 }, async () => {
  const f = await fixture({ slow: true })
  assert.equal((await f.run(`return Promise.all([1, 2].map(() => ${list()}))`)).isError, true)
  assert.equal(f.state.calls.length, 1); f.state.release(); await new Promise(setImmediate)
  assert.equal(f.state.calls.length, 1)
})
