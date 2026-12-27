const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const ORIGIN = 'https://app.hypertask.ai'
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

const crashes = []
let answer
const stubs = {
  'server-only': {},
  '@/lib/prisma': { __esModule: true, default: {} },
  '@/lib/auth/getSessionUser': { getSessionUser: async () => null },
  '@/lib/flags': stubFlags({ 'htpr-9816-mcp-code-mode': true }),
  '@/lib/mcp-server/handler': { mcpHandler: (request) => answer(request) },
  '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (_request, error) => crashes.push(error) },
}
const options = { cache: new Map() }
const load = (file) => loadModule(file, stubs, options)
const { handleStatelessMcpRequest } = load('src/lib/mcp-server/stateless-http.ts')
const mcp = load('src/app/mcp/route.ts')
const notFound = load('src/app/api/[...notFound]/route.ts')
const { MCP_TOOLS } = load('src/lib/mcp-server/tools/index.ts')
const { resolvePortableTools } = load('src/lib/mcp-server/listQueryContract.ts')
const { selectMcpTools } = load('src/lib/mcp-server/consolidated-tools.ts')
const { searchCodeCatalog } = load('src/lib/mcp-server/code-search.ts')

const proxy = loadModule('src/proxy.ts', {
  './utils/edgeHelpers': { isValidUser: () => ({ isValid: false, user: null }) },
  './utils/serverActions': { isMobileDevice: () => false },
  './utils/helperFunctions/helperFunctions': { canAccessTrialPage: () => true },
  '@/lib/auth/sessionEdge': { verifySessionEdge: async () => null },
  '@/lib/auth/sessionRevocation': { isSessionTokenRevoked: async () => false },
  '@/lib/auth/cookieIdentity': { verifyCookieIdentity: async () => ({ status: 'none' }) },
  '@/lib/telemetry/signupAnalytics': { recordServerCapture: () => {} },
}).default

const signedIn = (request) => handleStatelessMcpRequest(request, { token: 'fixture', clientId: '7' }, [])
const signedOut = (request) => handleStatelessMcpRequest(request, null, [])
const failing = async () => { throw new Error('private database detail') }
const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })

function request(path, method, supplied, body) {
  return new NextRequest(`${ORIGIN}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(supplied === undefined ? {} : { 'X-Request-Id': supplied }) },
    ...(body === undefined ? {} : { body }),
  })
}

async function assertRequestIds(send, status) {
  const echoed = await send('trace-7')
  assert.equal(echoed.status, status)
  assert.equal(echoed.headers.get('x-request-id'), 'trace-7')
  for (const unusable of [undefined, '', 'a'.repeat(129), 'caf\u00e9']) {
    const generated = await send(unusable)
    assert.equal(generated.status, status)
    assert.match(generated.headers.get('x-request-id'), UUID)
  }
  assert.notEqual((await send()).headers.get('x-request-id'), (await send()).headers.get('x-request-id'))
}

for (const [name, method, handler, status, body] of [
  ['a successful POST', 'POST', signedIn, 200, ping],
  ['an unreadable POST', 'POST', signedIn, 400, '{'],
  ['a signed-out POST', 'POST', signedOut, 401, ping],
  ['a signed-out GET', 'GET', signedOut, 401],
  ['a signed-in GET', 'GET', signedIn, 405],
  ['OPTIONS', 'OPTIONS', signedOut, 204],
  ['PUT', 'PUT', signedIn, 405],
  ['PATCH', 'PATCH', signedIn, 405],
  ['DELETE', 'DELETE', signedIn, 405],
]) {
  test(`/mcp answers ${name} with a request id`, async () => {
    answer = handler
    await assertRequestIds((supplied) => mcp[method](request('/mcp', method, supplied, body)), status)
  })
}

test('/mcp answers an unexpected failure with a request id, reports it and hides its message', async (t) => {
  t.mock.method(console, 'error', () => {})
  answer = failing
  await assertRequestIds((supplied) => mcp.POST(request('/mcp', 'POST', supplied, ping)), 500)
  assert.equal(crashes.length, 7)
  assert.deepEqual(await (await mcp.POST(request('/mcp', 'POST', undefined, ping))).json(), {
    jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' },
  })
})

test('an unknown API path answers 404 with a request id for every method', async () => {
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    await assertRequestIds((supplied) => notFound[method](request('/api/nope', method, supplied)), 404)
  }
})

test('a wrong method on web and MCP API routes answers 405 with a request id', async () => {
  for (const [method, path] of [['PUT', '/api/version'], ['DELETE', '/api/mcp/tasks/move'], ['DELETE', '/api/v1/inbox/archive']]) {
    await assertRequestIds((supplied) => proxy(request(path, method, supplied)), 405)
  }
})

test('unfollow phrases reach the ticket follow action and its unfollow option', () => {
  const catalog = selectMcpTools(resolvePortableTools(MCP_TOOLS), true, {}, ...Array(10).fill(true)).filter((tool) => !tool.hidden)
  for (const query of ['stop following a ticket', 'stop watching this ticket', 'unfollow a ticket']) {
    const [top] = searchCodeCatalog(catalog, query, 5).tools
    assert.deepEqual([top.name, ...top.matchedActions], ['hypertask_tasks', 'follow'], query)
    assert.match(top.inputFields.follow.fields.action, /\bunfollow\b/, query)
  }
  const [timer] = searchCodeCatalog(catalog, 'stop my timer', 5).tools
  assert.deepEqual([timer.name, ...timer.matchedActions], ['hypertask_time', 'stop'])
})
