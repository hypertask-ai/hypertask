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

test('HTPR-9350 an authenticated DeepSeek fallback clears or blocks the gate when the switch is claude', async () => {
  const fallbackComment = (decided, author = 'github-actions[bot]') => ({ author, url: 'https://example.test/c/fallback', body: decided.comment });
  const clean = review.parseDeepSeekOutput(200, payload(approveBody), head, { fallbackFor: 'claude' });
  assert.equal(clean.approval, true);
  const cleanComment = fallbackComment(clean);
  const cleared = gate.claudeResultFor([cleanComment], head, 'claude');
  assert.equal(cleared.state, 'success');
  assert.match(cleared.description, /deepseek-v4\.1-flash fallback for Claude Sonnet/);
  assert.equal(gate.evaluate({ headOid: head, reviewer: 'claude', reviews: [], comments: [cleanComment] }).state, 'success');

  const concernedBody = { verdict: 'CONCERNS', summary: 'One major bug.', findings: [finding('major')] };
  const concerned = review.parseDeepSeekOutput(200, payload(concernedBody), head, { fallbackFor: 'claude' });
  assert.equal(concerned.approval, false);
  const concernedResult = gate.evaluate({ headOid: head, reviewer: 'claude', reviews: [], comments: [fallbackComment(concerned)] });
  assert.equal(concernedResult.state, 'failure');
  assert.match(concernedResult.description, /1 blocker\/major finding/);

  const spoofedModel = {
    ...cleanComment,
    body: cleanComment.body.replace('"reviewer":"deepseek",', '').replace('"fallbackFor":"claude",', ''),
  };
  assert.equal(gate.claudeResultFor([spoofedModel], head, 'claude'), null);
  assert.equal(gate.claudeResultFor([fallbackComment(clean, 'someone-else')], head, 'claude'), null);
  const wrongFallback = {
    ...cleanComment,
    body: cleanComment.body.replace('"fallbackFor":"claude"', '"fallbackFor":"codex"'),
  };
  assert.equal(gate.claudeResultFor([wrongFallback], head, 'claude'), null);
  const directDeepSeek = review.parseDeepSeekOutput(200, payload(approveBody), head);
  assert.equal(gate.claudeResultFor([fallbackComment(directDeepSeek)], head, 'claude'), null);
});

test('HTPR-9350 run clears the gate with a DeepSeek fallback while the switch is claude and REVIEW_UNAVAILABLE is unset', async () => {
  const { run } = require('../.github/scripts/codex-review-gate.cjs');
  const previous = process.env.REVIEW_UNAVAILABLE;
  delete process.env.REVIEW_UNAVAILABLE;
  try {
    const decided = review.parseDeepSeekOutput(200, payload(approveBody), head, { fallbackFor: 'claude' });
    const statuses = [];
    const infos = [];
    const empty = name => Object.assign(async () => ({ data: [] }), { api: name });
    const pull = { data: { number: 7, state: 'open', draft: false, head: { sha: head, repo: { full_name: 'o/r' } }, base: { ref: 'production', repo: { full_name: 'o/r' } } } };
    const github = {
      graphql: async () => { throw new Error('the gate never reads through GraphQL'); },
      paginate: async (method, params) => {
        if (method.api === 'issues.listComments') {
          return [{ user: { login: 'github-actions[bot]' }, html_url: 'https://example.test/c/fallback', body: decided.comment, created_at: '2026-11-11T11:00:00Z', updated_at: '2026-11-11T11:00:00Z' }];
        }
        return [];
      },
      rest: {
        pulls: { list: empty('pulls.list'), listReviews: empty('pulls.listReviews'), listReviewComments: empty('pulls.listReviewComments'), get: async () => pull },
        issues: {
          listComments: empty('issues.listComments'),
          listForRepo: async () => ({ data: [issue('claude')] }),
          createComment: async args => { statuses.push({ comment: args.body }); },
        },
        repos: { listCommitStatusesForRef: empty('repos.listCommitStatusesForRef'), createCommitStatus: async args => { statuses.push(args); } },
        checks: { listForRef: empty('checks.listForRef'), create: async () => {} },
      },
    };
    const context = { repo: { owner: 'o', repo: 'r' }, payload: {}, serverUrl: 'https://github.test' };
    await run({ github, context, core: { info: message => infos.push(message), warning: message => infos.push(message) }, single: 7 });
    assert.ok(infos.includes('reviewer: claude'));
    const published = statuses.filter(entry => entry.context);
    assert.ok(published.length > 0);
    assert.ok(published.every(entry => entry.state === 'success' && entry.sha === head));
  } finally {
    if (previous !== undefined) process.env.REVIEW_UNAVAILABLE = previous;
  }
});

test('HTPR-9350 malformed DeepSeek findings are rejected and never approve', () => {
  const major = finding('major');
  const missingConfidence = { severity: 'major', file: 'a.ts', line: 3, title: 't', details: 'd', evidence: 'e' };
  const malformed = [
    { verdict: 'CONCERNS', summary: 'Major bug.', findings: [missingConfidence] },
    { verdict: 'CONCERNS', summary: 'Bad confidence.', findings: [{ ...major, confidence: 'medium' }] },
    { verdict: 'CONCERNS', summary: 'Bad severity.', findings: [{ ...major, severity: 'critical' }] },
    { verdict: 'CONCERNS', summary: 'String finding.', findings: ['a major bug'] },
    { verdict: 'CONCERNS', summary: 'Bad line.', findings: [{ ...major, line: 0 }] },
    { verdict: 'CONCERNS', summary: 'Extra field.', findings: [{ ...major, extra: true }] },
    { verdict: 'CONCERNS', summary: 'Missing title.', findings: [{ ...major, title: undefined }] },
    { verdict: 'CONCERNS', summary: 'Too many.', findings: Array.from({ length: 21 }, () => major) },
  ];
  for (const body of malformed) {
    const decided = review.parseDeepSeekOutput(200, payload(body), head);
    assert.equal(decided.ok, false, body.summary);
    assert.equal(decided.approval, false, body.summary);
    assert.equal(decided.comment, null, body.summary);
    assert.match(decided.reason, /schema/, body.summary);
  }
  const valid = review.parseDeepSeekOutput(200, payload({ verdict: 'CONCERNS', summary: 'Major bug.', findings: [major] }), head);
  assert.equal(valid.ok, true);
  assert.equal(valid.approval, false);
  assert.equal(valid.review.blocking, 1);
});
