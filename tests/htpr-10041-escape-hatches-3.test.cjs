const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const {
  normalizeTaskInput,
  normalizeCreateTaskInput,
  extractTicketNumber,
  isHypertaskUrl,
} = loadModule('src/lib/mcp-server/utils/normalize-task-input.ts', {})

test('string ids are coerced to numbers without mutating the caller input', () => {
  const input = { id: '42', project_id: '15', unique_index: '10041' }
  assert.deepEqual(normalizeTaskInput(input), { task_id: 42, project_id: 15, unique_index: 10041 })
  assert.deepEqual(input, { id: '42', project_id: '15', unique_index: '10041' })
})

test('one-or-many task ids are coerced element by element', () => {
  assert.deepEqual(normalizeTaskInput({ task_id: ['42', 43] }), { task_id: [42, 43] })
  assert.deepEqual(normalizeTaskInput({ id: '42', task_id: [42] }), { task_id: [42] })
})

test('id and task_id must identify the same task', () => {
  assert.deepEqual(normalizeTaskInput({ id: '42', task_id: 42 }), { task_id: 42 })
  for (const input of [
    { id: 42, task_id: 43 },
    { id: '42', task_id: '43' },
    { id: 42, task_id: [42, 43] },
  ]) {
    assert.throws(() => normalizeTaskInput(input), (error) => {
      assert.equal(error.name, 'ZodError')
      const [issue] = error.issues
      assert.equal(issue.code, 'custom')
      assert.deepEqual(issue.path, ['task_id'])
      return true
    })
  }
})

test('a ticket URL becomes project_id plus unique_index', () => {
  assert.deepEqual(
    normalizeTaskInput({ ticket_number: 'https://app.hypertask.ai/detail/project-15/10041' }),
    { project_id: 15, unique_index: 10041 }
  )
  assert.deepEqual(
    normalizeTaskInput({ task_id: 10041, ticket_number: 'app.hypertask.ai/detail/project-15/10041' }),
    { project_id: 15, unique_index: 10041 }
  )
})

test('a plain ticket number is left untouched and unknown keys survive', () => {
  assert.deepEqual(normalizeTaskInput({ ticket_number: 'htpr-10041' }), { ticket_number: 'htpr-10041' })
  assert.deepEqual(normalizeTaskInput({ task_id: '42', unknown: true }), { task_id: 42, unknown: true })
})

test('create-task input coerces project and section ids only when they are strings', () => {
  assert.deepEqual(normalizeCreateTaskInput({ project_id: '15', section_id: '7' }), { project_id: 15, section_id: 7 })
  assert.deepEqual(normalizeCreateTaskInput({ project_id: 15, section_id: null }), { project_id: 15, section_id: null })
})

test('extractTicketNumber reads only real ticket keys', () => {
  assert.equal(extractTicketNumber('HTPR-10041'), 'HTPR-10041')
  assert.equal(extractTicketNumber('see htpr-10041 for detail'), 'HTPR-10041')
  assert.equal(extractTicketNumber('no ticket here'), null)
  assert.equal(extractTicketNumber(''), null)
  assert.equal(extractTicketNumber(42), null)
})

test('isHypertaskUrl accepts only detail URLs', () => {
  assert.equal(isHypertaskUrl('https://app.hypertask.ai/detail/project-15/10041'), true)
  assert.equal(isHypertaskUrl('HTPR-10041'), false)
  assert.equal(isHypertaskUrl(null), false)
})
