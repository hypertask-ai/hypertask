const assert = require('node:assert/strict');
const test = require('node:test');
const fallback = require('../.github/scripts/review-fallback.cjs');
const gate = require('../.github/scripts/codex-review-gate.cjs');
const review = require('../.github/scripts/claude-review/claude-review.cjs');
const head = 'a'.repeat(40);
const finding = (severity, confidence = 'high') => ({ severity, file: 'a.ts', line: 3, title: 't', details: 'd', confidence, evidence: 'e' });
const payload = (body, model = fallback.DEEPSEEK_MODEL) => ({ model, choices: [{ message: { content: JSON.stringify(body) } }] });
const approveBody = { verdict: 'APPROVE', summary: 'Looks right.', findings: [] };
const issue = (reviewer, login = 'hypertask-runners[bot]') => ({ user: { login }, body: `x <!-- review-switch:v1 ${JSON.stringify({ reviewer })} -->` });

test('HTPR-9350 fallback order is Codex, then Claude, then DeepSeek Flash', () => {
  assert.deepEqual(fallback.REVIEW_ORDER, ['codex', 'claude', 'deepseek']);
  assert.equal(fallback.selectReviewer(), 'codex');
  assert.equal(fallback.selectReviewer({ unavailable: ['codex'] }), 'claude');
  assert.equal(fallback.selectReviewer({ unavailable: ['codex', 'claude'] }), 'deepseek');
  assert.equal(fallback.selectReviewer({ unavailable: ['claude'] }), 'codex');
  assert.equal(fallback.selectReviewer({ unavailable: ['codex', 'claude', 'deepseek'] }), null);
  assert.equal(fallback.reviewerFromIssues([], ['codex']), 'claude');
  assert.equal(fallback.reviewerFromIssues([], ['codex', 'claude']), 'deepseek');
  assert.equal(fallback.reviewerFromIssues([issue('claude')], ['claude']), 'deepseek');
  assert.equal(fallback.reviewerFromIssues([issue('claude', 'someone-else')], ['codex']), 'claude');
  assert.equal(fallback.reviewerFromIssues([issue('deepseek')], ['codex', 'claude', 'deepseek']), null);
});

test('HTPR-9350 unavailable statuses and quota errors trigger fallback', async () => {
  for (const status of [401, 402, 403, 429, 503]) assert.equal(fallback.isUnavailable({ status }), true, String(status));
  assert.equal(fallback.isUnavailable({ message: 'Claude usage limit reached' }), true);
  assert.equal(fallback.isUnavailable({ stderr: 'HTTP 429 Too Many Requests' }), true);
  assert.equal(fallback.isUnavailable({ message: 'DeepSeek plan is out (HTTP 402)' }), true);
  assert.equal(fallback.isUnavailable({ message: 'review does not match the schema' }), false);
  assert.equal(fallback.isUnavailable(), false);
  let fallbackError = null;
  const result = await review.runClaudeOrFallback({
    runClaude: async () => { throw new Error('Claude usage limit reached'); },
    runDeepSeek: async (error) => { fallbackError = error; return { status: 'posted', provider: 'deepseek' }; },
  });
  assert.deepEqual(result, { status: 'posted', provider: 'deepseek' });
  assert.match(fallbackError.message, /usage limit/i);
  let deepseekCalls = 0;
  await assert.rejects(
    () => review.runClaudeOrFallback({
      runClaude: async () => { throw new Error('review does not match the schema'); },
      runDeepSeek: async () => { deepseekCalls += 1; return { status: 'posted' }; },
    }),
    /does not match the schema/,
  );
  assert.equal(deepseekCalls, 0);
});

test('HTPR-9350 the DeepSeek request and a clean DeepSeek Flash review approve through the gate', () => {
  const request = review.deepseekRequest('test-key', 'diff context');
  assert.equal(request.url, 'https://opencode.ai/inference/go/v1/chat/completions');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.authorization, 'Bearer test-key');
  assert.equal(request.body.model, 'deepseek-v4.1-flash');
  assert.equal(request.body.messages[0].content.includes(JSON.stringify(review.SCHEMA)), true);
  assert.equal(JSON.stringify(request.body).includes('test-key'), false);
  const decided = review.parseDeepSeekOutput(200, payload(approveBody), head);
  assert.equal(decided.ok, true);
  assert.equal(decided.approval, true);
  assert.equal(decided.review.verdict, 'APPROVE');
  assert.equal(decided.review.model, 'deepseek-v4.1-flash');
  const comment = { author: 'github-actions[bot]', url: 'https://example.test/c/deepseek', body: decided.comment };
  assert.equal(gate.claudeResultFor([comment], head, 'deepseek').state, 'success');
  assert.equal(gate.evaluate({ headOid: head, reviewer: 'deepseek', reviews: [], comments: [comment] }).state, 'success');
});

test('HTPR-9350 blockers, quota errors and wrong models never approve', () => {
  const blocker = review.parseDeepSeekOutput(200, payload({ verdict: 'APPROVE', summary: 'bug', findings: [finding('blocker')] }), head);
  assert.equal(blocker.approval, false);
  assert.equal(blocker.review.verdict, 'CONCERNS');
  assert.equal(blocker.review.blocking, 1);
  assert.equal(gate.claudeResultFor([{ author: 'github-actions[bot]', url: 'u', body: blocker.comment }], head, 'deepseek').state, 'failure');
  for (const status of [401, 402, 429]) {
    const decided = review.parseDeepSeekOutput(status, payload(approveBody), head);
    assert.equal(decided.ok, false);
    assert.equal(decided.approval, false);
    assert.equal(decided.comment, null);
    assert.match(decided.reason, new RegExp(`HTTP ${status}`));
  }
  const pro = review.parseDeepSeekOutput(200, payload(approveBody, 'deepseek-v4.1-pro'), head);
  assert.equal(pro.ok, false);
  assert.equal(pro.approval, false);
});

test('HTPR-9350 a missing OpenCode secret fails before any network call', async () => {
  const previous = process.env.OPENCODE_API_KEY;
  delete process.env.OPENCODE_API_KEY;
  try {
    let called = false;
    await assert.rejects(
      () => review.callDeepSeek('diff context', async () => { called = true; return { status: 200, json: async () => payload(approveBody) }; }, head),
      error => {
        assert.equal(error.approval, false);
        assert.match(error.message, /OPENCODE_API_KEY is empty or missing/);
        assert.match(error.message, /No other key is used/);
        return true;
      },
    );
    assert.equal(called, false);
  } finally {
    if (previous !== undefined) process.env.OPENCODE_API_KEY = previous;
  }
});
