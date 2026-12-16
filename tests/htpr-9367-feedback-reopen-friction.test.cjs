const test = require('node:test')
const assert = require('node:assert/strict')
const { loader } = require('./htpr-6927-fixtures.cjs')
const { stubFlags } = require('./helpers/flags.cjs')

const FLAG = 'htpr-9367-feedback-reopen-friction'
const internal = { id: 6, email: 'valentin.yeo@gmail.com', displayName: 'Valentin Yeo' }

function setup(flagOn, sectionsByProject = {}) {
  const created = [], comments = [], rows = [], labels = [{ id: 'label-ai', value: 'ai-feedback' }]
  const labelCreates = [], commentUpdates = [], taskUpdates = [], flagReads = []
  const defaultSections = {
    12057: [
      { id: 2, section_title: 'Done', isDone: true },
      { id: 1, section_title: 'Todo', isDone: false },
      { id: 3, section_title: 'Backlog', isDone: false },
    ],
  }
  const sectionRows = { ...defaultSections, ...sectionsByProject }
  const db = {
    section: {
      findMany: async ({ where }) => {
        const rows = sectionRows[where.projectId] ?? []
        if (where.OR) return rows.filter((item) => item.isDone === true || item.section_title === 'Done')
        return rows
      },
    },
    project: { findFirst: async () => ({ uniqueIdentifier: 'HTPR', section: [{ id: 1, section_title: 'Todo' }] }) },
    user: { findUnique: async () => internal },
    label: {
      findFirst: async ({ where }) => labels.find((label) => label.value === where.value) ?? null,
      create: async ({ data }) => {
        const label = { id: `label-${data.value}`, value: data.value }
        labels.push(label)
        labelCreates.push(data)
        return label
      },
    },
    task: {
      findFirst: async ({ where }) => {
        const marker = where.description_?.is?.content?.contains
        if (!marker) return null
        const row = where.AND
          ? rows.find((item) => item.section !== 'Done' && item.description.includes(marker))
          : rows.find((item) => item.section === 'Done' && item.description.includes(marker))
        return row ? { ...row } : null
      },
      findMany: async () => [],
      update: async ({ where, data }) => {
        taskUpdates.push({ where, data })
        Object.assign(rows.find((row) => row.id === where.id), data)
      },
    },
    comment: {
      findFirst: async ({ where }) => {
        if (where.task) {
          const closed = Boolean(where.task.OR)
          const comment = comments.find((item) => item.agentId === null && item.text.includes(where.text.contains))
          const row = comment && rows.find((item) => item.id === comment.taskId && (closed ? item.section === 'Done' : item.section !== 'Done'))
          return row ? { task: { ...row } } : null
        }
        return comments.find((item) => item.taskId === where.taskId && item.creatorId === where.creatorId && item.agentId === null && item.text.includes(where.text.contains)) ?? null
      },
      findMany: async () => [],
      update: async ({ where, data }) => {
        commentUpdates.push({ commentId: where.id, text: data.text })
        Object.assign(comments.find((comment) => comment.id === where.id), data)
      },
    },
    $queryRaw: async () => [{ locked: true }],
    $transaction: async (run) => run(db),
  }
  const load = loader({
    '@/lib/prisma': { __esModule: true, default: db },
    './rateLimit': { reserveFeedbackAttempt: async () => true, reserveFeedbackQuota: async () => true },
    '@/lib/flags': {
      ...stubFlags({ [FLAG]: async (key, userId) => { flagReads.push({ key, userId }); return flagOn } }),
      FEATURE_FLAG_OWNER_USER_ID: 6,
      FEATURE_FLAG_QA_USER_ID: 985,
      featureFlagCandidateUserIds: async () => [6, 985],
    },
    '@/utils/controllers/tasks/createTaskCore': { createProvisionedTaskCore: async (options) => {
      const task = { ...options, id: created.length + 1, ticketNumber: `HTPR-${8000 + created.length}`, uniqueIndex: 8000 + created.length, section: 'Todo', sectionId: 1 }
      created.push(task)
      rows.push(task)
      return { task }
    } },
    '@/utils/controllers/comments/createCommentService': { createCommentService: async (options) => {
      const comment = { ...options, id: comments.length + 1, agentId: null }
      comments.push(comment)
      return comment
    } },
    '@/lib/realtime/server': { broadcastTaskChange: async () => {} },
  })
  return { ...load('src/lib/aiFeedback/report.ts'), load, created, comments, rows, labelCreates, commentUpdates, taskUpdates, flagReads }
}

const serverError = { surface: 'api', tool: 'hypertask_tasks', status: 500, errorCode: 'upstream', category: 'call_failed' }

test('friction reports attach agent-friction beside ai-feedback while bug reports keep only ai-feedback', async () => {
  const f = setup(true)
  await f.fileAiFeedback({ ...serverError, kind: 'friction', note: 'List ignores json flag' }, 6, { origin: 'agent', agentName: 'Runner' })
  assert.deepEqual(f.created[0].labelIds, ['label-ai', 'label-agent-friction'])
  assert.deepEqual(f.labelCreates, [{ projectId: 12057, value: 'agent-friction' }])
  await f.fileAiFeedback({ ...serverError, tool: 'hypertask_comments', kind: 'bug' }, 6, { origin: 'agent', agentName: 'Runner' })
  assert.deepEqual(f.created[1].labelIds, ['label-ai'])
  assert.equal(f.flagReads.every((read) => read.key === FLAG && read.userId === 6), true)
})

test('a repeat of a closed feedback fingerprint reopens the ticket to Backlog and updates its tally once', async () => {
  const f = setup(true)
  const input = { ...serverError, surface: 'mcp' }
  const fp = f.load('src/lib/aiFeedback/input.ts').feedbackFingerprint(input)
  f.rows.push({ id: 88, section: 'Done', sectionId: 2, projectId: 12057, userId: 6, ticketNumber: 'HTPR-8100', uniqueIndex: 8100, description: `<p>Fingerprint: ai-fb-${fp.slice(0, 12)}</p>` })
  f.comments.push({ id: 91, taskId: 88, creatorId: 6, agentId: null, text: `<p>AI feedback tally: ai-fb-${fp.slice(0, 12)}</p><p>Seen 3 times</p>` })
  const result = await f.fileAiFeedback(input, 6, { origin: 'agent', agentName: 'Runner' })
  assert.equal(result.success, true)
  assert.equal(result.ticketNumber, 'HTPR-8100')
  assert.equal(result.deduped, true)
  assert.equal(result.count, 4)
  assert.equal(f.created.length, 0)
  assert.equal(f.comments.length, 1)
  assert.equal(f.commentUpdates.length, 1)
  assert.match(f.comments[0].text, /Seen 4 times/)
  assert.equal(f.taskUpdates.length, 1)
  assert.equal(f.taskUpdates[0].where.id, 88)
  assert.equal(f.taskUpdates[0].data.sectionId, 3)
  assert.equal(f.taskUpdates[0].data.section, 'Backlog')
  assert.notEqual(f.taskUpdates[0].data.sectionId, 4389)
})

test('reopen resolves the destination section inside the task board and falls back to its first open section', async () => {
  const f = setup(true, {
    12057: [
      { id: 2, section_title: 'Done', isDone: true },
      { id: 7, section_title: 'Inbox', isDone: false },
      { id: 8, section_title: 'Doing', isDone: false },
    ],
  })
  const input = { ...serverError, surface: 'mcp' }
  const fp = f.load('src/lib/aiFeedback/input.ts').feedbackFingerprint(input)
  f.rows.push({ id: 88, section: 'Done', sectionId: 2, projectId: 12057, userId: 6, ticketNumber: 'HTPR-8100', uniqueIndex: 8100, description: `<p>Fingerprint: ai-fb-${fp.slice(0, 12)}</p>` })
  f.comments.push({ id: 91, taskId: 88, creatorId: 6, agentId: null, text: `<p>AI feedback tally: ai-fb-${fp.slice(0, 12)}</p><p>Seen 3 times</p>` })
  await f.fileAiFeedback(input, 6, { origin: 'agent', agentName: 'Runner' })
  assert.equal(f.taskUpdates.length, 1)
  assert.equal(f.taskUpdates[0].data.sectionId, 7)
  assert.equal(f.taskUpdates[0].data.section, 'Inbox')
})

test('reopen skips the section update when the task board has no open section', async () => {
  const f = setup(true, { 12057: [{ id: 2, section_title: 'Done', isDone: true }] })
  const input = { ...serverError, surface: 'mcp' }
  const fp = f.load('src/lib/aiFeedback/input.ts').feedbackFingerprint(input)
  f.rows.push({ id: 88, section: 'Done', sectionId: 2, projectId: 12057, userId: 6, ticketNumber: 'HTPR-8100', uniqueIndex: 8100, description: `<p>Fingerprint: ai-fb-${fp.slice(0, 12)}</p>` })
  f.comments.push({ id: 91, taskId: 88, creatorId: 6, agentId: null, text: `<p>AI feedback tally: ai-fb-${fp.slice(0, 12)}</p><p>Seen 3 times</p>` })
  const result = await f.fileAiFeedback(input, 6, { origin: 'agent', agentName: 'Runner' })
  assert.equal(result.success, true)
  assert.equal(f.taskUpdates.length, 0)
})

test('server error reports carry the scrubbed short error detail', async () => {
  const f = setup(true)
  await f.fileAiFeedback({
    ...serverError,
    error: 'Query failed for owner@example.com using vck_9f8e7d6c5b4a and Bearer secret-token',
  }, 6, { origin: 'agent', agentName: 'Runner' })
  const ticket = f.created[0]
  assert.equal(ticket.description.includes('owner@example.com'), false)
  assert.equal(ticket.description.includes('vck_'), false)
  assert.equal(JSON.stringify(ticket).includes('secret-token'), false)
  assert.match(f.comments[0].text, /<p>Error: Query failed for using and<\/p>/)
  assert.match(f.comments[0].text, /<p>Error code: upstream<\/p>/)
  assert.match(f.comments[0].text, /<p>HTTP status: 500<\/p>/)
  assert.match(f.comments[0].text, /<p>Tool: hypertask_tasks<\/p>/)
})

test('flag off preserves one label, duplicate filing for closed fingerprints and dropped error text', async () => {
  const friction = setup(false)
  await friction.fileAiFeedback({ ...serverError, kind: 'friction', note: 'List ignores json flag' }, 6, { origin: 'agent', agentName: 'Runner' })
  assert.deepEqual(friction.created[0].labelIds, ['label-ai'])
  assert.deepEqual(friction.labelCreates, [])
  assert.equal(friction.comments[0].text.includes('<p>Error:'), false)

  const closed = setup(false)
  const input = { ...serverError, surface: 'mcp' }
  const fp = closed.load('src/lib/aiFeedback/input.ts').feedbackFingerprint(input)
  closed.rows.push({ id: 88, section: 'Done', sectionId: 2, projectId: 12057, userId: 6, ticketNumber: 'HTPR-8100', uniqueIndex: 8100, description: `<p>Fingerprint: ai-fb-${fp.slice(0, 12)}</p>` })
  const result = await closed.fileAiFeedback({ ...input, error: 'private detail' }, 6, { origin: 'agent', agentName: 'Runner' })
  assert.equal(result.deduped, false)
  assert.equal(closed.created.length, 1)
  assert.equal(closed.taskUpdates.length, 0)
  assert.equal(closed.comments[0].text.includes('<p>Error:'), false)
  assert.match(closed.comments[0].text, /Free text was supplied and not stored/)
})
