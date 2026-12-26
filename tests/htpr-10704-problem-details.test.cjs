const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest, NextResponse } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { loadRouteWrapper } = require('./helpers/mcp-route-wrapper.cjs')

const refusal = loadModule('src/lib/api/refusal.ts', { '@/lib/planLimits': { isPlanLimitReachedError: () => false } })
const { buildFieldError } = loadModule('src/lib/mcp/fieldError.ts')
const errors = loadModule('src/lib/mcp/auth/mcpAuthErrors.ts', {
  '@/lib/prisma': { default: {} },
  './verifyJwt': { verifyMcpJwtToken: () => null },
  './session': {
    extractBearerToken: header => header?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null,
    isManagementKeyToken: () => false,
  },
})
const wrapper = loadRouteWrapper({
  '@/lib/api/refusal': refusal,
  '@/lib/auth/agentScope': { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
  '@/lib/aiFeedback/automatic': { queueRestFailure: () => {} },
  '@/lib/mcp/auth': {},
  '@/lib/mcp/tasks/agentMutationLeaseAdoption': {},
})
const url = 'https://app.hypertask.ai/api/mcp/tasks/update'

test('refusals are problem documents that keep the legacy fields and Retry-After', async () => {
  const response = await wrapper.wrapMcpRoute(async () => refusal.refusalResponse(
    { status: 429, reason: 'rate_limited', message: 'Slow down', retryAfterSeconds: 30 },
  ))(new NextRequest(url))
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('Content-Type'), 'application/problem+json')
  assert.equal(response.headers.get('Retry-After'), '30')
  assert.deepEqual(await response.json(), {
    type: 'about:blank', title: 'Too Many Requests', status: 429, detail: 'Slow down', instance: '/api/mcp/tasks/update',
    success: false, error: 'Slow down', code: 'rate_limited',
  })
})

test('field errors leave the route wrapper as problem documents with the real status', async () => {
  const handler = wrapper.wrapMcpRoute(async () => NextResponse.json(
    buildFieldError('invalid_field', 'priority', 'Bad priority', [0, 1]), { status: 422, headers: { 'X-Kept': 'yes' } },
  ))
  const response = await handler(new NextRequest(url))
  assert.equal(response.status, 422)
  assert.equal(response.headers.get('Content-Type'), 'application/problem+json')
  assert.equal(response.headers.get('X-Kept'), 'yes')
  assert.deepEqual(await response.json(), {
    type: 'about:blank', title: 'Unprocessable Entity', status: 422, detail: 'Bad priority', instance: '/api/mcp/tasks/update',
    success: false, error: 'Bad priority', code: 'invalid_field', field: 'priority', allowed_values: [0, 1],
  })
})

test('the route wrapper returns other replies untouched', async () => {
  for (const reply of [NextResponse.json({ error: 'plain' }, { status: 400 }), NextResponse.json({ ok: true })]) {
    assert.equal(await wrapper.wrapMcpRoute(async () => reply)(new NextRequest(url)), reply)
  }
})

test('unexpected errors hide the raw message and share one correlation ID with the log', async t => {
  const logged = t.mock.method(console, 'error', () => {})
  const fault = new Error('relation "private_table" is missing')
  const generated = /^[0-9a-f]{8}$/
  for (const [headers, expected] of [[{}, generated], [{ 'X-Correlation-ID': 'trace-7' }, /^trace-7$/], [{ 'X-Correlation-ID': 'a b' }, generated]]) {
    const response = refusal.internalServerProblem(fault, new NextRequest(url, { headers }))
    const body = await response.json()
    assert.equal(response.status, 500)
    assert.equal(response.headers.get('Content-Type'), 'application/problem+json')
    assert.doesNotMatch(JSON.stringify(body), /private_table/)
    assert.equal(body.error, 'Internal server error')
    assert.match(body.correlationId, expected)
    assert.ok(body.detail.includes(body.correlationId))
    const entry = logged.mock.calls.at(-1).arguments
    assert.equal(entry.at(-1), fault)
    assert.equal(entry[1].correlationId, body.correlationId)
  }
})

test('a missing token never suggests rotating an agent token, while a rejected token still can', async () => {
  const missing = await errors.mcpUnauthorizedResponse(new NextRequest(url))
  for (const response of [missing, errors.createUnauthorizedResponse()]) {
    const { message } = await response.json()
    assert.equal(response.status, 401)
    assert.doesNotMatch(message, /rotat|renew/i)
    assert.match(message, /Sign in/)
    assert.match(message, /Authorization: Bearer/)
  }
  const rejected = await errors.mcpUnauthorizedResponse(new NextRequest(url, { headers: { Authorization: 'Bearer bad' } }))
  assert.match((await rejected.json()).message, /rotate-token/)
})
