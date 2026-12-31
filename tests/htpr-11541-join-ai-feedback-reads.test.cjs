const test = require('node:test')
const assert = require('node:assert/strict')
const { loader } = require('./htpr-6927-fixtures.cjs')

const reporter = { id: 6, email: 'runner@hypertask.ai', displayName: 'Runner' }
const report = { surface: 'mcp', tool: 'hypertask_comments', status: 500, errorCode: 'tool-server-error', category: 'call_failed' }
const ticket = { id: 70, userId: 6, ticketNumber: 'HTPR-70', uniqueIndex: 70, projectId: 12057, createdAt: new Date(0) }

function setup({ open = null, closed = null, tally = null } = {}) {
  const projectReads = []
  const taskUpdates = []
  const commentUpdates = []
  const db = {
    user: { findUnique: async () => reporter },
    section: {
      findMany: async ({ where }) => where.OR
        ? [{ id: 2, section_title: 'Done' }]
        : [{ id: 2, section_title: 'Done', isDone: true }, { id: 3, section_title: 'Backlog', isDone: false }],
    },
    project: {
      findFirst: async (query) => {
        projectReads.push(query)
        return { uniqueIdentifier: 'HTPR', section: [{ id: 34534, section_title: 'Bugs' }] }
      },
    },
    label: { findFirst: async ({ where }) => ({ id: `id-${where.value}` }) },
    task: {
      findFirst: async ({ where }) => where.OR ? closed : open,
      update: async (query) => {
        taskUpdates.push(query)
        return { id: query.where.id }
      },
    },
    comment: {
      findFirst: async ({ where }) => where.task ? null : tally,
      update: async (query) => {
        commentUpdates.push(query)
        return { id: query.where.id }
      },
    },
    $queryRaw: async () => [{ locked: true }],
    $transaction: async (run) => run(db),
  }
  const load = loader({
    '@/lib/prisma': { __esModule: true, default: db },
    './rateLimit': { reserveFeedbackAttempt: async () => true, reserveFeedbackQuota: async () => true },
    '@/utils/controllers/tasks/createTaskCore': {
      createProvisionedTaskCore: async () => ({ task: { id: 1, ticketNumber: 'HTPR-1', uniqueIndex: 1 } }),
    },
    '@/utils/controllers/comments/createCommentService': { createCommentService: async () => ({ id: 5 }) },
    '@/lib/realtime/server': { broadcastTaskChange: async () => {} },
  })
  const { fileAiFeedback } = load('src/lib/aiFeedback/report.ts')
  return { file: () => fileAiFeedback(report, 6, { origin: 'agent' }), projectReads, taskUpdates, commentUpdates }
}

test('filing feedback joins the destination column onto the board lookup', async () => {
  const f = setup()
  const result = await f.file()
  assert.deepEqual(result, {
    success: true,
    ticketNumber: 'HTPR-1',
    url: 'https://app.hypertask.ai/detail/project-12057/1',
    deduped: false,
    count: 1,
  })
  assert.equal(f.projectReads.length, 1)
  assert.equal(f.projectReads[0].relationLoadStrategy, 'join')
  assert.deepEqual(f.projectReads[0].select, {
    uniqueIdentifier: true,
    section: {
      where: { deleted: false, visibility: true, id: 34534 },
      take: 1,
      select: { id: true, section_title: true },
    },
  })
  assert.equal(f.commentUpdates.length, 1)
  assert.deepEqual(f.commentUpdates[0].where, { id: 5 })
  assert.deepEqual(f.commentUpdates[0].select, { id: true })
})

test('reopening a closed ticket returns only ids from the comment and ticket writes', async () => {
  const f = setup({ closed: ticket, tally: { id: 9, text: '<p>Seen 3 times</p>', activity: null } })
  const result = await f.file()
  assert.equal(result.ticketNumber, 'HTPR-70')
  assert.equal(result.deduped, true)
  assert.equal(result.count, 4)
  assert.equal(f.commentUpdates.length, 1)
  assert.deepEqual(f.commentUpdates[0].where, { id: 9 })
  assert.match(f.commentUpdates[0].data.text, /Seen 4 times/)
  assert.deepEqual(f.commentUpdates[0].select, { id: true })
  assert.equal(f.taskUpdates.length, 1)
  assert.deepEqual(f.taskUpdates[0].where, { id: 70 })
  assert.equal(f.taskUpdates[0].data.sectionId, 3)
  assert.equal(f.taskUpdates[0].data.section, 'Backlog')
  assert.deepEqual(f.taskUpdates[0].select, { id: true })
})

test('repeating an open ticket returns only the comment id and never moves the ticket', async () => {
  const f = setup({ open: ticket, tally: { id: 9, text: '<p>Seen 3 times</p>', activity: null } })
  const result = await f.file()
  assert.equal(result.deduped, true)
  assert.equal(result.count, 4)
  assert.equal(f.commentUpdates.length, 1)
  assert.deepEqual(f.commentUpdates[0].select, { id: true })
  assert.equal(f.taskUpdates.length, 0)
})
