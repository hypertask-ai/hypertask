const test = require('node:test')
const assert = require('node:assert/strict')
const { loader, instantRetryQuiet } = require('./htpr-6927-fixtures.cjs')

function setup({ flagError = false } = {}) {
  const filed = [], pending = []
  const load = loader({
    '@vercel/functions': { waitUntil: work => pending.push(work) },
    '@/lib/flags': { isFeatureEnabled: async () => {
      if (flagError) throw new Error('flags unavailable')
      return false
    } },
    './report': { fileAiFeedback: async (input) => { filed.push(input) } },
    './callerFixable': { callerCanFixRefusal: () => false, quietFixableReports: async () => false },
    './retryQuiet': instantRetryQuiet(),
  })
  const { observeFeedbackTools } = load('src/lib/aiFeedback/automatic.ts')
  return { filed, pending, observeFeedbackTools }
}

async function fail(options, error) {
  const f = setup(options)
  const [tool] = f.observeFeedbackTools([{ name: 'hypertask_tasks', execute: async () => { throw error } }], 42)
  await assert.rejects(tool.execute({}, 'token'), thrown => thrown === error)
  await Promise.all(f.pending)
  return f.filed
}

const withStatus = status => Object.assign(new Error('Task not found or access denied'), { status })

test('not found skipped: a 404 tool failure files no feedback and still reaches the caller', async () => {
  assert.deepEqual(await fail({}, withStatus(404)), [])
})

test('server error still filed: a 500 tool failure files feedback', async () => {
  const filed = await fail({}, withStatus(500))
  assert.equal(filed.length, 1)
  assert.equal(filed[0].status, 500)
})

test('not-found answers stay quiet even when the flag store is unavailable', async () => {
  const filed = await fail({ flagError: true }, withStatus(404))
  assert.deepEqual(filed, [])
})

test('a 400 tool failure still files feedback', async () => {
  const filed = await fail({}, withStatus(400))
  assert.equal(filed.length, 1)
})
