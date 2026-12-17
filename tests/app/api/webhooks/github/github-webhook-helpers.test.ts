import assert from 'node:assert/strict'
import {
  chooseReviewSectionName,
  escapeHtml,
  isRecord,
  isValidCheckSuitePayload,
  isValidPullRequestPayload,
  repositoryParts,
} from '@/app/api/webhooks/github/github-webhook-helpers'

function demo() {
  assert.equal(chooseReviewSectionName('High'), 'Valentin Review')
  assert.equal(chooseReviewSectionName('Medium'), 'AI Review')
  assert.equal(chooseReviewSectionName('Low'), 'AI Review')
  assert.equal(chooseReviewSectionName(null), 'AI Review')
  assert.equal(chooseReviewSectionName(undefined), 'AI Review')
  assert.equal(isRecord({ ok: true }), true)
  assert.equal(isRecord(null), false)
  assert.deepEqual(repositoryParts('Hypertask-AI/Hypertask'), {
    owner: 'hypertask-ai',
    repository: 'hypertask',
  })
  assert.equal(repositoryParts('invalid/repo/extra'), null)
  assert.equal(escapeHtml('<a&b>'), '&lt;a&amp;b&gt;')
  assert.equal(isValidCheckSuitePayload(null), false)
  assert.equal(isValidCheckSuitePayload({ head_sha: 'abc' }), false)
  assert.equal(
    isValidCheckSuitePayload({
      app: { id: 1, name: 'ci' },
      head_sha: 'abc',
      status: 'completed',
      conclusion: 'success',
      updated_at: '2026-01-01T00:00:00Z',
      pull_requests: [{ number: 1, base: { repo: { full_name: 'a/b' } } }],
    }),
    true,
  )
  assert.equal(isValidPullRequestPayload(null), false)
  assert.equal(
    isValidPullRequestPayload({
      user: { id: 1 },
      id: 10,
      number: 2,
      title: 'T',
      body: null,
      html_url: 'https://github.com/a/b/pull/2',
      merged: false,
      state: 'open',
      updated_at: '2026-01-01T00:00:00Z',
      head: { ref: 'feat', sha: 'abc' },
      base: { repo: { id: 3, full_name: 'a/b' } },
    }),
    true,
  )
}

demo()
console.log('github-webhook-helpers.test.ts: all assertions passed')
