const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const framework = { NextResponse: { json: (body, init) => Response.json(body, init) } }
const refusal = loadModule('src/lib/api/refusal.ts', {
  'next/server': framework,
  '@/lib/planLimits': { isPlanLimitReachedError: () => false },
})

function spies() {
  const errors = []
  const reports = []
  const globals = { console: { error: (...args) => errors.push(args) } }
  const common = {
    'next/server': framework,
    '@/lib/api/refusal': refusal,
    '@/lib/mcp/auth': { createUnauthorizedResponse: () => Response.json({ success: false, error: 'Unauthorized.' }, { status: 401 }) },
    '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: (...args) => reports.push(args) },
    '@/lib/mcp/routeWrapper': { wrapMcpRoute: handler => handler, checkMcpRouteRateLimit: async () => null },
  }
  return { errors, reports, globals, common }
}

test('features and custom-field faults keep their exact 500 body and report the crash once', async () => {
  const { errors, reports, globals, common } = spies()
  const failure = new Error('database unavailable')
  const features = loadModule('src/lib/mcp/operations/features/operation.ts', {
    ...common,
    '@/lib/flags': { isFeatureEnabled: async () => true },
    '@/lib/flags/definitions/htpr-7322-agent-feature-discovery': { HTPR_7322_AGENT_FEATURE_DISCOVERY_FLAG: 'flag' },
    '@/lib/mcp/featureCatalog': { getFeatureCatalog: async () => [] },
    '@/lib/mcp/routeWrapper': { ...common['@/lib/mcp/routeWrapper'], validateMcpRouteAuth: async () => { throw failure } },
  }, { globals })
  const customFields = loadModule('src/lib/mcp/operations/custom-fields/operation.ts', {
    ...common,
    '@prisma/client': { CustomFieldType: {} },
    '@/lib/mcp/agents/readRoleGuard': { requireAgentWriteRole: async () => {} },
    '@/lib/mcp/tasks/services': { validateProjectAccess: async () => ({}) },
    '@/utils/controllers/customFields': {
      CustomFieldValidationError: class extends Error {},
      createCustomField: async () => {},
      getCustomFieldsForProject: async () => { throw failure },
    },
    '@/lib/mcp/routeWrapper': { ...common['@/lib/mcp/routeWrapper'], validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }) },
  }, { globals })

  const featuresRequest = new Request('https://app.hypertask.ai/api/mcp/features')
  const featuresResponse = await features.GET(featuresRequest)
  assert.equal(featuresResponse.status, 500)
  assert.deepEqual(await featuresResponse.json(), { success: false, error: 'Internal server error' })
  assert.deepEqual(reports.at(-1), [featuresRequest, failure])

  const customFieldsRequest = { nextUrl: { searchParams: new URLSearchParams('project_id=1') }, headers: new Headers(), json: async () => ({}) }
  const customFieldsResponse = await customFields.GET(customFieldsRequest)
  assert.equal(customFieldsResponse.status, 500)
  assert.deepEqual(await customFieldsResponse.json(), { success: false, error: 'Internal server error' })
  assert.deepEqual(reports.at(-1), [customFieldsRequest, failure])

  assert.equal(reports.length, 2)
  assert.deepEqual(errors, [])
})

test('an inbox selection that changes mid-transaction stays a 409 refusal, not a crash', async () => {
  const { errors, reports, globals, common } = spies()
  const prisma = {
    notification: { findMany: async () => [{ id: 1, taskId: 5, projectId: 7 }], updateMany: async () => ({ count: 0 }) },
    $transaction: async run => run({
      $executeRaw: async () => 1,
      notification: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
      reminder: { findMany: async () => [], create: async () => ({}), update: async () => ({}) },
    }),
  }
  const { POST } = loadModule('src/lib/mcp/operations/inbox/archive/operation.ts', {
    ...common,
    '@/lib/mcp/routeWrapper': { ...common['@/lib/mcp/routeWrapper'], validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }) },
    '@/lib/prisma': { default: prisma },
    '@/lib/realtime/server': { broadcastInboxChange: () => {} },
    '@/lib/mcp/tasks/agentMutationFence': { lockTaskTeamScope: async () => {}, TaskTeamScopeError: class extends Error {} },
    '@/utils/controllers/notifications/boardAccess': { notificationBoardAccessWhere: () => ({}) },
    '@/utils/controllers/reminders/revision': { nextReminderRevision: () => new Date() },
    '@/utils/controllers/tasks/myTasksSnooze': { syncMyTasksSnoozeFromReminder: async () => {} },
    '@/pages/api/queues/inboxQueue': { cancelInboxReminderJob: async () => {}, cancelInboxReminderRevisionJob: async () => {}, cancelLegacyInboxReminderJobIfSafe: async () => {}, scheduleInboxReminderJob: async () => {} },
  }, { globals })

  const request = {
    nextUrl: { searchParams: new URLSearchParams() },
    headers: new Headers(),
    json: async () => ({ notification_ids: [1], remind_at: new Date(Date.now() + 3_600_000).toISOString() }),
  }
  const response = await POST(request)
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { success: false, error: 'Inbox selection changed before the reminder was saved.' })
  assert.deepEqual(reports, [])
  assert.deepEqual(errors, [])
})
