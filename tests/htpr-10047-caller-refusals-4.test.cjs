const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const operations = {
  'inbox/list': 'GET', 'inbox/move': 'POST', 'inbox/unarchive': 'POST',
  'pages/archive': 'POST', 'pages/create': 'POST', 'pages/get': 'GET',
  'pages/list': 'GET', 'pages/restore': 'POST', 'pages/search': 'GET', 'pages/update': 'POST',
}

test('inbox and page operations preserve refusals and report server faults without duplicate logging', async () => {
  for (const [operation, method] of Object.entries(operations)) {
    const failure = new Error('database unavailable')
    const reports = []
    const logs = []
    let context = null
    const authenticate = async () => { if (context === failure) throw failure; return context }
    const auth = {
      validateMcpAuth: authenticate,
      checkMcpRateLimit: async () => null,
      createUnauthorizedResponse: (message, code) => Response.json({ success: false, error: message, code }, { status: 401 }),
    }
    const stubs = {
      'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
      '@/lib/mcp/auth': auth,
      '@/lib/mcp/routeWrapper': { wrapMcpRoute: handler => handler, validateMcpRouteAuth: authenticate, checkMcpRouteRateLimit: auth.checkMcpRateLimit },
      '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (...args) => reports.push(args) },
      '@/lib/auth/agentScope': {},
      '@/lib/mcp/agents': {},
      '@/lib/mcp/agents/readRoleGuard': { requireAgentWriteRole: async () => null },
      '@/lib/mcp/agents/scopes': {},
      '@/lib/mcp/listParams': {},
      '@/lib/mcp/tasks/resolveTask': { taskIdentifierErrorResponse: () => null },
      '@/lib/mcp/tasks/services': {},
      '@/lib/taskCardActions/inboxState': {},
      '@/lib/mcp/idempotency/idempotencyStore': { IdempotencyAccessError: class extends Error {}, IdempotencyInProgressError: class extends Error {} },
      '@/lib/mcp/featureCatalog': {},
      '@/lib/mcp/operations/inbox/list/blockers': {},
      '@/lib/prisma': {},
      '@/lib/configs/general.config': {},
      '@/lib/realtime/server': {},
      '@/utils/controllers/notifications/getAll': { default: async () => ({ status: 500, json: null }) },
      '@/utils/controllers/notifications/getStructuredInboxForAgent': { getStructuredInboxForAgent: async () => ({ ok: false, kind: 'error' }) },
      '@/utils/controllers/notifications/boardAccess': {},
      '@/utils/controllers/projects/getAllIncludes': {},
      '@/utils/controllers/pages/standalonePagesEnabled': {},
      '@/utils/controllers/pages/standaloneContent': {},
      '@/utils/controllers/pages/htmlToMarkdown': {},
      '@/utils/controllers/pages/htmlCanvas': {},
      '@/utils/controllers/pages/pageService': {},
    }
    const handler = loadModule(`src/lib/mcp/operations/${operation}/operation.ts`, stubs, {
      globals: { console: { error: (...args) => logs.push(args) } },
    })[method]
    const request = { nextUrl: { searchParams: new URLSearchParams() }, headers: new Headers(), json: async () => ({}) }
    const unauthorized = await handler(request)
    assert.equal(unauthorized.status, 401, operation)
    assert.deepEqual(await unauthorized.json(), operation.startsWith('pages/')
      ? { error: 'Unauthorized' }
      : operation === 'inbox/move'
        ? { success: false, error: 'Unauthorized. Invalid or missing authentication token.' }
        : { success: false, error: 'Invalid or missing authentication token.' }, operation)
    assert.deepEqual(reports, [], operation)

    context = failure
    const response = await handler(request)
    assert.equal(response.status, 500, operation)
    const isPage = operation.startsWith('pages/')
    const body = await response.json()
    assert.equal(body.error, 'Internal server error', operation)
    assert.doesNotMatch(JSON.stringify(body), /database unavailable/, operation)
    assert.deepEqual(reports, [[request, failure]], operation)

    if (operation === 'inbox/list') {
      for (const agentId of [null, 7]) {
        context = { user: { id: 6, email: 'qa@example.test' }, agentId, teamScope: null }
        const unavailable = await handler(request)
        assert.equal(unavailable.status, 500)
        assert.deepEqual(await unavailable.json(), { success: false, error: 'Failed to load inbox' })
      }
      stubs['@/utils/controllers/notifications/getStructuredInboxForAgent'].getStructuredInboxForAgent = async () => ({ ok: true, notifications: [] })
      const unavailable = await handler(request)
      assert.equal(unavailable.status, 500)
      assert.deepEqual(await unavailable.json(), { success: false, error: 'Failed to load inbox' })
    }
    assert.equal(logs.length, isPage ? 1 : 0, operation)
    if (isPage) assert.equal(logs[0].at(-1), failure, operation)
  }
})
