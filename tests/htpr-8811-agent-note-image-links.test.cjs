const test = require('node:test')
const assert = require('node:assert/strict')
const { setup } = require('./helpers/comment-routing.cjs')

const shot = 'https://example.com/proof.png'
const embedded = `<p>Evidence</p><img src="${shot}" alt="shot">`

test('a plain agent note with an image link is stored, and the source stays in the log', async () => {
  const h = setup({ formattedText: embedded })
  const response = await h.post({ kind: 'activity', text: `Evidence\n\n![shot](${shot})` })
  assert.equal(response.status, 202)
  assert.equal(response.body.routedTo, 'log')
  assert.equal(response.body.visibleToPeople, false)
  assert.equal(response.body.activity.text, `Evidence\nshot (${shot})`)
  assert.equal(h.calls.comments.length, 0)
  assert.equal(h.calls.activities.length, 1)
  assert.equal(h.calls.activities[0][2].text, `Evidence\nshot (${shot})`)
})

test('markdown image links with no attachment flags follow the same note path', async () => {
  const text = `See the shot\n\n![shot](${shot})`
  const h = setup({ realMarkdown: true, inlineImages: true })
  const preview = await h.post({ kind: 'activity', content_type: 'markdown', text, dry_run: true })
  assert.equal(preview.status, 200)
  assert.match(preview.body.would.text, /<img\b[^>]*src="https:\/\/example\.com\/proof\.png"/)
  assert.equal(preview.body.would.routedTo, 'log')
  const response = await h.post({ kind: 'activity', content_type: 'markdown', text })
  assert.equal(response.status, 202)
  assert.equal(response.body.routedTo, 'log')
  assert.equal(response.body.visibleToPeople, false)
  assert.equal(response.body.activity.text, `See the shot\nshot (${shot})`)
  assert.equal(h.calls.comments.length, 0)
})

test('a bare image URL turned into an inline image is still an agent note', async () => {
  const h = setup({ inlineImages: true })
  const response = await h.post({ kind: 'activity', text: `<p>Compare ${shot}.</p>` })
  assert.equal(response.status, 202)
  assert.equal(response.body.routedTo, 'log')
  assert.equal(response.body.visibleToPeople, false)
  assert.equal(response.body.activity.text, `Compare ${shot}.`)
  assert.equal(h.calls.comments.length, 0)
  assert.equal(h.calls.activities.length, 1)
})

for (const body of [
  { has_attachments: true },
  { images: [shot] },
  { attachments: [{ filename: 'shot.png', content_type: 'image/png', url: shot }] },
]) {
  test(`kind activity refuses supplied files when the note also has an image link: ${JSON.stringify(body)}`, async () => {
    const h = setup({ formattedText: embedded })
    const response = await h.post({ ...body, kind: 'activity' })
    assert.equal(response.status, 400)
    assert.equal(response.body.field, 'kind')
    assert.equal(response.body.error, 'The agent log takes text only. Remove the files, or drop kind activity to post them to people.')
    assert.equal(h.calls.comments.length + h.calls.activities.length, 0)
    const posted = await h.post({ ...body, kind: 'qa', text: 'Proof attached.' })
    assert.equal(posted.status, 201)
    assert.equal(posted.body.routedTo, 'comments')
    assert.equal(posted.body.comment.kind, 'qa')
    assert.equal(h.calls.comments.length, 1)
    assert.equal(h.calls.activities.length, 0)
  })
}

test('a person comment with an image link stays on the thread', async () => {
  const h = setup({ human: true, formattedText: embedded })
  const response = await h.post()
  assert.equal(response.status, 201)
  assert.equal(response.body.routedTo, 'comments')
  assert.equal(response.body.visibleToPeople, true)
  assert.equal(h.calls.comments.length, 1)
  assert.equal(h.calls.activities.length, 0)
})

test('an explicit people kind still publishes an image link on the thread', async () => {
  const h = setup({ formattedText: '<p>Look</p><img src="https://example.com/proof.png" alt="shot">' })
  const response = await h.post({ kind: 'qa', text: 'Look' })
  assert.equal(response.status, 201)
  assert.equal(response.body.routedTo, 'comments')
  assert.equal(response.body.comment.kind, 'qa')
  assert.equal(h.calls.activities.length, 0)
})
