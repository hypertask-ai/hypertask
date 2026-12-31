const test = require('node:test')
const assert = require('node:assert/strict')
const jwt = require('jsonwebtoken')
const { z } = require('zod')
const { NextRequest } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')

const caller = { user: { id: 42, email: 'fixture@example.test' }, agentId: null, teamScope: null }
const row = {
  id: 7, taskId: 150, question: 'Ship it?', options: ['Yes', 'No'], status: 'Pending', answer: null,
  answerNote: null, createdAt: new Date(0), answeredAt: null, commentId: 9, agentId: 'hidden',
}

function harness(t, { ctx = caller, limited = false, task = { id: 150, projectId: 15 } } = {}) {
  const calls = []
  const crashes = []
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, () => {})
  const crashReport = {
    reportMcpOperationCrash: (_request, error) => crashes.push(error),
    reportUnexplainedMcpServerError: () => {},
  }
  const { mcpUnauthorizedResponse } = loadModule('src/lib/mcp/auth/mcpAuthErrors.ts', {
    '@/lib/prisma': { default: {} },
    '@/lib/mcp/managementPermissions': {},
    '@/lib/mcp/oauthTokenContract': {},
    '@/lib/flags/modeCache': { readProcessFlagCache: () => null },
    './session': { extractBearerToken: () => null },
    './verifyJwt': {},
  })
  const stubs = {
    '@/lib/mcp/auth': {
      validateMcpAuth: async () => { calls.push('auth'); return ctx },
      checkMcpRateLimit: async () => {
        calls.push('rate')
        return limited ? Response.json({ error: 'Slow down' }, { status: 429, headers: { 'Retry-After': '31' } }) : null
      },
      mcpUnauthorizedResponse,
    },
    '@/lib/auth/agentScope': { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    '@/lib/aiFeedback/automatic': { queueRestFailure: () => {} },
    '@/lib/planLimits': { isPlanLimitReachedError: () => false },
    '@/lib/mcp/routeQuery': { rejectUnknownRouteQuery: () => null, rejectNulQuery: () => null, mayCarryJsonBody: () => false },
    '@/lib/mcp/operationCrashReport': crashReport,
    './operationCrashReport': crashReport,
    '@/lib/mcp/tasks/agentMutationLeaseAdoption': {},
    '@prisma/client': { DecisionRequestStatus: { Pending: 'Pending', Answered: 'Answered', Cancelled: 'Cancelled' } },
    '@/lib/prisma': { default: { decisionRequest: { findMany: async ({ where }) => { calls.push(where); return [row] } } } },
    '@/lib/agents/writing': {},
    '@/lib/agents/writingEnforcement': {},
    '@/lib/mcp/agents/readRoleGuard': {},
    '@/lib/mcp/tasks/agentMutationFence': { TaskTeamScopeError: class extends Error {} },
    '@/lib/mcp/tasks/resolveTask': {
      validateTaskIdentifier: () => ({ valid: true }),
      findTaskByIdentifier: async () => task,
      taskIdentifierErrorResponse: () => null,
    },
    '@/utils/controllers/projects/getAllIncludes': {},
    '@/lib/mcp/idempotency/idempotentResponse': {},
    '@/utils/controllers/comments/createCommentService': {},
    '@/utils/helperFunctions/sanitizeRichHtml': {},
  }
  const options = { cache: new Map() }
  const load = (file) => loadModule(file, stubs, options)
  const { defineReadOperation } = load('src/lib/mcp/defineOperation.ts')
  const { wrapMcpRoute } = load('src/lib/mcp/routeWrapper.ts')
  const { RefusalError } = load('src/lib/api/refusal.ts')
  const request = (query = '') => new NextRequest(`https://mcp.test/api/mcp/decisions${query}`, {
    headers: { Authorization: `Bearer ${jwt.sign({ userId: 42 }, 'fixture')}` },
  })
  return {
    calls, crashes, RefusalError,
    run: (operation, query) => wrapMcpRoute(defineReadOperation(operation))(request(query)),
    decisions: (query) => load('src/lib/mcp/operations/decisions/operation.ts').GET(request(query)),
  }
}

test('an unknown caller gets a 401 with WWW-Authenticate before the rate limit or the read', async (t) => {
  const h = harness(t, { ctx: null })
  const response = await h.decisions('?task_id=150')
  assert.equal(response.status, 401)
  assert.equal(response.headers.get('WWW-Authenticate'), 'Bearer realm="Hypertask API", error="invalid_token", resource_metadata="https://mcp.test/.well-known/oauth-protected-resource"')
  assert.equal(response.headers.get('Content-Type'), 'application/problem+json')
  const body = await response.json()
  assert.equal(body.success, false)
  assert.equal(body.error, 'Unauthorized. Invalid or missing authentication token.')
  assert.equal(body.status, 401)
  assert.deepEqual(h.calls, ['auth'])
})

test('a rate-limited caller is counted once and the read never runs', async (t) => {
  const h = harness(t, { limited: true })
  const response = await h.decisions('?task_id=150')
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('Retry-After'), '31')
  assert.equal((await response.json()).error, 'Slow down')
  assert.deepEqual(h.calls, ['auth', 'rate'])
})

test('decisions GET keeps its success reply byte for byte', async (t) => {
  const h = harness(t)
  const response = await h.decisions('?task_id=150&status=pending')
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '{"success":true,"decision_requests":[{"id":7,"taskId":150,"question":"Ship it?","options":["Yes","No"],"status":"pending","answer":null,"answerNote":null,"createdAt":"1970-01-01T00:00:00.000Z","answeredAt":null,"commentId":9}]}')
  assert.deepEqual(h.calls, ['auth', 'rate', { taskId: 150, status: 'Pending' }])
})

test('a refused query answers 400 and a hidden task answers 404 as Problem Details', async (t) => {
  const refused = await harness(t).decisions('?task_id=abc')
  assert.equal(refused.status, 400)
  const { error, field } = await refused.json()
  assert.deepEqual({ error, field }, { error: 'task_id must be a positive integer', field: 'task_id' })

  const h = harness(t, { task: null })
  const missing = await h.decisions('?task_id=150')
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('Content-Type'), 'application/problem+json')
  assert.deepEqual(await missing.json(), {
    success: false, error: 'Task not found or access denied', code: 'not_found', type: 'about:blank',
    title: 'Not Found', status: 404, detail: 'Task not found or access denied', instance: '/api/mcp/decisions',
  })
  assert.deepEqual(h.crashes, [])
})

test('a RefusalError becomes Problem Details unless the operation maps it first', async (t) => {
  const h = harness(t)
  const read = async () => { throw new h.RefusalError({ status: 403, reason: 'forbidden', field: 'project_id', message: 'No access' }) }
  const refused = await h.run({ read, mapError: () => null })
  assert.equal(refused.status, 403)
  assert.equal(refused.headers.get('Content-Type'), 'application/problem+json')
  const { code, field, detail } = await refused.json()
  assert.deepEqual({ code, field, detail }, { code: 'forbidden', field: 'project_id', detail: 'No access' })

  const mapped = await h.run({ read, mapError: () => Response.json({ code: 'board_hidden' }, { status: 404 }) })
  assert.equal(mapped.status, 404)
  assert.equal((await mapped.json()).code, 'board_hidden')
  assert.deepEqual(h.crashes, [])
})

test('mapped errors keep their reply and unexpected errors report once without leaking', async (t) => {
  const h = harness(t)
  const fault = new Error('database unavailable')
  const read = async () => { throw fault }
  const mapped = await h.run({ read, mapError: () => Response.json({ error: 'mapped' }, { status: 409 }) })
  assert.equal(mapped.status, 409)
  assert.deepEqual(h.crashes, [])

  const crashed = await h.run({ read, mapError: () => null })
  assert.equal(crashed.status, 500)
  const text = await crashed.text()
  assert.equal(JSON.parse(text).error, 'Internal server error')
  assert.doesNotMatch(text, /database unavailable/)
  assert.deepEqual(h.crashes, [fault])
})

test('the read receives the parsed query and may answer with its own Response', async (t) => {
  const h = harness(t)
  const query = { schema: z.object({ page: z.coerce.number() }), refuse: () => Response.json({}, { status: 400 }) }
  const response = await h.run({ query, read: async ({ query, ctx }) => Response.json({ page: query.page, user: ctx.user.id }, { status: 206 }) }, '?page=3')
  assert.equal(response.status, 206)
  assert.deepEqual(await response.json(), { page: 3, user: 42 })
})
