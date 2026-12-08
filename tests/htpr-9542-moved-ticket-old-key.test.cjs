const test = require('node:test')
const assert = require('node:assert/strict')
const { NextRequest } = require('next/server')
const { load } = require('./task-route-loader.cjs')
const { fixture, matches } = require('./helpers/agent-board-scope.cjs')

const moved = { id: 150, ticketNumber: 'FLEET-9' }
const oldKey = {
  id: 2,
  taskId: 150,
  projectId: 15,
  uniqueIndex: 1,
  ticketNumber: 'HTPR-15',
  createdAt: new Date('2026-11-02T00:00:00.000Z'),
}
const olderKey = {
  id: 1,
  taskId: 150,
  projectId: 20,
  uniqueIndex: 4,
  ticketNumber: 'INAI-4',
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
}

function harness({ aliasError = false, aliases = [oldKey, olderKey], occupants = [] } = {}) {
  const calls = []
  const db = {
    taskNumberAlias: {
      findMany: async (args) => {
        calls.push('alias')
        if (aliasError) throw new Error('alias down')
        return aliases.filter((row) => matches(row, args.where))
      },
    },
    task: {
      findMany: async (args) => {
        calls.push('task')
        return occupants.filter((row) => matches(row, args.where))
      },
    },
  }
  const mod = load('src/lib/mcp/tasks/previousTicketNumbers.ts', {
    '@/lib/prisma': { default: db },
  })
  return { ...mod, calls }
}

test('a moved ticket names old keys that still open it, newest first', async () => {
  const { previousTicketNumbersByTask } = harness()
  const names = await previousTicketNumbersByTask([moved])
  assert.deepEqual(names.get(150), ['HTPR-15', 'INAI-4'])
})

test('a reused old number is not named, and the current key is not repeated', async () => {
  const { previousTicketNumbersByTask } = harness({
    aliases: [
      oldKey,
      { ...olderKey, ticketNumber: 'FLEET-9' },
      { ...olderKey, id: 3, ticketNumber: '  ' },
    ],
    occupants: [{ id: 999, projectId: 15, uniqueIndex: 1, status: 'Normal' }],
  })
  const names = await previousTicketNumbersByTask([moved])
  assert.equal(names.get(150), undefined)
})

test('the same old key is named once', async () => {
  const { previousTicketNumbersByTask } = harness({
    aliases: [oldKey, { ...oldKey, id: 3, ticketNumber: 'htpr-15', createdAt: new Date('2026-10-01T00:00:00.000Z') }],
  })
  const names = await previousTicketNumbersByTask([moved])
  assert.deepEqual(names.get(150), ['HTPR-15'])
})

test('an old-key lookup failure leaves the ticket without old keys', async () => {
  const { nameMovedTicketKeys, calls } = harness({ aliasError: true })
  const [task] = await nameMovedTicketKeys(6, [moved])
  assert.equal(task.previousTicketNumbers, undefined)
  assert.deepEqual(calls, ['alias'])
})

function request(url, body) {
  return new NextRequest(`http://localhost${url}`, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : {})
}

test('move and get name the old key, and a ticket that never moved stays unchanged', async () => {
  const f = fixture()
  const task = f.tasks.find((row) => row.id === 150)
  task.projectId = 4060
  task.project = f.projects.find((project) => project.id === 4060)
  task.uniqueIndex = 9
  task.ticketNumber = 'FLEET-9'
  const aliases = [oldKey]
  f.prisma.taskNumberAlias.findMany = async (args = {}) => aliases.filter((row) => matches(row, args.where))
  const loadMove = () => f.load('src/lib/mcp/operations/tasks/move/operation.ts', {
    '@/lib/mcp/routeWrapper': {
      ...f.mocks['@/lib/mcp/routeWrapper'],
      withMcpRouteMutationLease: async (_db, _actor, run) => run(),
    },
    '@/utils/controllers/tasks/moveToDifferentBoard': {
      moveTaskToDifferentBoard: async () => ({ success: true, task }),
    },
    '@/utils/controllers/activities/createLabelActivity': {},
    '@/utils/controllers/urls/extractUrlsFromContent': {},
    '@/lib/agentWebhooks/outbox': {},
  }).POST
  const movedResponse = await loadMove()(request('/api/mcp/tasks/move', {
    task_id: 150,
    target_project_id: 4060,
    target_section_id: 4060,
  }))
  assert.equal(movedResponse.status, 200)
  const movedBody = await movedResponse.json()
  assert.equal(movedBody.task.ticketNumber, 'FLEET-9')
  assert.deepEqual(movedBody.task.previousTicketNumbers, ['HTPR-15'])

  const read = f.load('src/lib/mcp/operations/tasks/operation.ts').GET
  const one = await (await read(request('/api/mcp/tasks?task_id=150'))).json()
  assert.deepEqual(one.tasks.find((row) => row.id === 150).previousTicketNumbers, ['HTPR-15'])
  const board = await (await read(request('/api/mcp/tasks?project_id=4060'))).json()
  assert.deepEqual(board.tasks.find((row) => row.id === 150).previousTicketNumbers, ['HTPR-15'])
  assert.equal(board.tasks.find((row) => row.id === 40600).previousTicketNumbers, undefined)
})
