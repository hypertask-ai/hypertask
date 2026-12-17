const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./task-route-loader.cjs')
const { setup } = require('./helpers/comment-routing.cjs')
const { AGENT_LOG_NOTE, AGENT_LOG_NO_FILES } = load('src/lib/mcp/operations/comments/agentLog.ts', {})

function agentRunsStubs(calls, { reachable = true } = {}) {
  return {
    '@/lib/agentRuns/service': {
      recordAgentLogThought: async (principal, taskId, input, idempotencyKey) => {
        calls.runs.push([principal, { taskId, title: null, source: 'runtime' }])
        if (!reachable) return { status: 'unreachable' }
        calls.activities.push([principal, 'run-1', input, idempotencyKey])
        return { status: 'written', duplicate: false, activity: { id: 'activity-1', runId: 'run-1', type: input.type.toLowerCase(), text: input.text, createdAt: '2026-10-19T12:00:00.000Z' } }
      },
    },
  }
}

test('an agent comment with no kind is saved to the agent log and says where it went', async () => {
  const { post, calls } = setup()
  const response = await post()
  assert.equal(response.status, 202)
  assert.equal(response.body.success, true)
  assert.equal(response.body.routedTo, 'log')
  assert.equal(response.body.visibleToPeople, false)
  assert.equal(response.body.notice, AGENT_LOG_NOTE)
  assert.match(response.body.notice, /agent log/)
  assert.match(response.body.notice, /question, qa or done/)
  assert.equal(response.body.activity.type, 'thought')
  assert.equal(response.body.activity.text, 'Progress & next step')
  assert.equal(calls.activities.length, 1)
  assert.equal(calls.comments.length, 0)
  assert.equal(calls.broadcasts.length, 0)
})

test('a dry run points an agent comment with no kind at the agent log', async () => {
  const { post, calls } = setup()
  const response = await post({ dry_run: true })
  assert.equal(response.status, 200)
  assert.equal(response.body.would.routedTo, 'log')
  assert.equal(calls.comments.length + calls.activities.length + calls.runs.length, 0)
})

for (const [label, options, body] of [
  ['a mention by name', {}, { text: '<p>@Ann Lee status for the team</p>', mentions: ['Ann Lee'] }],
  ['a mention by id', {}, { text: '<p>@Ann Lee status for the team</p>', mentions: [{ user_id: 5, display_name: 'Ann Lee' }] }],
  ['a mention in the text', { textMentions: ['5'] }, { text: '<p><span data-type="mention" data-id="5">Ann Lee</span> status for the team</p>' }],
]) {
  test(`an agent comment with no kind and ${label} is saved to the agent log`, async () => {
    const { post, calls } = setup(options)
    const response = await post(body)
    assert.equal(response.status, 202)
    assert.equal(response.body.routedTo, 'log')
    assert.equal(response.body.visibleToPeople, false)
    assert.equal(response.body.notice, AGENT_LOG_NOTE)
    assert.match(response.body.activity.text, /Ann Lee status for the team/)
    assert.equal(calls.activities.length, 1)
    assert.equal(calls.comments.length + calls.broadcasts.length, 0)
  })

  test(`a dry run points an agent comment with no kind and ${label} at the agent log`, async () => {
    const { post, calls } = setup(options)
    const response = await post({ ...body, dry_run: true })
    assert.equal(response.status, 200)
    assert.equal(response.body.would.routedTo, 'log')
    assert.equal(calls.comments.length + calls.activities.length + calls.runs.length, 0)
  })
}

test('an agent comment with no kind and an unknown mention is refused before any write', async () => {
  const { post, calls } = setup()
  const response = await post({ text: '<p>@Nobody status</p>', mentions: ['Nobody'] })
  assert.equal(response.status, 400)
  assert.equal(response.body.field, 'mentions')
  assert.equal(calls.comments.length + calls.activities.length + calls.runs.length, 0)
})

for (const kind of ['question', 'qa', 'done']) {
  test(`an agent comment with kind ${kind} stays a people comment`, async () => {
    const { post, calls } = setup()
    const response = await post({ kind })
    assert.equal(response.status, 201)
    assert.equal(response.body.routedTo, 'comments')
    assert.equal(response.body.visibleToPeople, true)
    assert.equal(response.body.comment.kind, kind)
    assert.equal(response.body.notice, undefined)
    assert.equal(calls.comments.length, 1)
    assert.equal(calls.activities.length, 0)
  })
}

test('a person comment with no kind stays in the thread', async () => {
  const { post, calls } = setup({ human: true })
  const response = await post()
  assert.equal(response.status, 201)
  assert.equal(response.body.routedTo, 'comments')
  assert.equal(response.body.comment.kind, null)
  assert.equal(calls.comments.length, 1)
  assert.equal(calls.activities.length, 0)
})

function pagesRoute(logCalls, options) {
  const writes = []
  const route = load('src/pages/api/comments/create.ts', {
    '@/lib/auth/agentScope': { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    '@/lib/auth/getSessionUser': { getSessionUser: async () => ({ userId: 6 }) },
    '@/lib/prisma': { default: { user: { findUnique: async () => ({ id: 6, displayName: 'Owner' }) } } },
    '@/lib/media/inlineAgentImages.server': { inlineAgentImagesForUser: async (text) => text },
    '@/utils/controllers/comments/createCommentService': { createCommentService: async (params) => { writes.push(params); return { id: 42, text: params.text } } },
    '@/lib/realtime/server': { broadcastTaskComment: async () => {} },
    ...agentRunsStubs(logCalls, options),
  }).default
  const post = async (body) => {
    const response = { statusCode: 200, status(value) { this.statusCode = value; return this }, json(value) { this.body = value; return this } }
    await route({ method: 'POST', headers: {}, body: { text: '<p>Status for the team</p>', creatorId: 6, ownerId: 6, taskId: 99, agentId: 'agent-1', ...body } }, response)
    return response
  }
  return { writes, post }
}

test('the pages comment route sends an agent note with no kind to the agent log', async () => {
  const logCalls = { runs: [], activities: [] }
  const { writes, post } = pagesRoute(logCalls)
  const response = await post()
  assert.equal(response.statusCode, 200)
  assert.equal(response.body.routedTo, 'log')
  assert.equal(response.body.visibleToPeople, false)
  assert.equal(response.body.notice, AGENT_LOG_NOTE)
  assert.equal(response.body.activity.text, 'Status for the team')
  assert.equal(logCalls.activities.length, 1)
  assert.equal(writes.length, 0)
})

test('the pages comment route sends a kind-less agent note that mentions a person to the agent log', async () => {
  const logCalls = { runs: [], activities: [] }
  const { writes, post } = pagesRoute(logCalls)
  const response = await post({ text: '<p><span data-type="mention" data-id="5">Ann Lee</span> status for the team</p>' })
  assert.equal(response.statusCode, 200)
  assert.equal(response.body.routedTo, 'log')
  assert.equal(response.body.activity.text, 'Ann Lee status for the team')
  assert.equal(logCalls.activities.length, 1)
  assert.equal(writes.length, 0)
})

test('the pages comment route still publishes an agent comment with a kind', async () => {
  const logCalls = { runs: [], activities: [] }
  const { writes, post } = pagesRoute(logCalls)
  const response = await post({ kind: 'qa' })
  assert.equal(response.statusCode, 200)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].kind, 'qa')
  assert.equal(logCalls.activities.length, 0)
})

test('the pages comment route keeps a person comment with no kind in the thread', async () => {
  const logCalls = { runs: [], activities: [] }
  const { writes, post } = pagesRoute(logCalls)
  await post({ agentId: null })
  assert.equal(writes.length, 1)
  assert.equal(logCalls.activities.length, 0)
})

test('the pages comment route answers 404 and writes nothing when the agent cannot reach the task', async () => {
  const logCalls = { runs: [], activities: [] }
  const { writes, post } = pagesRoute(logCalls, { reachable: false })
  const response = await post()
  assert.equal(response.statusCode, 404)
  assert.equal(logCalls.runs.length, 1)
  assert.equal(logCalls.runs[0][0].userId, 6)
  assert.equal(logCalls.runs[0][0].agentId, 'agent-1')
  assert.equal(logCalls.runs[0][1].taskId, 99)
  assert.equal(logCalls.activities.length, 0)
  assert.equal(writes.length, 0)
})

test('the pages comment route refuses another user as creator before any write', async () => {
  const logCalls = { runs: [], activities: [] }
  const { writes, post } = pagesRoute(logCalls)
  const response = await post({ creatorId: 7 })
  assert.equal(response.statusCode, 403)
  assert.equal(logCalls.runs.length, 0)
  assert.equal(writes.length, 0)
})

test('the pages comment route refuses an unknown kind before any write', async () => {
  const logCalls = { runs: [], activities: [] }
  const { writes, post } = pagesRoute(logCalls)
  const response = await post({ kind: 'status' })
  assert.equal(response.statusCode, 400)
  assert.equal(response.body.field, 'kind')
  assert.equal(logCalls.runs.length, 0)
  assert.equal(writes.length, 0)
})

function aiTool({ actingAgentId, redis }) {
  const logCalls = { runs: [], activities: [] }
  const writes = []
  const { createAddCommentTool } = load('src/lib/ai/tools/addComment.ts', {
    ai: { tool: (definition) => definition },
    '@/lib/prisma': { default: {
      task: { findUnique: async ({ where }) => ({ id: where.id, title: `Task ${where.id}`, projectId: 15, uniqueIndex: where.id, userId: 6 }) },
      user: { findUnique: async () => ({ id: 6, displayName: 'Owner' }) },
      comment: { findUnique: async () => null },
    } },
    '@/lib/ai/tools/execution': {
      withToolErrors: (fn) => fn,
      resolveTaskForTool: async (_user, { task_id }) => ({ task: { id: task_id } }),
    },
    '@/lib/ai/tools/helpers': {
      sanitizeForJson: (value) => value,
      commentInclude: () => ({}),
      mapCommentToResponse: (value) => value,
      applyDurableCommentAttribution: (value) => value,
    },
    '@/lib/media/inlineAgentImages.server': { inlineAgentImagesForUser: async (text) => text },
    '@/utils/controllers/comments/processMentions': {
      convertPlainTextMentionsToHtml: (text) => text,
      resolveTextMentions: async (text) => text,
    },
    '@/utils/helperFunctions/toStoredHtml': { toStoredHtml: (text) => text },
    '@/utils/controllers/comments/linkifyTicketRefs': { linkifyTicketRefs: async (text) => text },
    '@/utils/controllers/comments/createCommentService': { createCommentService: async (params) => {
      writes.push(params)
      return { id: 42, text: params.text, kind: params.kind ?? null }
    } },
    '@/utils/controllers/urls/extractUrlsFromContent': { buildMcpImageUrls: () => [], persistUrlsForComment: async () => {} },
    '@/lib/realtime/server': { broadcastTaskComment() {} },
    '@/lib/ai/chatStream/prompt': { COMMENT_TASK_LINK_RULE: '' },
    '@/lib/ai/chatStream/errors': { errorMessage: (error) => error.message },
    '@/lib/mcp/boards/links': { buildMcpTaskUrl: () => 'https://app.hypertask.ai/detail/project-15/9702' },
    ...agentRunsStubs(logCalls),
    ...(redis ? { '@/lib/ai/bulkConfirmation': { requireCrossMessageConfirmation: (input) => realConfirmation({ ...input, getRedisClient: async () => redis }) } } : {}),
  })
  const tool = createAddCommentTool({
    user: { id: 6 },
    actingAgentId,
    teamScope: actingAgentId ? null : undefined,
    confirmationSessionId: 'chat-9702',
    bulkPreviewsIssued: new Set(),
    sendStatus() {},
    body: {},
    inlineAgentImagesEnabled: false,
  }).hypertask_add_comment
  return { writes, logCalls, run: (input) => tool.execute(tool.inputSchema.parse(input)) }
}

class BulkRedis {
  constructor() {
    this.tokens = new Map()
    this.sets = new Map()
  }

  async getdel(key) {
    const value = this.tokens.get(key) ?? null
    this.tokens.delete(key)
    return value
  }

  async set(key, value) {
    this.tokens.set(key, value)
    return 'OK'
  }

  multi() {
    const commands = []
    const transaction = {
      sadd: (key, ...members) => {
        commands.push(() => {
          const set = this.sets.get(key) ?? new Set()
          let added = 0
          for (const member of members) {
            if (!set.has(member)) added++
            set.add(member)
          }
          this.sets.set(key, set)
          return added
        })
        return transaction
      },
      expire: () => {
        commands.push(() => 1)
        return transaction
      },
      exec: async () => commands.map((command) => [null, command()]),
    }
    return transaction
  }

  async srem(key, ...members) {
    return members.filter((member) => this.sets.get(key)?.delete(member)).length
  }

  async del(key) {
    return this.sets.delete(key) ? 1 : 0
  }
}

const { requireCrossMessageConfirmation: realConfirmation } = load('src/lib/ai/bulkConfirmation.ts', {
  '@/lib/redis': { getRedis: async () => { throw new Error('Tests must inject Redis') } },
})

test('the AI comment tool saves an agent note with no kind to the agent log', async () => {
  const tool = aiTool({ actingAgentId: 'agent-1' })
  const result = await tool.run({ task_id: 99, text: 'Status for the team' })
  assert.equal(result.success, true)
  assert.equal(result.routedTo, 'log')
  assert.equal(result.visibleToPeople, false)
  assert.equal(result.notice, AGENT_LOG_NOTE)
  assert.equal(result.activity.text, 'Status for the team')
  assert.equal(tool.logCalls.activities.length, 1)
  assert.equal(tool.writes.length, 0)
})

test('the AI comment tool saves a kind-less agent note that mentions a person to the agent log', async () => {
  const tool = aiTool({ actingAgentId: 'agent-1' })
  const result = await tool.run({ task_id: 99, text: '@Ann Lee status for the team', mentions: [{ user_id: 5, display_name: 'Ann Lee' }] })
  assert.equal(result.success, true)
  assert.equal(result.routedTo, 'log')
  assert.equal(result.visibleToPeople, false)
  assert.equal(result.activity.text, '@Ann Lee status for the team')
  assert.equal(tool.logCalls.activities.length, 1)
  assert.equal(tool.writes.length, 0)
})

test('the AI comment tool refuses a kind-less agent note with files before any write', async () => {
  const tool = aiTool({ actingAgentId: 'agent-1' })
  const result = await tool.run({ task_id: 99, text: 'Screenshot attached', images: ['https://cdn.hypertask.ai/shot.png'] })
  assert.equal(result.success, false)
  assert.equal(result.error, AGENT_LOG_NO_FILES)
  assert.equal(result.field, 'kind')
  assert.deepEqual(tool.logCalls.runs, [])
  assert.deepEqual(tool.logCalls.activities, [])
  assert.deepEqual(tool.writes, [])
})

test('a kind-less bulk agent note with files is refused before the preview', async () => {
  const tool = aiTool({ actingAgentId: 'agent-1', redis: new BulkRedis() })
  const result = await tool.run({ task_ids: [91, 92, 93, 94], text: 'Screenshot attached', images: ['https://cdn.hypertask.ai/shot.png'], confirmed: false })
  assert.equal(result.confirmation_required, undefined)
  assert.equal(result.error, AGENT_LOG_NO_FILES)
  assert.deepEqual(tool.logCalls.activities, [])
  assert.deepEqual(tool.writes, [])
})

test('the AI comment tool publishes an agent comment with files when it names a kind', async () => {
  const tool = aiTool({ actingAgentId: 'agent-1' })
  const result = await tool.run({ task_id: 99, text: 'QA passed.', kind: 'qa', images: ['https://cdn.hypertask.ai/shot.png'] })
  assert.equal(result.success, true)
  assert.equal(tool.writes.length, 1)
  assert.equal(tool.writes[0].kind, 'qa')
  assert.deepEqual(tool.logCalls.activities, [])
})

test('the AI comment tool still publishes an agent comment with a kind', async () => {
  const tool = aiTool({ actingAgentId: 'agent-1' })
  const result = await tool.run({ task_id: 99, text: 'QA passed.', kind: 'qa' })
  assert.equal(result.success, true)
  assert.equal(tool.writes.length, 1)
  assert.equal(tool.writes[0].kind, 'qa')
  assert.equal(tool.logCalls.activities.length, 0)
})

test('the AI comment tool keeps a person comment with no kind in the thread', async () => {
  const tool = aiTool({ actingAgentId: null })
  const result = await tool.run({ task_id: 99, text: 'Status for the team' })
  assert.equal(result.success, true)
  assert.equal(tool.writes.length, 1)
  assert.equal(tool.logCalls.activities.length, 0)
})

test('no comment audience flag is left to refuse an agent note with no kind', () => {
  const keys = require('./helpers/flag-files.cjs').load('src/lib/flags/keys.ts')
  const definitions = require('./helpers/flag-files.cjs').definitions()
  assert.equal(Object.keys(keys).filter((name) => name.includes('COMMENT_AUDIENCE')).length, 0)
  assert.equal(definitions.filter(({ key }) => key === 'htpr-9063-comment-audience').length, 0)
})

test('a stale htpr-9063 row can never turn the kind refusal back on', async () => {
  const path = require('node:path')
  const root = path.resolve(__dirname, '..')
  const flags = require('jiti').createJiti(__filename, { interopDefault: true, alias: { '@': path.join(root, 'src') } })(path.join(root, 'src/lib/flags.ts'))
  const staleRow = { featureFlag: { findUnique: async () => ({ mode: 'EVERYONE' }) } }
  assert.equal(flags.RETIRED_FEATURE_FLAG_KEYS.has('htpr-9063-comment-audience'), true)
  assert.equal(await flags.isFeatureEnabled('htpr-9063-comment-audience', 6, staleRow), false)
})

test('agent-facing tool text says an untyped agent comment goes to the agent log', () => {
  const hello = load('src/lib/mcp/hello/getHelloPayload.ts', {
    '@/lib/flags': { isFeatureEnabled: async () => false },
    '@/lib/mcp/hello/boards': { loadHelloBoards: async () => [] },
  })
  assert.match(hello.HELLO_CAPABILITIES.comments, /saved to the agent log/)
  assert.doesNotMatch(hello.HELLO_CAPABILITIES.comments, /is refused and nothing is saved/)
})

const bulkTaskIds = [91, 92, 93, 94]
const bulkIds = { task_ids: bulkTaskIds }

test('a bulk preview made without kind cannot be confirmed with kind qa', async () => {
  const redis = new BulkRedis()
  const preview = aiTool({ actingAgentId: 'agent-1', redis })
  const shown = await preview.run({ ...bulkIds, text: 'Nightly status', confirmed: false })
  assert.equal(shown.confirmation_required, true)
  assert.match(shown.message, /goes to the agent log/)
  assert.deepEqual(preview.writes, [])
  assert.deepEqual(preview.logCalls.activities, [])

  const tampered = aiTool({ actingAgentId: 'agent-1', redis })
  const refused = await tampered.run({ ...bulkIds, text: 'Nightly status', kind: 'qa', confirmed: true })
  assert.equal(refused.confirmation_required, true)
  assert.match(refused.message, /goes to the task thread/)
  assert.deepEqual(tampered.writes, [])
  assert.deepEqual(tampered.logCalls.activities, [])
})

test('a bulk preview made with kind qa cannot be confirmed without kind', async () => {
  const redis = new BulkRedis()
  const preview = aiTool({ actingAgentId: 'agent-1', redis })
  const shown = await preview.run({ ...bulkIds, text: 'Nightly status', kind: 'qa', confirmed: false })
  assert.equal(shown.confirmation_required, true)
  assert.match(shown.message, /goes to the task thread/)
  assert.deepEqual(preview.writes, [])

  const tampered = aiTool({ actingAgentId: 'agent-1', redis })
  const refused = await tampered.run({ ...bulkIds, text: 'Nightly status', confirmed: true })
  assert.equal(refused.confirmation_required, true)
  assert.deepEqual(tampered.writes, [])
  assert.deepEqual(tampered.logCalls.activities, [])
})

test('a bulk preview with kind done cannot be confirmed as kind qa', async () => {
  const redis = new BulkRedis()
  const preview = aiTool({ actingAgentId: 'agent-1', redis })
  assert.equal((await preview.run({ ...bulkIds, text: 'Nightly status', kind: 'done', confirmed: false })).confirmation_required, true)
  const tampered = aiTool({ actingAgentId: 'agent-1', redis })
  assert.equal((await tampered.run({ ...bulkIds, text: 'Nightly status', kind: 'qa', confirmed: true })).confirmation_required, true)
  assert.deepEqual(tampered.writes, [])
})

test('an unchanged private bulk preview still confirms and writes four agent log entries', async () => {
  const redis = new BulkRedis()
  const preview = aiTool({ actingAgentId: 'agent-1', redis })
  assert.equal((await preview.run({ ...bulkIds, text: 'Nightly status', confirmed: false })).confirmation_required, true)
  assert.deepEqual(preview.logCalls.activities, [])

  const yes = aiTool({ actingAgentId: 'agent-1', redis })
  const result = await yes.run({ ...bulkIds, text: 'Nightly status', confirmed: true })
  assert.equal(result.success, true)
  assert.equal(result.tasks.length, 4)
  assert.deepEqual(result.tasks.map((task) => task.routedTo), ['log', 'log', 'log', 'log'])
  assert.deepEqual(yes.logCalls.activities.map(([, , input]) => input.text), Array(4).fill('Nightly status'))
  assert.deepEqual(yes.writes, [])
})

test('an unchanged visible bulk preview still confirms and publishes four comments', async () => {
  const redis = new BulkRedis()
  const preview = aiTool({ actingAgentId: 'agent-1', redis })
  assert.equal((await preview.run({ ...bulkIds, text: 'QA passed.', kind: 'qa', confirmed: false })).confirmation_required, true)
  assert.deepEqual(preview.writes, [])

  const yes = aiTool({ actingAgentId: 'agent-1', redis })
  const result = await yes.run({ ...bulkIds, text: 'QA passed.', kind: 'qa', confirmed: true })
  assert.equal(result.success, true)
  assert.equal(yes.writes.length, 4)
  assert.deepEqual(yes.writes.map((write) => write.kind), ['qa', 'qa', 'qa', 'qa'])
  assert.deepEqual(yes.logCalls.activities, [])
})

test('a bulk preview for people never binds a person comment to a kind', async () => {
  const redis = new BulkRedis()
  const preview = aiTool({ actingAgentId: null, redis })
  assert.equal((await preview.run({ ...bulkIds, text: 'Nightly status', confirmed: false })).confirmation_required, true)
  const yes = aiTool({ actingAgentId: null, redis })
  const result = await yes.run({ ...bulkIds, text: 'Nightly status', confirmed: true })
  assert.equal(result.success, true)
  assert.equal(yes.writes.length, 4)
  assert.deepEqual(yes.writes.map((write) => write.kind), [undefined, undefined, undefined, undefined])
})
