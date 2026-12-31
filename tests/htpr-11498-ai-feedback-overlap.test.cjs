const test = require('node:test')
const assert = require('node:assert/strict')
const { loader } = require('./htpr-6927-fixtures.cjs')

const internal = { id: 6, email: 'runner@hypertask.ai', displayName: 'Runner' }
const report = { surface: 'mcp', tool: 'hypertask_comments', status: 500, errorCode: 'tool-server-error', category: 'call_failed', kind: 'friction', note: 'Label list ignores --json, so jq fails' }
const closedTask = { id: 70, userId: 6, ticketNumber: 'HTPR-70', uniqueIndex: 70, projectId: 12057, createdAt: new Date(0) }

function setup({ closed = null, tally = null, attemptAllowed = true, writeError, sectionError } = {}) {
  const active = new Set()
  const overlaps = new Set()
  const events = []
  const moves = []
  const created = []
  const during = async (name, work) => {
    for (const other of active) overlaps.add([name, other].sort().join('+'))
    active.add(name)
    events.push(`${name}:start`)
    await new Promise((resolve) => setTimeout(resolve, 15))
    active.delete(name)
    events.push(`${name}:end`)
    return work()
  }
  const fail = (error, value) => {
    if (error) throw error
    return value
  }
  const db = {
    user: { findUnique: ({ select }) => select.email ? during('note', () => internal) : Promise.resolve(internal) },
    section: { findMany: ({ where }) => where.OR
      ? during('done', () => [{ id: 2, section_title: 'Done' }])
      : during('reopen', () => fail(sectionError, [{ id: 2, section_title: 'Done', isDone: true }, { id: 3, section_title: 'Backlog', isDone: false }])) },
    project: { findFirst: async () => ({ uniqueIdentifier: 'HTPR', section: [{ id: 1, section_title: 'Bugs' }] }) },
    label: {
      findFirst: ({ where }) => during(where.value, () => null),
      create: async ({ data }) => ({ id: `id-${data.value}` }),
    },
    task: {
      findFirst: async ({ where }) => where.OR ? closed : null,
      update: async ({ data }) => { events.push('move'); moves.push(data) },
    },
    comment: {
      findFirst: async ({ where }) => where.task ? null : tally,
      update: () => during('write', () => fail(writeError, {})),
    },
    $queryRaw: async () => [{ locked: true }],
    $transaction: async (run) => run(db),
  }
  const load = loader({
    '@/lib/prisma': { __esModule: true, default: db },
    './rateLimit': { reserveFeedbackAttempt: async () => attemptAllowed, reserveFeedbackQuota: async () => true },
    '@/utils/controllers/tasks/createTaskCore': { createProvisionedTaskCore: async (options) => {
      created.push(options)
      return { task: { id: 1, ticketNumber: 'HTPR-1', uniqueIndex: 1 } }
    } },
    '@/utils/controllers/comments/createCommentService': { createCommentService: () => during('create', () => ({ id: 5 })) },
    '@/lib/realtime/server': { broadcastTaskChange: async () => {} },
  })
  const { fileAiFeedback } = load('src/lib/aiFeedback/report.ts')
  return { file: (input = report) => fileAiFeedback(input, 6, { origin: 'agent' }), overlaps, events, moves, created }
}

test('the note check overlaps the done columns, and both labels overlap in order', async () => {
  const f = setup()
  const result = await f.file()
  assert.equal(result.deduped, false)
  assert.ok(f.overlaps.has('done+note'))
  assert.ok(f.overlaps.has('agent-friction+ai-feedback'))
  assert.deepEqual(f.created[0].labelIds, ['id-ai-feedback', 'id-agent-friction'])
})

test('a report without a friction kind only gets the feedback label', async () => {
  const f = setup()
  await f.file({ ...report, kind: 'bug' })
  assert.deepEqual(f.created[0].labelIds, ['id-ai-feedback'])
  assert.equal(f.events.includes('agent-friction:start'), false)
})

test('a refused attempt starts no lookup', async () => {
  const f = setup({ attemptAllowed: false })
  await assert.rejects(f.file(), { status: 429 })
  assert.deepEqual(f.events, [])
})

for (const [name, tally, write] of [
  ['updated', { id: 9, text: '', activity: null }, 'write'],
  ['created', null, 'create'],
]) {
  test(`reopening overlaps the ${name} comment with the column lookup, then moves the ticket`, async () => {
    const f = setup({ closed: closedTask, tally })
    const result = await f.file()
    assert.equal(result.deduped, true)
    assert.ok(f.overlaps.has([write, 'reopen'].sort().join('+')))
    assert.equal(f.events.at(-1), 'move')
    assert.equal(f.moves.length, 1)
    assert.equal(f.moves[0].sectionId, 3)
  })
}

test('a failed comment write surfaces its error and never moves the ticket', async () => {
  const f = setup({ closed: closedTask, tally: { id: 9, text: '', activity: null }, writeError: new Error('write failed'), sectionError: new Error('lookup failed') })
  await assert.rejects(f.file(), /write failed/)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(f.moves, [])
})
