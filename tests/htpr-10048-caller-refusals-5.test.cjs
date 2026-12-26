const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const auth = {
  validateMcpAuth: async () => ({ user: { id: 6 }, agentId: null }),
  checkMcpRateLimit: async () => null,
}
const stubs = {
  'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
  '@/lib/mcp/auth': auth,
  '@/lib/mcp/routeWrapper': {
    wrapMcpRoute: handler => handler,
    validateMcpRouteAuth: auth.validateMcpAuth,
    checkMcpRouteRateLimit: auth.checkMcpRateLimit,
  },
  '@/lib/planLimits': { isPlanLimitReachedError: () => false },
  '@/lib/mcp/agents/readRoleGuard': { requireAgentWriteRole: async () => null },
  '@/app/api/ai/_lib/planGate': {},
  '@/app/api/ai/_lib/customInstructions': {
    assertProjectAccess: async () => assert.fail('invalid project must not reach access checks'),
  },
  '@/lib/aiModelOptions': {},
  '@/lib/prisma': {},
  '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: () => assert.fail('refusal reported as crash') },
  '@/utils/controllers/pages/standalonePagesEnabled': { standalonePagesEnabled: async () => true },
  '@/utils/controllers/pages/pageService': { getPage: async () => null },
  '@/lib/mcp/operations/pages/helpers': {
    resolvePageIdentifierAlias: () => ({ identifier: { pageId: 9 }, field: 'page_id' }),
  },
}
const request = { nextUrl: { searchParams: new URLSearchParams() } }

test('instructions GET and PUT return typed invalid-project refusals', async () => {
  const operations = loadModule('src/lib/mcp/operations/projects/[projectId]/instructions/operation.ts', stubs)
  for (const method of ['GET', 'PUT']) {
    const response = await operations[method](request, { params: Promise.resolve({ projectId: 'invalid' }) })
    assert.equal(response.status, 400)
    const { type, title, status, detail, instance, ...legacy } = await response.json()
    assert.deepEqual(legacy, {
      success: false, error: 'projectId must be a positive integer', code: 'invalid_field', field: 'projectId',
    })
  }
})

test('page versions returns a typed not-found refusal without reporting a crash', async () => {
  const { GET } = loadModule('src/lib/mcp/operations/pages/versions/operation.ts', stubs)
  const response = await GET(request)
  assert.equal(response.status, 404)
  const { type, title, status, detail, instance, ...legacy } = await response.json()
  assert.deepEqual(legacy, {
    success: false, error: 'Page not found', code: 'not_found', field: 'page_id',
  })
})
