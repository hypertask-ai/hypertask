const test = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./helpers/comment-routing.cjs')

const refusals = [
  [{ reply_to_comment_id: 0, text: '' }, 'reply_to_comment_id', 'reply_to_comment_id must be a positive integer'],
  [{ reply_to_invocation_id: -1 }, 'reply_to_invocation_id', 'reply_to_invocation_id must be a positive integer'],
  [{ reply_to_comment_id: 4, reply_to_invocation_id: 5 }, 'reply_to_invocation_id', 'Provide either reply_to_comment_id or reply_to_invocation_id, not both'],
  [{ text: 'a'.repeat(5001) }, 'text', 'Comment text must be 5000 characters or less'],
  [{ content_type: 'rtf' }, 'content_type', 'Invalid content_type. Must be one of: html, markdown'],
  [{ ticket_number: 'HTPR 1' }, 'ticket_number', 'Invalid ticket_number format'],
  [{ images: 'https://files.test/a.png' }, 'images', 'images must be an array of strings'],
  [{ images: ['https://files.test/a.png', ' '] }, 'images[1]', 'images[1] must be a non-empty string URL'],
  [{ images: ['ftp://files.test/a.png'] }, 'images[0]', 'images[0] must be a valid HTTP/HTTPS URL'],
  [{ mentions: 'Ann' }, 'mentions', 'mentions must be an array'],
]

for (const [body, field, message] of refusals) {
  test(`a comment is refused and not saved: ${message}`, async () => {
    const h = setup()
    const response = await h.post({ kind: 'qa', dry_run: true, ...body })
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'invalid_field')
    assert.equal(response.body.field, field)
    assert.equal(response.body.error, message)
    assert.equal(response.body.valid, field.startsWith('reply_to_') ? undefined : false)
    assert.equal(h.calls.idempotency.length, 0)
  })
}

test('a person cannot name an agent reply target', async () => {
  for (const field of ['reply_to_comment_id', 'reply_to_invocation_id']) {
    const response = await setup({ human: true }).post({ [field]: 4 })
    assert.equal(response.status, 400)
    assert.equal(response.body.error, `${field} is only supported for authenticated agent replies`)
  }
})

test('a handled reply and a request already running both answer 409', async () => {
  for (const [options, error] of [[{ replyHandled: true }, 'handled'], [{ inProgress: true }, 'running']]) {
    const response = await setup(options).post({ kind: 'qa' })
    assert.equal(response.status, 409)
    assert.deepEqual(response.body, { success: false, error })
  }
})
