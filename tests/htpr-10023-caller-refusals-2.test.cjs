const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const framework = { NextResponse: { json: (body, init) => Response.json(body, init) } }
const refusal = loadModule('src/lib/api/refusal.ts', {
  'next/server': framework,
  '@/lib/planLimits': { isPlanLimitReachedError: () => false },
})
const stubs = { '@/lib/api/refusal': refusal }

function assertInvalid(action, ErrorType, message, field) {
  assert.throws(action, error => {
    assert.ok(error instanceof ErrorType)
    assert.ok(error instanceof refusal.RefusalError)
    assert.equal(error.message, message)
    assert.deepEqual(error.refusal, { status: 400, reason: 'invalid_field', field, message })
    return true
  })
}

test('list parsing preserves messages and its catchable error type', () => {
  const query = loadModule('src/lib/mcp/listQuery.ts', stubs)
  for (const [filter, message] of [
    ['no', 'filter must be a JSON object'],
    ['{', 'filter must be valid JSON'],
    ['{"assignee":-1}', 'filter.assignee must be me, unassigned, or a positive user id'],
  ]) {
    assertInvalid(() => query.parseListQueryFromSearchParams(new URLSearchParams({ filter })),
      query.ListQueryParseError, message, 'query')
  }
  assert.equal(new query.ListQueryParseError('bad').name, 'ListQueryParseError')
  assert.deepEqual(query.parseListQueryFromArgs({ filter: { status: 'open' } }).filter, { status: 'Normal' })
})

test('comment kinds remain optional and reject invalid values with the same message', () => {
  const routing = loadModule('src/lib/mcp/operations/comments/agentChatterRouting.ts', stubs)
  assert.equal(routing.parseCommentKind(undefined), undefined)
  for (const kind of ['question', 'qa', 'done']) assert.equal(routing.parseCommentKind(kind), kind)
  for (const kind of [null, '', 'other', 1]) {
    assertInvalid(() => routing.parseCommentKind(kind), refusal.RefusalError,
      'kind must be one of: question, qa, done', 'kind')
  }
  assert.equal(routing.routeComment({ agentId: 'agent' }), 'log')
  assert.equal(routing.routeComment({ agentId: 'agent', kind: 'qa' }), 'comments')
})

test('reaction visibility failures preserve the saved reaction without exposing the agent', async () => {
  const warnings = []
  const { mapReactionWriteResult } = loadModule('src/lib/mcp/comments/reactionResponse.ts', {}, {
    globals: { console: { warn: (...args) => warnings.push(args) } },
  })
  const row = { id: 'r1', createdAt: new Date('2026-01-01'), emoji: '👍', userId: 6, agentId: 'private', agentDisplayName: 'Secret' }
  const saved = { reaction: row, reactions: [row], count: 1 }
  const failure = new Error('lookup failed')
  const result = await mapReactionWriteResult(saved, async () => { throw failure })
  const hidden = { id: 'r1', createdAt: '2026-01-01T00:00:00.000Z', emoji: '👍', userId: 6, isAgent: true, agent: { displayName: 'Private agent' } }
  assert.deepEqual(result, { reaction: hidden, reactions: [hidden], count: 1 })
  assert.deepEqual(warnings, [['[comment-reaction] agent visibility lookup failed', failure]])
  const visible = await mapReactionWriteResult(saved, async () => new Map([['private', 'Visible']]))
  assert.deepEqual(visible.reaction.agent, { id: 'private', displayName: 'Visible' })
})

test('hello and connection faults keep their exact 500 responses and report the cause', async () => {
  const failure = new Error('database unavailable')
  const reports = []
  const auth = {
    checkMcpRateLimit: async () => null,
    validateMcpAuth: async () => { throw failure },
    validateManagementOrSessionAuth: async () => ({ user: { id: 6 } }),
  }
  const common = {
    'next/server': framework,
    '@/lib/mcp/auth': auth,
    '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (...args) => reports.push(args) },
  }
  const hello = loadModule('src/lib/mcp/hello/getHelloPayload.ts', {
    ...common,
    '@/lib/prisma': { default: {} },
    '@/utils/controllers/projects/getAllIncludes': {},
    './guidedStart': {},
  })
  const connections = loadModule('src/lib/mcp/operations/admin/connections/operation.ts', {
    ...common,
    '@/lib/mcp/routeWrapper': { wrapMcpRoute: handler => handler },
    '@/lib/mcp/connections': { listOwnedConnections: async () => { throw failure } },
  })
  for (const [handler, url, message] of [
    [hello.handleHelloRequest, 'hello', 'Internal server error'],
    [connections.GET, 'admin/connections', 'Failed to list connections'],
  ]) {
    const request = new Request(`https://app.hypertask.ai/api/mcp/${url}`)
    const response = await handler(request)
    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), { success: false, error: message })
    assert.deepEqual(reports.at(-1), [request, failure])
  }
  assert.equal(reports.length, 2)
})
