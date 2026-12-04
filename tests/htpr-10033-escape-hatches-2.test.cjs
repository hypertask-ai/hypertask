const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const listQuery = loadModule('src/lib/mcp/listQuery.ts')

const tasks = [
  { id: 1, title: 'Write the brief', status: 'Todo', section: 'To Do', updatedAt: '2026-01-01T00:00:00.000Z' },
  { id: 2, title: 'Ship the brief', status: 'Done', section: 'Done', updatedAt: '2026-02-01T00:00:00.000Z' },
  { id: 3, title: 'Review the brief', status: 'Todo', section: 'To Do', updatedAt: '2026-03-01T00:00:00.000Z' },
]

test('projectRows keeps only the requested fields on typed rows', () => {
  assert.deepEqual(listQuery.projectRows(tasks, ['id', 'title']), [
    { id: 1, title: 'Write the brief' },
    { id: 2, title: 'Ship the brief' },
    { id: 3, title: 'Review the brief' },
  ])
})

test('projectRows returns the rows untouched when no fields are requested', () => {
  assert.equal(listQuery.projectRows(tasks, [])[0], tasks[0])
})

test('applyCollectionQuery filters, sorts and paginates typed rows', () => {
  const parsed = listQuery.parseListQueryFromArgs({ filter: { status: 'todo' }, sort: 'title:desc', limit: 2 })
  const page = listQuery.applyCollectionQuery(tasks, parsed)
  assert.equal(page.total, 2)
  assert.deepEqual(page.items.map((task) => task.id), [1, 3])
  assert.equal(page.nextCursor, null)
})

test('applyCollectionQuery projects fields after filtering and reports the unpaged total', () => {
  const parsed = listQuery.parseListQueryFromArgs({ query: 'brief', fields: 'id', limit: 2 })
  const page = listQuery.applyCollectionQuery(tasks, parsed, { searchFields: ['title'] })
  assert.equal(page.total, 3)
  assert.deepEqual(page.items, [{ id: 1 }, { id: 2 }])
  assert.equal(page.nextCursor, '2')
})

test('applyCollectionQuery rejects a cursor that no typed row matches', () => {
  assert.throws(
    () => listQuery.applyCollectionQuery(tasks, listQuery.parseListQueryFromArgs({ cursor: 'missing' })),
    listQuery.ListQueryParseError,
  )
})

test('createLabelActivity stores the label value the caller passed and drops a missing label', async () => {
  const createLabelActivity = loadModule('src/utils/controllers/activities/createLabelActivity.ts', {
    './createActivity': { __esModule: true, default: async (args) => args },
  }).default
  const userObj = { id: 7, displayName: null, email: null, photoURL: null }
  const withLabel = await createLabelActivity({
    userObj,
    toTaskLabel: { id: 4, taskId: 11, labelId: 'label-a', label: { id: 'label-a', value: null } },
    taskId: 11,
    status: 'Assigned',
  })
  assert.deepEqual(withLabel.activityBody.data.toLabel, {
    id: 4,
    taskId: 11,
    labelId: 'label-a',
    label: { id: 'label-a', value: '' },
  })
  assert.equal(withLabel.activityBody.data.fromUserId, 7)
  assert.equal(withLabel.activityBody.data.fromUserDisplayName, '')

  const withoutLabel = await createLabelActivity({
    userObj,
    toTaskLabel: { id: 5, taskId: 11, labelId: 'label-b', label: null },
    taskId: 11,
    status: 'Removed',
  })
  assert.deepEqual(withoutLabel.activityBody.data.toLabel, { id: 5, taskId: 11, labelId: 'label-b' })
})
