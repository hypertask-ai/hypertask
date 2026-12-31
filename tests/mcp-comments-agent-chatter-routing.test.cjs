const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./task-route-loader.cjs')
const fixture = require('./fixtures/htpr-7341-igsh-266.json')
const routing = load('src/lib/mcp/operations/comments/agentChatterRouting.ts', {})

const { setup } = require('./helpers/comment-routing.cjs')

function assertComment(response, calls, kind) {
  assert.equal(response.status, 201)
  assert.equal(response.body.routedTo, 'comments')
  assert.equal(response.body.visibleToPeople, true)
  assert.equal(response.body.comment.kind, kind ?? null)
  assert.equal(calls.comments.length, 1)
  assert.equal(calls.comments[0].kind, kind)
  assert.equal(calls.activities.length, 0)
  assert.equal(calls.broadcasts.length, 1)
}

test('kind activity is written as a parsed thought without comment notifications', async () => {
  const { post, calls } = setup()
  const response = await post({ kind: 'activity' })
  assert.equal(response.status, 202)
  assert.equal(response.body.routedTo, 'log')
  assert.equal(response.body.visibleToPeople, false)
  assert.match(response.body.notice, /^Saved to the agent log/)
  assert.match(response.body.notice, /people do not see it/)
  assert.match(response.body.notice, /Add kind question, qa or done to post for people/)
  assert.equal(response.body.url, 'https://app.hypertask.ai/detail/project-15/7341')
  assert.ok(response.body.activity.id)
  assert.equal(response.body.activity.type, 'thought')
  assert.equal(response.body.activity.text, 'Progress & next step')
  assert.equal(response.body.comment, undefined)
  assert.equal(calls.comments.length, 0)
  assert.equal(calls.broadcasts.length, 0)
  assert.equal(calls.urls.length, 0)
  assert.deepEqual(calls.runs, [[{ userId: 6, agentId: 'agent-1', teamScope: null, displayName: 'Owner', source: 'agent' }, { taskId: 99, title: null, source: 'runtime' }]])
  assert.equal(calls.activities[0][2].type, 'THOUGHT')
})

for (const kind of routing.COMMENT_KINDS) {
  test(`agent kind ${kind} is still allowed as a persisted comment`, async () => {
    const { post, calls } = setup()
    assertComment(await post({ kind }), calls, kind)
    assert.equal(calls.runs.length, 0)
  })
}

test('human posts remain comments', async () => {
  const { post, calls } = setup({ human: true })
  assertComment(await post(), calls)
})

for (const field of ['reply_to_comment_id', 'reply_to_invocation_id']) {
  test(`${field} explicit agent replies remain comments`, async () => {
    const { post, calls } = setup()
    assertComment(await post({ [field]: 12, kind: 'qa' }), calls, 'qa')
    assert.equal(calls.comments[0][field === 'reply_to_comment_id' ? 'directReplySourceCommentId' : 'directReplyInvocationId'], 12)
  })
}

test('explicit agent Question that mentions a person stays a comment', async () => {
  const { post, calls } = setup({ textMentions: ['6'] })
  const text = '<p>What this is: The release is ready.</p><p>Question: Release this change?</p><p>My recommendation: Release it today.</p><p>Why: The checks are green.</p><p>Yes: Release now.</p><p>No: Wait for QA.</p>'
  assertComment(await post({ text, kind: 'question' }), calls, 'question')
  assert.equal(calls.runs.length, 0)
})

test('explicit agent post with a mentions list stays a comment', async () => {
  const { post, calls } = setup()
  assertComment(await post({ mentions: [{ user_id: 6, display_name: 'Valentin Yeo' }], kind: 'qa' }), calls, 'qa')
  assert.equal(calls.runs.length, 0)
})

for (const text of ['@Mohsin Rohani Approved to go live.', 'Yes and/or no both work.', 'We can fix/replace it today.', 'The Berlin branch is open.']) {
  test(`an agent reply with no kind is posted for people: ${text}`, async () => {
    const { post, calls } = setup()
    assertComment(await post({ text }), calls)
  })
}

for (const text of ['PR: #123', 'Claimed on branch feat/foo', 'Claimed by CEO RUNNER 4', 'Commit SHA abc1234', 'Resume command: claude --resume 12', 'Handoff notes: tests are green', 'Claimed YPER4-910', 'Pushed mcp-cli-api/htpr-11451, opening the PR next']) {
  test(`runner chatter is refused with the way to the agent log: ${text}`, async () => {
    const { post, calls } = setup()
    const response = await post({ text })
    assert.equal(response.status, 400)
    for (const lane of ['POST /api/mcp/comments with kind "activity"', 'hypertask_comments add', 'hypertask activity add', '/api/mcp/tasks/{taskId}/agent-activity']) assert.ok(response.body.error.includes(lane), lane)
    assert.equal(calls.comments.length + calls.activities.length, 0)
    assert.equal((await post({ text, kind: 'activity' })).status, 202)
  })
}

test('a long reply is not sent to the hidden log and a person cannot write there', async () => {
  const long = await setup().post({ text: 'One two three four five six seven eight nine ten eleven twelve thirteen.' })
  assert.equal(long.status, 400)
  assert.doesNotMatch(long.body.error, /kind "activity"/)
  const human = await setup({ human: true }).post({ kind: 'activity' })
  assert.deepEqual([human.status, human.body.field], [400, 'kind'])
})

for (const kind of ['chatter', null, '', 1]) {
  test(`invalid kind ${JSON.stringify(kind)} is rejected without writes`, async () => {
    const { post, calls } = setup()
    const response = await post({ kind })
    assert.equal(response.status, 400)
    assert.equal(response.body.field, 'kind')
    assert.equal(response.body.code, 'invalid_field')
    assert.deepEqual(response.body.allowed_values, ['question', 'qa', 'done', 'activity'])
    assert.equal(calls.comments.length + calls.activities.length + calls.runs.length, 0)
  })
}

for (const options of [{ noRun: true }, { noActivity: true }]) {
  test(`unavailable log refuses publication: ${JSON.stringify(options)}`, async () => {
    const { post, calls } = setup(options)
    const response = await post({ kind: 'activity' })
    assert.equal(response.status, 503)
    assert.equal(response.body.success, false)
    assert.equal(calls.comments.length, 0)
  })
}

test('with kind activity, agent progress stays in the log', async () => {
  const { post, calls } = setup()
  const response = await post({ kind: 'activity' })
  assert.equal(response.status, 202)
  assert.equal(response.body.routedTo, 'log')
  assert.equal(calls.comments.length, 0)
})

test('dry run reports routing without run, activity or comment writes', async () => {
  for (const [options, body, routedTo] of [[{}, { kind: 'activity' }, 'log'], [{}, {}, 'comments'], [{}, { kind: 'question' }, 'comments']]) {
    const { post, calls } = setup(options)
    const response = await post({ ...body, dry_run: true })
    assert.equal(response.status, 200)
    assert.equal(response.body.would.routedTo, routedTo)
    assert.equal(calls.comments.length + calls.activities.length + calls.runs.length, 0)
    assert.equal(calls.idempotency.length, 0)
  }
})

test('agent progress post with images stays a comment so the images are kept', async () => {
  const { post, calls } = setup()
  assertComment(await post({ images: ['https://example.com/shot.png'], kind: 'qa' }), calls, 'qa')
  assert.equal(calls.runs.length, 0)
})

test('logged text keeps link destinations', async () => {
  const { post, calls } = setup()
  const response = await post({ kind: 'activity', text: '<p>PR <a href="https://example.com/pull/1650">#1650</a> opened, see <a href="https://example.com/x">https://example.com/x</a></p>' })
  assert.equal(response.body.routedTo, 'log')
  assert.equal(calls.activities[0][2].text, 'PR #1650 (https://example.com/pull/1650) opened, see https://example.com/x')
})

test('idempotent retry writes the thought once and passes the client key through', async () => {
  const { post, calls } = setup()
  const first = await post({ kind: 'activity' }, 'request-1')
  const retry = await post({ kind: 'activity' }, 'request-1')
  assert.equal(first.body.routedTo, 'log')
  assert.equal(retry.body.routedTo, 'log')
  assert.equal(retry.body.visibleToPeople, false)
  assert.equal(retry.body.notice, first.body.notice)
  assert.equal(retry.body.idempotent_replayed, true)
  assert.equal(calls.runs.length, 1)
  assert.equal(calls.activities.length, 1)
  assert.equal(calls.activities[0][3], 'request-1')
  assert.equal(calls.comments.length, 0)
})

test('plain activity text is truncated at the real parser limit without splitting a surrogate pair', async () => {
  const { AGENT_RUN_ACTIVITY_TEXT_MAX_LENGTH: max } = load('src/lib/agentRuns/model.ts', {})
  const { post, calls } = setup({ formattedText: `<p>${'x'.repeat(max - 1)}😀end</p>` })
  const response = await post({ kind: 'activity' })
  assert.equal(response.body.routedTo, 'log')
  assert.equal(calls.activities[0][2].text, 'x'.repeat(max - 1))
})

test('task access denial happens before logging', async () => {
  const { post, calls } = setup({ noTask: true })
  assert.equal((await post()).status, 404)
  assert.equal(calls.comments.length + calls.runs.length + calls.activities.length, 0)
})

test('all six real IGSH-266 texts are kept in the log with kind activity', async () => {
  const { post, calls } = setup()
  let logCount = 0
  for (const { text } of fixture.comments) {
    const response = await post({ text, kind: 'activity' })
    assert.equal(response.status, 202)
    assert.equal(response.body.routedTo, 'log')
    logCount += response.body.routedTo === 'log' ? 1 : 0
  }
  assert.equal(logCount, 6)
  assert.equal(calls.activities.length, 6)
  assert.equal(calls.comments.length, 0)
})

test('only kind activity routes to the log', () => {
  assert.equal(routing.parseCommentPostKind(undefined), undefined)
  assert.equal(routing.parseCommentPostKind('activity'), 'activity')
  assert.throws(() => routing.parseCommentKind('activity'), /question, qa, done/)
  assert.throws(() => routing.parseCommentPostKind('chatter'), /question, qa, done/)
  assert.equal(routing.routeComment('activity'), 'log')
  for (const kind of [undefined, ...routing.COMMENT_KINDS]) assert.equal(routing.routeComment(kind), 'comments')
})

test('kind is stored on the real comment persistence create payload', async () => {
  const { persistComment } = load('src/utils/controllers/comments/persistComment.ts', {
    './agentCommentFanout': {},
  })
  const stop = new Error('persistence payload captured')
  for (const kind of routing.COMMENT_KINDS) {
    let stored
    const tx = {
      $queryRaw: async () => [{ id: 99 }],
      task: { findFirst: async () => ({ id: 99 }) },
      comment: { create: async ({ data }) => { stored = data; throw stop } },
    }
    await assert.rejects(persistComment({ prisma: { $transaction: (fn) => fn(tx) }, taskWriteAccessWhere: () => ({}) }, {
      kind, taskId: 99, creatorId: 6, currentUser: { id: 6 },
    }, 'Decision', 6, 10, []), (error) => error === stop)
    assert.equal(stored.kind, kind)
    assert.equal(stored.text, 'Decision')
  }
})

test('real MCP schemas accept kind for add and reject invalid or non-add kinds', () => {
  const schemas = load('src/lib/mcp-server/validations/comment.validation.ts', {})
  for (const kind of routing.COMMENT_KINDS) {
    assert.equal(schemas.validateAndSanitizeAddCommentInput({ task_id: 99, text: 'Summary', kind }).kind, kind)
    assert.equal(schemas.validateAndSanitizeAddCommentCrudInput({ action: 'add', task_id: 99, text: 'Summary', kind }).kind, kind)
  }
  assert.equal(schemas.validateAndSanitizeAddCommentInput({ task_id: 99, text: 'Summary', kind: 'activity' }).kind, 'activity')
  assert.throws(() => schemas.validateAndSanitizeAddCommentInput({ task_id: 99, text: 'Summary', kind: 'chatter' }))
  assert.throws(() => schemas.validateAndSanitizeAddCommentCrudInput({ action: 'update', comment_id: 42, text: 'Summary', kind: 'done' }))
})

test('real add-comment MCP tool forwards kind to its service', async () => {
  let params
  const { addCommentTool } = load('src/lib/mcp-server/tools/add-comment.tool.ts', {
    '../lib/services/comment.service': { CommentService: class {} },
    '../utils/executeWithService': { executeWithService: async (_ctx, _service, handler) => handler({ addComment: async (input) => { params = input; return { success: true } } }) },
  })
  await addCommentTool.execute({ action: 'add', task_id: 99, text: 'Decision?', kind: 'question' }, 'token')
  assert.equal(params.kind, 'question')
})

for (const enabled of [false, true]) {
  test(`image routing ignores forged booleans and uses same-call attachments, flag ${enabled}`, async () => {
    const forged = setup({ inlineImages: enabled });
    assert.equal((await forged.post({ has_image_attachments: true })).body.routedTo, "comments");
    const image = setup({ inlineImages: enabled });
    const response = await image.post({ kind: 'activity', attachments: [{ filename: "image.png", content_type: "image/png", url: "https://files.hypertask.app/image.png" }] });
    assert.equal(response.status, 400);
    assert.equal(response.body.field, "kind");
    const document = setup({ inlineImages: enabled });
    assert.equal((await document.post({ kind: 'activity', attachments: [{ filename: "report.pdf", content_type: "application/pdf", url: "https://files.hypertask.app/report.pdf" }] })).status, 400);
    const invalid = setup({ inlineImages: enabled });
    assert.equal((await invalid.post({ attachments: [{ filename: "image.png", content_type: "image/png" }] })).status, 400);
  });
}
