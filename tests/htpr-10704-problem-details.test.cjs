const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest, NextResponse } = require('next/server')
const { loadModule } = require('./helpers/loadModule.cjs')
const { loadRouteWrapper } = require('./helpers/mcp-route-wrapper.cjs')

const refusal = loadModule('src/lib/api/refusal.ts', { '@/lib/planLimits': { isPlanLimitReachedError: () => false } })
const { buildFieldError } = loadModule('src/lib/mcp/fieldError.ts')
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

const reply = (body, status, headers) => wrapper.wrapMcpRoute(async () => NextResponse.json(body, { status, headers }))(new NextRequest(url))

test('detail names the specific reason when the field error only says validation failed', async () => {
  const message = 'project_id must be a positive integer'
  const response = await reply({ ...buildFieldError('invalid_field', 'project_id', 'Validation error'), message }, 400)
  const body = await response.json()
  assert.deepEqual([body.detail, body.message, body.error], [message, message, 'Validation error'])
  const explicit = await reply({ error: 'Validation error', message: 'Short', detail: 'Longer reason' }, 400)
  assert.equal((await explicit.json()).detail, 'Longer reason')
})

test('plain error replies become problem documents that keep every original key', async () => {
  for (const [body, status, title, code, detail] of [
    [{ error: 'Project not found' }, 404, 'Not Found', 'not_found', 'Project not found'],
    [{ success: false, error: 'Invalid project_id' }, 400, 'Bad Request', 'bad_request', 'Invalid project_id'],
    [{ success: false, error: 'No access', hint: 'Ask the owner', details: { board: 1 } }, 403, 'Forbidden', 'forbidden', 'No access'],
    [{ error: 'Unauthorized', message: 'Sign in again', reason: 'token_expired' }, 401, 'Unauthorized', 'unauthorized', 'Sign in again'],
    [{ error: 'Taken', code: 'lease_conflict' }, 409, 'Conflict', 'lease_conflict', 'Taken'],
    [{ error: { issues: [] } }, 422, 'Unprocessable Entity', 'unprocessable_entity', 'Unprocessable Entity'],
    [{ error: 'Broken' }, 500, 'Internal Server Error', 'internal_error', 'Broken'],
    [{ error: 'Renamed', title: 'Kept title', instance: '/kept' }, 400, 'Kept title', 'bad_request', 'Renamed'],
  ]) {
    const response = await reply(body, status)
    assert.equal(response.status, status)
    assert.equal(response.headers.get('Content-Type'), 'application/problem+json')
    assert.deepEqual(await response.json(), {
      type: 'about:blank', title, status, detail, instance: '/api/mcp/tasks/update', success: false, code, ...body,
    })
  }
})

test('upgraded replies keep their headers', async () => {
  const kept = { 'Retry-After': '31', 'X-Request-Id': 'req-1', 'Server-Timing': 'db;dur=1', 'Access-Control-Allow-Origin': '*' }
  const response = await reply({ message: 'Slow down' }, 429, { ...kept, 'Content-Length': '23' })
  for (const [name, value] of Object.entries(kept)) assert.equal(response.headers.get(name), value)
  assert.equal(response.headers.get('Content-Length'), null)
  assert.equal((await response.json()).code, 'rate_limited')
})

test('success, redirect, non-JSON, empty and non-object replies stay untouched', async t => {
  t.mock.method(console, 'warn', () => {})
  const json = { 'Content-Type': 'application/json' }
  for (const original of [
    NextResponse.json({ ok: true }),
    NextResponse.json({ error: 'partial' }, { status: 207 }),
    Response.redirect('https://app.hypertask.ai/login'),
    new Response('nope', { status: 500, headers: { 'Content-Type': 'text/plain' } }),
    new Response(null, { status: 404, headers: json }),
    NextResponse.json(['bad'], { status: 400 }),
  ]) {
    const type = original.headers.get('Content-Type')
    assert.equal(await wrapper.wrapMcpRoute(async () => original)(new NextRequest(url)), original)
    assert.equal(original.headers.get('Content-Type'), type)
  }
})

test('unknown API routes answer a 404 problem document', async () => {
  const route = loadModule('src/app/api/mcp/[...notFound]/route.ts', {
    '@/lib/mcp/routeWrapper': wrapper,
    '@/lib/mcp/auth': { checkMcpRateLimit: async () => null, validateMcpAuth: async () => ({ user: { id: 6 } }) },
  })
  const response = await route.GET(new NextRequest('https://app.hypertask.ai/api/mcp/nope'))
  assert.equal(response.status, 404)
  assert.equal(response.headers.get('Content-Type'), 'application/problem+json')
  assert.deepEqual(await response.json(), {
    type: 'about:blank', title: 'Not Found', status: 404, detail: 'No API route matches this path and method.', instance: '/api/mcp/nope',
    success: false, error: 'Not found', code: 'not_found',
  })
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
