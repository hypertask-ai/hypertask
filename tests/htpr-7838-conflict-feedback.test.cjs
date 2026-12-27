const test = require('node:test')
const assert = require('node:assert/strict')
const { loader, instantRetryQuiet } = require('./htpr-6927-fixtures.cjs')

function setup() {
  const filed = [], pending = []
  const load = loader({
    '@vercel/functions': { waitUntil: work => pending.push(work) },
    '@/lib/flags': { isFeatureEnabled: async () => false },
    './report': { fileAiFeedback: async (input) => { filed.push(input) } },
    './callerFixable': { callerCanFixRefusal: () => false, quietFixableReports: async () => false },
    './retryQuiet': instantRetryQuiet(),
  })
  const { observeFeedbackTools } = load('src/lib/aiFeedback/automatic.ts')
  return { filed, pending, observeFeedbackTools }
}

async function fail(error) {
  const f = setup()
  const [tool] = f.observeFeedbackTools([{ name: 'hypertask_tasks', execute: async () => { throw error } }], 42)
  await assert.rejects(tool.execute({}, 'token'), thrown => thrown === error)
  await Promise.all(f.pending)
  return f.filed
}

const withStatus = status => Object.assign(new Error('request failed'), { status })

test('conflict skipped: a 409 tool failure files no feedback and still reaches the caller', async () => {
  assert.deepEqual(await fail(withStatus(409)), [])
})

test('server error still filed: a 500 tool failure files feedback', async () => {
  const filed = await fail(withStatus(500))
  assert.equal(filed.length, 1)
  assert.equal(filed[0].status, 500)
  assert.equal(filed[0].errorCode, 'tool-exception')
})

test('a 404 tool failure no longer files feedback', async () => {
  const filed = await fail(withStatus(404))
  assert.deepEqual(filed, [])
})
