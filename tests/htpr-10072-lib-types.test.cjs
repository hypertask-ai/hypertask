const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./task-route-loader.cjs')
const { execFileSync } = require('node:child_process')
const path = require('node:path')

test('seat quantity checks still run directly with Node type stripping', () => {
  const output = execFileSync(process.execPath, [
    '--experimental-strip-types', path.resolve(__dirname, '../src/lib/seatQuantity.check.ts'),
  ], { encoding: 'utf8' })
  assert.equal(output.trim(), 'seatQuantity: all checks passed')
})

function prismaHarness(store) {
  let hook
  let client
  const tracked = []
  const previous = globalThis.prismaGlobal
  delete globalThis.prismaGlobal
  try {
    client = load('src/lib/prisma.ts', {
      '@prisma/client': { PrismaClient: class {
        $extends(extension) { hook = extension.query.$allOperations; return this }
      } },
      '@prisma/adapter-pg': { PrismaPg: class {} },
      '@/lib/mcp/dbTiming': {
        createMcpTimingPool: () => ({}),
        mcpDbTimings: { getStore: () => store },
      },
      '@/lib/queryCountTracker': { trackPrismaQuery: model => tracked.push(model) },
    }).default
  } finally {
    if (previous === undefined) delete globalThis.prismaGlobal
    else globalThis.prismaGlobal = previous
  }
  return { hook, client, tracked }
}

test('Prisma preserves API-key expiry guards and relation strategy mutation', async () => {
  const { hook, tracked } = prismaHarness()
  const originalAnd = { revokedAt: null }
  const args = { where: { keyHash: 'hash', AND: originalAnd }, select: { id: true } }
  const result = { id: 'key' }
  assert.equal(await hook({ model: 'ApiKey', operation: 'findFirst', args, query: async received => {
    assert.equal(received, args)
    assert.equal(received.relationLoadStrategy, 'query')
    assert.equal(received.where.AND[0], originalAnd)
    assert.deepEqual(received.where.AND[1].OR[0], { expiresAt: null })
    assert.ok(received.where.AND[1].OR[1].expiresAt.gt instanceof Date)
    return result
  } }), result)
  assert.deepEqual(tracked, ['ApiKey'])
})

test('Prisma preserves explicit strategies and does not add strategies to other operations', async () => {
  const { hook } = prismaHarness()
  for (const [operation, args] of [
    ['findMany', { include: { user: true }, relationLoadStrategy: 'join' }],
    ['count', { select: { id: true } }],
    ['findMany', { where: { id: 1 } }],
  ]) {
    const before = structuredClone(args)
    assert.equal(await hook({ model: 'User', operation, args, query: async received => {
      assert.equal(received, args)
      return 7
    } }), 7)
    assert.deepEqual(args, before)
  }
})

test('Prisma forwards soft-delete rewrites and consumes anyStatus without changing the caller args', async () => {
  const { hook } = prismaHarness()
  for (const model of ['Task', 'Project']) {
    const args = { where: { id: 1 } }
    await hook({ model, operation: 'findUnique', args, query: async received => {
      assert.notEqual(received, args)
      assert.deepEqual(received.where, { id: 1, status: { not: 'Deleted' } })
      return null
    } })
    assert.deepEqual(args, { where: { id: 1 } })
    const scoped = { where: { anyStatus: true, status: { in: ['Deleted'] } } }
    await hook({ model, operation: 'findMany', args: scoped, query: async received => {
      assert.deepEqual(received.where, { status: { in: ['Deleted'] } })
      return []
    } })
    assert.equal(scoped.where.anyStatus, true)
  }
})

test('Prisma preserves raw arguments, rejection identity and timed result identity', async () => {
  const store = { queries: 0, queryMs: 0, maxMs: 0 }
  const { hook, tracked } = prismaHarness(store)
  const args = ['SELECT 1']
  const error = new Error('database failure')
  await assert.rejects(hook({ model: undefined, operation: '$queryRaw', args, query: async received => {
    assert.equal(received, args)
    throw error
  } }), actual => actual === error)
  assert.equal(store.queries, 1)
  assert.deepEqual(Object.keys(store), ['queries', 'queryMs', 'maxMs'])
  assert.ok(store.queryMs >= 0)
  assert.deepEqual(tracked, [])
  const result = { count: 3 }
  assert.equal(await hook({ model: 'User', operation: 'count', args: {}, query: async () => result }), result)
  assert.equal(store.queries, 2)
})

test('assignee assignment preserves the existing user payload and response', async () => {
  let assignedUser
  const { POST } = load('src/lib/mcp/operations/assignees/assign/operation.ts', {
    '@/lib/identity': { agentIdSchema: { parse: value => value }, userIdSchema: { parse: value => value } },
    '@/lib/mcp/agents/readRoleGuard': { requireAgentWriteRole: async () => null },
    '@/lib/mcp/tasks/resolveTask': { taskIdentifierErrorResponse: () => null },
    '@/lib/mcp/listParams': { findIdParamOutOfRange: () => null },
    '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (_request, error) => { throw error } },
    '@/lib/mcp/routeWrapper': {
      wrapMcpRoute: handler => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: 'agent-1' }),
      withMcpRouteMutationLease: (_prisma, _scope, mutation) => mutation(),
    },
    'next/server': { NextResponse: { json: (body, init) => ({ body, status: init.status }) } },
    '@/lib/mcp/agents': { getMcpSessionAgentSummary: async () => null, mcpVisibleAgentSelect: () => ({}) },
    '@/lib/mcp/tasks/mappers': {},
    '@/lib/prisma': { default: {
      task: { findMany: async () => [{ id: 1, projectId: 15 }] },
      user: { findUnique: async () => ({ id: 7, email: null, displayName: null, photoURL: null }) },
      assignees: { findMany: async () => [] },
    } },
    '@/utils/controllers/projects/getAllIncludes': { getProjectWhere: () => ({}) },
    '@/utils/controllers/assignees/assign': { default: async user => {
      assignedUser = user
      return { status: 200, json: { assignStatus: 'Assigned', assignmentOutcome: 'created' } }
    } },
    '@/utils/controllers/getMemberAndOwnerForBoard': {},
    '@/lib/realtime/server': { broadcastBoardChange: () => {}, broadcastTaskChange: () => {} },
    '@/lib/agents/visibility': { boardAgentVisibilityWhere: () => ({}) },
    '@/utils/controllers/agents/boardMembers': {},
  })
  const response = await POST({ json: async () => ({ task_id: 1, assign_self: true }) })
  assert.equal(response.status, 200)
  assert.ok(assignedUser.joinedAt instanceof Date)
  const { joinedAt, ...payload } = assignedUser
  assert.deepEqual(payload, {
    id: 7, email: '', displayName: undefined, photoURL: undefined, uid: '',
    stripe_customer_id: '', UserSettingId: '', UserSetting: {},
  })
  assert.deepEqual(response.body, {
    success: true, assignees: [], assignStatus: 'Assigned', assignmentOutcome: 'created',
  })
})

test('Prisma reuses the existing global client without constructing a pool', () => {
  const previous = globalThis.prismaGlobal
  const client = {}
  globalThis.prismaGlobal = client
  try {
    const loaded = load('src/lib/prisma.ts', {
      '@/lib/mcp/dbTiming': { createMcpTimingPool: () => { throw new Error('unexpected pool') } },
    })
    assert.equal(loaded.default, client)
  } finally {
    if (previous === undefined) delete globalThis.prismaGlobal
    else globalThis.prismaGlobal = previous
  }
})
