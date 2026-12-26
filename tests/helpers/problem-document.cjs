const assert = require('node:assert/strict')
const { STATUS_CODES } = require('node:http')

function assertProblemBody(actual, legacy, code) {
  const { type, title, status, detail, instance, ...rest } = actual
  assert.equal(type, 'about:blank')
  assert.equal(title, STATUS_CODES[status])
  assert.equal(detail, legacy.message ?? legacy.error)
  if (instance !== undefined) assert.match(instance, /^\//)
  assert.deepEqual(rest, { success: false, code, ...legacy })
}

module.exports = { assertProblemBody }
