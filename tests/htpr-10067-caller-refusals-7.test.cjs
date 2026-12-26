const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const framework = { NextResponse: { json: (body, init) => Response.json(body, init) } }
const refusal = loadModule('src/lib/api/refusal.ts', {
  'next/server': framework,
  '@/lib/planLimits': { isPlanLimitReachedError: () => false },
})

for (const [operation, method] of [
  ['tasks/follow', 'POST'],
  ['tasks/share', 'GET'],
  ['tasks/share', 'POST'],
  ['tasks/waiting-on', 'POST'],
  ['tasks/tree', 'GET'],
  ['tasks/description-restore', 'POST'],
  ['tasks/description-versions', 'GET'],
]) {
  test(`${operation} ${method} distinguishes typed refusals from server faults`, async () => {
    const reports = []
    const logs = []
    let fault
    const authenticate = async () => { throw fault }
    const stubs = {
      'next/server': framework,
      '@/lib/api/refusal': refusal,
      '@/lib/mcp/routeWrapper': {
        wrapMcpRoute: handler => handler,
        validateMcpRouteAuth: authenticate,
        checkMcpRouteRateLimit: async () => null,
      },
      '@/lib/mcp/auth': { validateMcpAuth: authenticate, checkMcpRateLimit: async () => null },
      '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (...args) => reports.push(args) },
      '@/lib/mcp/agents/readRoleGuard': {},
      '@/lib/mcp/listParams': {},
      '@/lib/auth/sessionUserRecord': {},
      '@/lib/tasks/taskTracking': {},
      '@/lib/tasks/taskSharing': {},
      '@/lib/tasks/setWaitingOn': {},
      '@/lib/prisma': {},
      '@/lib/flags': {},
      '@/lib/mcp/tasks/services': {},
      '@/lib/mcp/tasks/resolveTask': { taskIdentifierErrorResponse: () => null },
      '@/lib/mcp/tasks/agentMutationFence': { AgentMutationLeaseConflictError: class extends Error {} },
      '@/utils/controllers/projects/getAllIncludes': {},
      '@/utils/controllers/description/common-description-create': {},
      '@/utils/controllers/pages/htmlToMarkdown': {},
    }
    const handler = loadModule(`src/lib/mcp/operations/${operation}/operation.ts`, stubs, {
      globals: { console: { error: (...args) => logs.push(args) } },
    })[method]
    const request = { nextUrl: { searchParams: new URLSearchParams() } }
    fault = new refusal.RefusalError({ status: 403, reason: 'forbidden', field: 'task_id', message: 'No access' })
    const refused = await handler(request)
    assert.equal(refused.status, 403)
    const { type, title, status, detail, instance, ...legacy } = await refused.json()
    assert.deepEqual(legacy, { success: false, error: 'No access', code: 'forbidden', field: 'task_id' })
    assert.deepEqual(reports, [])

    fault = new Error('database unavailable')
    const failed = await handler(request)
    assert.equal(failed.status, 500)
    assert.deepEqual(await failed.json(), operation.startsWith('tasks/description-')
      ? { error: 'Internal server error' }
      : { success: false, error: 'Internal server error' })
    assert.deepEqual(reports, [[request, fault]])
    assert.deepEqual(logs, [])
  })
}

test('a task disappearing during tree construction remains a reported 500', async () => {
  const reports = []
  let reads = 0
  const { GET } = loadModule('src/lib/mcp/operations/tasks/tree/operation.ts', {
    'next/server': framework,
    '@/lib/api/refusal': refusal,
    '@/lib/mcp/routeWrapper': {
      wrapMcpRoute: handler => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6 } }),
      checkMcpRouteRateLimit: async () => null,
    },
    '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (...args) => reports.push(args) },
    '@/lib/prisma': { default: { task: { findFirst: async () => ++reads === 1 ? { id: 9, parentTaskId: null } : null } } },
    '@/lib/mcp/tasks/resolveTask': { findTaskByIdentifier: async () => ({ id: 9 }), taskIdentifierErrorResponse: () => null },
    '@/utils/controllers/projects/getAllIncludes': { getProjectWhere: () => ({}) },
  })
  const request = { nextUrl: { searchParams: new URLSearchParams('task_id=9') } }
  const response = await GET(request)
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { success: false, error: 'Internal server error' })
  assert.equal(reports.length, 1)
  assert.equal(reports[0][0], request)
  assert.equal(reports[0][1].message, 'Task not found in tree build')
  assert.equal(refusal.refusalOf(reports[0][1]), null)
})
