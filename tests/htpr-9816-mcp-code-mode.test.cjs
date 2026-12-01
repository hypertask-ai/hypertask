const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')
const { loadModule } = require('./helpers/loadModule.cjs')

const FLAG = 'htpr-9816-mcp-code-mode'
const SEARCH = 'hypertask_code_search'
const EXECUTE = 'hypertask_code_execute'
const { CODE_MODE_LIMITS } = loadModule('src/lib/mcp-server/code-sandbox.ts')
const { executeToolResult } = loadModule('src/lib/mcp-server/tool-response.ts')
const flags = (enabled) => ({ isFeatureEnabled: async (key) => key === FLAG ? enabled() : true })
const transportStubs = {
  '@/lib/aiFeedback/automatic': { queueAiFeedback() {} },
  '@/lib/aiFeedback/clientInfo': { rememberFeedbackClient() {} },
  '@/lib/aiFeedback/input': { feedbackClient: () => 'test' },
  './resource-url': { getMcpRequestOrigin: async () => undefined },
}
const { handleStatelessMcpRequest } = loadModule('src/lib/mcp-server/stateless-http.ts', transportStubs)
const { selectMcpTools } = loadModule('src/lib/mcp-server/consolidated-tools.ts', {
  './utils/actAsAgent': { runAsAgent: async () => { throw new Error('Unexpected impersonation') } },
})

async function fixture({ enabled = true, caller = {}, slow = false } = {}) {
  const state = { enabled, calls: [], title: 'Before', release: null }
  const raw = [
    {
      name: 'hypertask_list_tasks',
      description: 'List tasks on a board.',
      parameters: z.object({ project_id: z.number().int().positive() }).strict(),
      execute: async (args, token, invocation) => {
        state.calls.push({ name: 'list', args, token, invocation })
        if (slow) await new Promise((resolve) => { state.release = resolve })
        return JSON.stringify({ tasks: [{ id: 101, title: state.title }] })
      },
    },
    {
      name: 'hypertask_update_task',
      description: 'Update a task title.',
      parameters: z.object({ task_id: z.number().int().positive(), title: z.string().min(1) }).strict(),
      execute: async (args, token, invocation) => {
        state.calls.push({ name: 'update', args, token, invocation })
        state.title = args.title
        return JSON.stringify({ id: args.task_id, title: state.title })
      },
    },
  ]
  const base = selectMcpTools(raw, true, caller)
  const { appendCodeModeTools } = loadModule('src/lib/mcp-server/code-mode.ts', { '@/lib/flags': flags(() => state.enabled) })
  const tools = await appendCodeModeTools(base, 985)
  const invoke = (name, args = {}) => executeToolResult(tools.find((tool) => tool.name === name), args, 'caller-token', {
    requestId: 'request-9816', clientFingerprint: 'caller-fingerprint', sessionId: 'session-9816',
  })
  const run = (code) => invoke(EXECUTE, { code })
  return { state, base, tools, invoke, run, appendCodeModeTools }
}

function result(response) {
  assert.notEqual(response.isError, true, response.content[0]?.text)
  return response.structuredContent
}

async function rpc(tools, method, params = {}) {
  const response = await handleStatelessMcpRequest(new Request('https://mcp.hypertask.ai/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9816, method, params }),
  }), { token: 'caller-token', clientId: '985' }, tools)
  return response.json()
}

test('the access-risk feature ships to Owner and QA', () => {
  const { default: definition } = loadModule('src/lib/flags/definitions/htpr-9816-mcp-code-mode.ts')
  assert.equal(definition.key, FLAG)
  assert.equal(definition.kind, 'feature')
  assert.equal(definition.defaultMode, 'OWNER_AND_QA')
  assert.equal(definition.releaseRisk.highRisk, 'access')
  assert.equal(definition.releaseRisk.harmEvidence.harm, 'auth-bypass')
})

test('flag off preserves the exact existing catalog and refuses Code Mode over MCP', async () => {
  const f = await fixture({ enabled: false })
  assert.equal(f.tools, f.base)
  const list = await rpc(f.tools, 'tools/list')
  assert.equal(list.result.tools.some((tool) => [SEARCH, EXECUTE].includes(tool.name)), false)
  for (const name of [SEARCH, EXECUTE]) {
    const response = await rpc(f.tools, 'tools/call', { name, arguments: { code: 'return 1' } })
    assert.ok(response.error || response.result?.isError)
  }
  assert.equal(f.state.calls.length, 0)
})

test('flag lookup failures hide the tools and stale executors refuse after flag off', async () => {
  const f = await fixture()
  const { appendCodeModeTools } = loadModule('src/lib/mcp-server/code-mode.ts', {
    '@/lib/flags': { isFeatureEnabled: async () => { throw new Error('Flag store unavailable') } },
  })
  assert.equal(await appendCodeModeTools(f.base, 985), f.base)
  f.state.enabled = false
  for (const name of [SEARCH, EXECUTE]) {
    const response = await f.invoke(name, name === EXECUTE ? { code: 'return 1' } : {})
    assert.equal(response.isError, true)
    assert.match(response.content[0].text, /unavailable/)
  }
  assert.equal(f.state.calls.length, 0)
})

test('flag on advertises both tools with schemas, without changing existing tools', async () => {
  const f = await fixture()
  const list = await rpc(f.tools, 'tools/list')
  for (const name of [SEARCH, EXECUTE]) {
    const tool = list.result.tools.find((tool) => tool.name === name)
    assert.equal(tool.inputSchema.type, 'object')
    assert.ok(tool.outputSchema)
  }
  for (const original of f.base) assert.equal(f.tools.find((tool) => tool.name === original.name), original)
  const off = await fixture({ enabled: false })
  const args = { action: 'list', input: { project_id: 15 } }
  assert.deepEqual(await f.invoke('hypertask_tasks', args), await off.invoke('hypertask_tasks', args))
})

test('search returns matching scoped operation specs with usable schemas and resource filters', async () => {
  const f = await fixture()
  const specs = result(await f.invoke(SEARCH, { query: 'task', category: 'tasks', limit: 1 })).tools
  assert.equal(specs.length, 1)
  assert.equal(specs[0].name, 'hypertask_tasks')
  assert.equal(typeof specs[0].description, 'string')
  assert.equal(specs[0].inputSchema.type, 'object')
  assert.ok(specs[0].inputSchema.properties.action)
  assert.deepEqual(result(await f.invoke(SEARCH, { query: 'no-such-operation-9816' })).tools, [])
  assert.deepEqual(result(await f.invoke(SEARCH, { category: 'projects' })).tools, [])
  assert.equal(f.state.calls.length, 0)
})

test('an MCP client runs a multi-step read/write script through existing normalized handlers', async () => {
  const f = await fixture()
  const response = await rpc(f.tools, 'tools/call', { name: EXECUTE, arguments: { code: `
    const listed = await hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 } });
    const task = listed.data.tasks[0];
    const updated = await hypertask.call('hypertask_tasks', { action: 'update', input: { task_id: task.id, title: 'After' } });
    return { before: task.title, after: updated.data.title };
  ` } })
  assert.deepEqual(result(response.result), { result: { before: 'Before', after: 'After' } })
  assert.equal(f.state.title, 'After')
  assert.deepEqual(f.state.calls.map((call) => call.token), ['caller-token', 'caller-token'])
  assert.deepEqual(f.state.calls.map((call) => call.invocation.requestId), ['9816:code:1', '9816:code:2'])
})

test('the bridge preserves invocation scope but gives repeated writes distinct identities', async () => {
  const f = await fixture()
  result(await f.run(`
    for (let i = 0; i < 2; i++) await hypertask.call('hypertask_tasks', { action: 'update', input: { task_id: 101, title: 'After' } });
    return true;
  `))
  assert.deepEqual(f.state.calls.map((call) => call.invocation), [1, 2].map((index) => ({
    requestId: `request-9816:code:${index}`, clientFingerprint: 'caller-fingerprint', sessionId: 'session-9816',
  })))
})

test('read-role callers can read but cannot discover or execute write actions', async () => {
  const f = await fixture({ caller: { agent: true, agentRole: 'read' } })
  const specs = result(await f.invoke(SEARCH, { category: 'tasks' })).tools
  assert.doesNotMatch(JSON.stringify(specs), /"update"/)
  assert.equal(result(await f.run(`return (await hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 } })).data.tasks[0].title;`)).result, 'Before')
  const denied = await f.run(`return hypertask.call('hypertask_tasks', { action: 'update', input: { task_id: 101, title: 'Denied' } });`)
  assert.equal(denied.isError, true)
  assert.equal(f.state.title, 'Before')
  assert.deepEqual(f.state.calls.map((call) => call.name), ['list'])
})

test('management-only callers cannot discover or execute data tools', async () => {
  const f = await fixture({ caller: { managementPermissions: { management: ['read'] } } })
  assert.deepEqual(result(await f.invoke(SEARCH, { category: 'tasks' })).tools, [])
  assert.equal((await f.run(`return hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 } });`)).isError, true)
  assert.equal(f.state.calls.length, 0)
})

test('invalid arguments, hidden aliases and recursive Code Mode calls never reach handlers', async () => {
  const f = await fixture()
  for (const code of [
    `return hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 'not-a-number' } });`,
    `return hypertask.call('hypertask_tasks', { action: 'delete', input: {} });`,
    `return hypertask.call('hypertask_list_tasks', { project_id: 15 });`,
    `return hypertask.call('not-a-tool', {});`,
    `return hypertask.call('${EXECUTE}', { code: 'return 1' });`,
    `return hypertask.call('${SEARCH}', {});`,
  ]) assert.equal((await f.run(code)).isError, true, code)
  assert.equal(f.state.calls.length, 0)
})

test('the runtime has no host globals, credentials, filesystem, network or WASM', async () => {
  const f = await fixture()
  assert.deepEqual(result(await f.run(`return ['process', 'require', 'fetch', 'fs', 'env', 'Buffer', 'module', 'WebAssembly', 'XMLHttpRequest', '__call'].map(key => typeof globalThis[key]);`)).result,
    Array(10).fill('undefined'))
  assert.deepEqual(result(await f.run(`return { frozen: Object.isFrozen(hypertask) && Object.isFrozen(hypertask.call), prototype: Object.getPrototypeOf(hypertask), globalPrototype: Object.getPrototypeOf(globalThis), rawBridge: typeof bridge };`)).result,
    { frozen: true, prototype: null, globalPrototype: null, rawBridge: 'undefined' })
})

for (const [name, code, expectedCalls = 0] of [
  ['process', 'return process.env;'],
  ['globalThis.process', 'return globalThis.process.env;'],
  ['env', 'return env;'],
  ['require', "return require('node:fs').readFileSync('/etc/passwd', 'utf8');"],
  ['filesystem', "return fs.readFileSync('/etc/passwd', 'utf8');"],
  ['fetch', "return fetch('https://example.com');"],
  ['static import', "import fs from 'node:fs'; return fs;"],
  ['dynamic import', "return import('node:fs');"],
  ['network import', "return import('https://example.com/escape.js');"],
  ['Function', "return Function('return process')();"],
  ['function constructor', "return (() => {}).constructor('return process')();"],
  ['bridge constructor', "return hypertask.call.constructor('return process')();"],
  ['async constructor', "return (async () => {}).constructor('return process')();"],
  ['generator constructor', "return (function* () {}).constructor('return process')();"],
  ['async generator constructor', "return (async function* () {}).constructor('return process')();"],
  ['eval', "return eval('process.env');"],
  ['tool result constructor', "const value = await hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 } }); return value.constructor.constructor('return process')();", 1],
  ['tool error constructor', "try { await hypertask.call('not-a-tool', {}); } catch (error) { return error.constructor.constructor('return process')(); }"],
  ['frozen bridge mutation', 'hypertask.call = () => 1; return hypertask.call();'],
]) {
  test(`sandbox blocks ${name}`, async () => {
    const f = await fixture()
    const response = await f.run(code)
    assert.equal(response.isError, true)
    assert.equal(f.state.calls.length, expectedCalls)
    assert.doesNotMatch(response.content[0].text, /caller-token/)
  })
}

test('call cap is enforced by the host, including concurrent calls', async () => {
  const f = await fixture()
  const response = await f.run(`
    await Promise.all(Array.from({ length: ${CODE_MODE_LIMITS.maxCalls + 1} }, () =>
      hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 } })));
  `)
  assert.equal(response.isError, true)
  assert.match(response.content[0].text, /call limit/)
  assert.ok(f.state.calls.length <= CODE_MODE_LIMITS.maxCalls)
  const allowed = await fixture()
  assert.equal(result(await allowed.run(`
    for (let i = 0; i < ${CODE_MODE_LIMITS.maxCalls}; i++) await hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 } });
    return 'complete';
  `)).result, 'complete')
  assert.equal(allowed.state.calls.length, CODE_MODE_LIMITS.maxCalls)
})

for (const [name, code] of [
  ['synchronous loops', 'while (true) {}'],
  ['loops after awaiting a tool', "await hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 } }); while (true) {}"],
  ['endless microtasks', 'while (true) await Promise.resolve();'],
  ['unsettled promises', 'await new Promise(() => {});'],
]) {
  test(`deadline stops ${name} and the next script still works`, { timeout: CODE_MODE_LIMITS.timeoutMs + 10_000 }, async () => {
    const f = await fixture()
    const started = Date.now()
    assert.equal((await f.run(code)).isError, true)
    assert.ok(Date.now() - started < CODE_MODE_LIMITS.timeoutMs + 5000)
    assert.equal(result(await f.run('return 42;')).result, 42)
  })
}

test('timeout abandons queued calls and safely handles a late in-flight result', { timeout: CODE_MODE_LIMITS.timeoutMs + 10_000 }, async () => {
  const f = await fixture({ slow: true })
  const response = await f.run(`return Promise.all([1, 2].map(() => hypertask.call('hypertask_tasks', { action: 'list', input: { project_id: 15 } })));`)
  assert.equal(response.isError, true)
  assert.equal(f.state.calls.length, 1)
  f.state.release()
  await new Promise(setImmediate)
  assert.equal(f.state.calls.length, 1)
})

test('memory, code, argument and output limits fail cleanly without affecting later invocations', async () => {
  const f = await fixture()
  for (const code of [
    "const values = []; for (;;) values.push('x'.repeat(100000));",
    `return 'x'.repeat(${CODE_MODE_LIMITS.maxJsonLength + 1});`,
    `return hypertask.call('hypertask_tasks', { action: 'list', input: { payload: 'x'.repeat(${CODE_MODE_LIMITS.maxJsonLength}) } });`,
    ' '.repeat(CODE_MODE_LIMITS.maxCodeLength + 1),
  ]) assert.equal((await f.run(code)).isError, true)
  assert.equal(f.state.calls.length, 0)
  assert.deepEqual(result(await f.run('return { ok: true };')), { result: { ok: true } })
})

test('separate invocations cannot share globals or prototype mutations', async () => {
  const f = await fixture()
  result(await f.run(`globalThis.secret = 'previous-caller'; Object.prototype.leaked = true; return true;`))
  assert.deepEqual(result(await f.run(`return { secret: typeof secret, leaked: typeof ({}).leaked };`)).result,
    { secret: 'undefined', leaked: 'undefined' })
})

async function existingLabelHandlers(role = 'write') {
  const context = loadModule('src/lib/mcp/operationContext.ts')
  const auth = { user: { id: 985 }, agentId: 'agent-a', agentRole: role, teamScope: { teamId: 'team-a', accessBinding: 'fixture' } }
  const labels = []
  const touchedBoards = []
  const contexts = []
  const boards = [
    { id: 15, teamId: 'team-a', agentId: 'agent-a' },
    { id: 16, teamId: 'team-b', agentId: 'agent-a' },
    { id: 17, teamId: 'team-a', agentId: 'someone-else' },
  ]
  function matches(board, where) {
    if (where.AND && !where.AND.every((clause) => matches(board, clause))) return false
    if (where.OR && !where.OR.some((clause) => matches(board, clause))) return false
    if (where.id !== undefined && where.id !== board.id) return false
    if (typeof where.teamId === 'string' && where.teamId !== board.teamId) return false
    if (where.members) {
      const member = where.members.some
      if (member.agentId !== board.agentId || member.status !== 'Accepted' || member.agent.userId !== 985 || member.agent.revokedAt !== null) return false
    }
    return true
  }
  const prisma = {
    project: { findFirst: async ({ where }) => boards.find((board) => matches(board, where)) ?? null },
    label: {
      findMany: async ({ where }) => { touchedBoards.push(where.projectId); return labels.filter((label) => label.projectId === where.projectId) },
      findFirst: async ({ where }) => labels.find((label) => label.projectId === where.projectId && label.value === where.value) ?? null,
      create: async ({ data }) => { touchedBoards.push(data.projectId); const label = { id: `label-${labels.length + 1}`, ...data }; labels.push(label); return label },
    },
  }
  const stubs = {
    '@/lib/flags': flags(() => true),
    '@/lib/planLimits': { isPlanLimitReachedError: () => false, planLimitResponse: () => { throw new Error('Unexpected plan limit') } },
    '@/lib/constants/constants': {},
    '@/lib/prisma': { default: prisma },
    '@/lib/mcp/operationContext': context,
    '@/lib/auth/crossTeamContext': { crossTeamRequestFence: () => null },
    '@/lib/auth/agentScope': { agentScopeEnforced: () => true, recordAgentBoardScopeMiss() {} },
    '@/lib/agents/visibility': {},
    '@/utils/controllers/notifications/visibleInboxScope': {},
    '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (_request, error) => { throw error } },
    '@/lib/realtime/server': { broadcastBoardChange() {} },
    '@/utils/controllers/reports/reportService': { REPORT_CAPABILITIES: '' },
    '@/lib/agents/writing': { AgentWritingError: class extends Error {} },
    '@/lib/agents/writingEnforcement': {},
    '@vercel/functions': { waitUntil() {} },
    '@/lib/telemetry/savedWork': {},
    '@/utils/controllers/projects/archivedBoardTickets': {},
    './mappers': {},
    '@/lib/mcp/labelMessages': {},
    '@/lib/mcp/boards/sectionLookup': {},
    '@/utils/controllers/activities/createLabelActivity': { default: () => {} },
    '@/utils/controllers/urls/extractUrlsFromContent': {},
    '@/lib/auth/session': {},
    '@/lib/auth/slimUserCookie': {},
    '@/lib/agentWebhooks/outbox': {},
    '@/lib/mcp/auth': {
      validateMcpAuth: async () => { throw new Error('Caller context was lost') },
      checkMcpRateLimit: async () => null,
      createUnauthorizedResponse: () => Response.json({ success: false }, { status: 401 }),
    },
    '@/lib/mcp/routeWrapper': {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async (request) => {
        const inherited = context.getMcpOperationContext(request)?.auth
        contexts.push(inherited)
        return inherited
      },
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
      reportServerFault: (_request, error) => { throw error },
    },
  }
  stubs['@/utils/controllers/projects/getAllIncludes'] = loadModule('src/utils/controllers/projects/getAllIncludes.ts', stubs)
  stubs['@/lib/mcp/tasks/services'] = loadModule('src/lib/mcp/tasks/services.ts', stubs)
  const handlers = loadModule('src/lib/mcp/operations/projects/[projectId]/labels/operation.ts', stubs)
  stubs['@/lib/mcp/operations'] = {
    executeMcpOperation: async (request) => {
      const projectId = new URL(request.url).pathname.match(/^\/mcp\/projects\/(\d+)\/labels$/)?.[1]
      assert.ok(projectId)
      return handlers[request.method](request, { params: Promise.resolve({ projectId }) })
    },
  }
  const { listLabelsTool } = loadModule('src/lib/mcp-server/tools/list-labels.tool.ts', stubs)
  const { createLabelTool } = loadModule('src/lib/mcp-server/tools/create-label.tool.ts', stubs)
  const base = selectMcpTools([listLabelsTool, createLabelTool], true, { agent: true, agentRole: role })
  const { appendCodeModeTools } = loadModule('src/lib/mcp-server/code-mode.ts', stubs)
  const tools = await appendCodeModeTools(base, 985)
  const invoke = (name, args) => context.withMcpExecutionContext('scoped-token', auth, () =>
    executeToolResult(tools.find((tool) => tool.name === name), args, 'scoped-token'))
  return { invoke, labels, touchedBoards, contexts, auth }
}

test('authorized scoped scripts search specs and read/write through existing label tools, services and operation handlers', async () => {
  const f = await existingLabelHandlers()
  const specs = result(await f.invoke(SEARCH, { category: 'labels' })).tools
  assert.equal(specs[0].name, 'hypertask_labels')
  const response = await f.invoke(EXECUTE, { code: `
    const before = await hypertask.call('hypertask_labels', { action: 'list', input: { project_id: 15 } });
    const created = await hypertask.call('hypertask_labels', { action: 'create', input: { project_id: 15, name: 'Sandbox label' } });
    const after = await hypertask.call('hypertask_labels', { action: 'list', input: { project_id: 15 } });
    return { before: before.data.labels.length, created: created.data.label.name, after: after.data.labels };
  ` })
  assert.deepEqual(result(response).result, { before: 0, created: 'Sandbox label', after: [{ id: 'label-1', name: 'Sandbox label' }] })
  assert.deepEqual(f.labels, [{ id: 'label-1', value: 'Sandbox label', projectId: 15 }])
  assert.deepEqual(f.touchedBoards, [15, 15, 15])
  assert.equal(f.contexts.length, 3)
  assert.ok(f.contexts.every((inherited) => inherited === f.auth))
})

for (const [reason, projectId] of [['another team', 16], ['non-member board', 17]]) {
  test(`existing project access checks refuse reads and writes on ${reason}`, async () => {
    const f = await existingLabelHandlers()
    for (const action of ['list', 'create']) {
      const response = await f.invoke(EXECUTE, { code: `return hypertask.call('hypertask_labels', {
        action: '${action}', input: { project_id: ${projectId}${action === 'create' ? ", name: 'Denied'" : ''} }
      });` })
      assert.equal(response.isError, true)
      assert.match(response.content[0].text, /[Aa]ccess denied/)
    }
    assert.deepEqual(f.labels, [])
    assert.deepEqual(f.touchedBoards, [])
    const allowed = await f.invoke(EXECUTE, { code: `return (await hypertask.call('hypertask_labels', { action: 'list', input: { project_id: 15 } })).data.labels;` })
    assert.deepEqual(result(allowed).result, [])
    assert.deepEqual(f.touchedBoards, [15])
  })
}
