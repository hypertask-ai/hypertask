const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const routePath = path.join(root, 'src/lib/mcp/operations/comments/operation.ts')
const servicePath = path.join(
  root,
  'src/lib/mcp-server/lib/services/comment.service.ts'
)
const routeSource = fs.readFileSync(routePath, 'utf8').replace(/\s+/g, ' ')
const responseSource = fs.readFileSync(path.join(root, 'src/lib/mcp/operations/comments/commentResponse.ts'), 'utf8').replace(/\s+/g, ' ')
const serviceSource = fs.readFileSync(servicePath, 'utf8').replace(/\s+/g, ' ')

const jiti = require('jiti')(
  path.join(root, 'tests/mcp-comment-activity-entry.cjs'),
  {
    interopDefault: true,
    alias: { '@': path.join(root, 'src') },
  }
)
const { withActivityMetadata } = jiti(
  path.join(root, 'src/lib/mcp/comments/activityMetadata.ts')
)
const { GetCommentsInputSchema } = jiti(
  path.join(root, 'src/lib/mcp-server/validations/comment.validation.ts')
)

test('comments query excludes activity by default', () => {
  assert.match(
    routeSource,
    /const includeActivity = searchParams\.get\('include_activity'\) === 'true'/
  )
  assert.match(
    routeSource,
    /const commentWhere: Prisma\.CommentWhereInput = includeActivity \? \{ taskId: task\.id \} : \{ taskId: task\.id, activity: \{ equals: Prisma\.DbNull \} \}/
  )
  assert.equal(
    GetCommentsInputSchema.parse({ task_id: 42 }).include_activity,
    false
  )
})

test('include_activity=true drops the DbNull filter and passes through the MCP client', () => {
  assert.match(
    routeSource,
    /includeActivity \? \{ taskId: task\.id \} : \{ taskId: task\.id, activity:/
  )
  assert.match(
    routeSource,
    /listQuery\?\.sortOrder \?\? \(sortOrder as 'asc' \| 'desc'\)/
  )
  assert.doesNotMatch(routeSource, /includeActivity \? 'asc'/)
  assert.equal(
    GetCommentsInputSchema.parse({
      task_id: 42,
      include_activity: true,
    }).include_activity,
    true
  )
  assert.match(
    serviceSource,
    /queryParams\.append\('include_activity', 'true'\)/
  )
})

test('comment agent identities are filtered for the task board', () => {
  assert.match(responseSource, /select: mcpVisibleAgentSelect\(userId, projectId\)/)
  assert.match(
    responseSource,
    /mapVisibleMcpAgent\(comment\.agent, userId, projectId\)/
  )
  assert.match(responseSource, /!comment\.agent \? !comment\.agentDisplayName/)
  assert.match(responseSource, /overlayDurableAgentDisplayName\(/)
  assert.match(
    routeSource,
    /mapCommentToResponse\(comment, user\.id, task\.projectId, includeActivity, reactionAgents\)/
  )
})

test('activity serialization preserves TaskLabel status and label payload', () => {
  assert.match(
    responseSource,
    /if \(!includeActivity\) return mappedComment return withActivityMetadata\(mappedComment, comment\.activity\)/
  )

  const activity = {
    type: 'TaskLabel',
    status: 'Removed',
    data: {
      fromUser: { id: 6, displayName: 'Valentin' },
      toLabel: { label: { id: 75, value: 'Recovery' } },
    },
  }

  const serialized = withActivityMetadata(
    { id: 5107, text: '', createdAt: '2026-08-07T00:00:00.000Z' },
    activity
  )

  assert.equal(serialized.type, 'activity')
  assert.equal(serialized.activity.status, 'Removed')
  assert.equal(serialized.activity.data.toLabel.label.value, 'Recovery')
  assert.equal(serialized.activity.data.fromUser.displayName, 'Valentin')

  const comment = withActivityMetadata({ id: 5108, text: '<p>Done</p>' }, null)
  assert.equal(comment.type, 'comment')
  assert.equal(comment.activity, null)
})
