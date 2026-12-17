const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const yaml = require('js-yaml');
const { eligible, findingsText, markers, markerBody, blockedPaths, recheck, MAX_FIXES } = require('../.github/scripts/review-fix/review-fix.cjs');
const root = path.join(__dirname, '..');
const workflow = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/review-fix.yml'), 'utf8'));
const repo = 'hypertask-ai/hypertask', context = { repo: { owner: 'hypertask-ai', repo: 'hypertask' } };
const sha = 'a'.repeat(40);
const pr = overrides => ({ state: 'open', draft: false, base: { ref: 'production' }, head: { sha, ref: 'fix', repo: { full_name: repo } }, user: { login: 'hypertask-runners[bot]' }, labels: [], ...overrides });
const red = [{ context: 'pstack-verifier', state: 'failure', description: 'FAIL' }];
const bot = body => ({ user: { login: 'github-actions[bot]' }, body });
const step = name => workflow.jobs.fix.steps.find(item => item.name === name);
function mockGithub({ pull, statuses = [], comments = [], reviews = [], reviewComments = [] }) {
  const m = { statuses: {}, comments: {}, reviews: {}, reviewComments: {} };
  const table = new Map([[m.statuses, statuses], [m.comments, comments], [m.reviews, reviews], [m.reviewComments, reviewComments]]);
  return {
    rest: { pulls: { get: async () => ({ data: pull }), listReviews: m.reviews, listReviewComments: m.reviewComments }, repos: { listCommitStatusesForRef: m.statuses }, issues: { listComments: m.comments } },
    paginate: async method => table.get(method) ?? [],
  };
}
test('a red review or verifier failure starts the workflow on ubuntu-latest', () => {
  assert.deepEqual(workflow.on.workflow_run, { workflows: ['pstack-verifier'], types: ['completed'] });
  assert.deepEqual(workflow.on.pull_request_review, { types: ['submitted'] });
  assert.ok(workflow.on.workflow_dispatch && workflow.on.schedule);
  for (const job of Object.values(workflow.jobs)) assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.equal(JSON.stringify(workflow).includes('self-hosted'), false);
  const checkouts = workflow.jobs.fix.steps.filter(item => String(item.uses ?? '').startsWith('actions/checkout@'));
  assert.equal(checkouts.length, 1);
  assert.equal(checkouts[0].with.ref, 'production');
  assert.equal(checkouts[0].with.path, '.trusted');
  assert.equal(checkouts[0].with['persist-credentials'], false);
  const pullCheckout = step('Check out the pull request head');
  assert.equal(pullCheckout.if, "steps.recheck.outputs.skip != 'true' && matrix.pull.repo == github.repository");
  assert.equal(pullCheckout.env.PULL_SHA, '${{ matrix.pull.sha }}');
  assert.ok(pullCheckout.run.includes('git -C pr fetch -q --depth 1 --no-tags'));
  assert.ok(!pullCheckout.uses);
  for (const item of workflow.jobs.fix.steps) {
    if (item['working-directory'] === 'pr') assert.equal(item.name, 'Fix with file tools only');
    if (item.run && /\b(?:node|npm|npx)\b/.test(item.run)) assert.doesNotMatch(item.run, /(?:^|\s)pr\//);
  }
  assert.match(step('Apply, commit and push the validated patch').run, /\.trusted\/\.github\/scripts\/review-fix\/review-fix\.cjs/);
  assert.equal(step('Apply, commit and push the validated patch').env.REPO_DIR, 'pr');
});
test('Claude edits files only and never receives the push token', () => {
  const fix = step('Fix with file tools only');
  assert.deepEqual(Object.keys(fix.env), ['CLAUDE_CODE_OAUTH_TOKEN']);
  for (const flag of ['--tools Read,Edit,Write,Glob,Grep ', '--allowedTools Read,Edit,Write,Glob,Grep ', '--safe-mode ']) assert.match(fix.run, new RegExp(flag));
  assert.match(fix.run, /\.trusted\/\.github\/scripts\/review-fix\/prompt\.md/);
  assert.doesNotMatch(fix.run, /\bBash\b|dangerously-skip-permissions/);
  const push = step('Apply, commit and push the validated patch');
  assert.equal(push.env.PUSH_TOKEN, '${{ secrets.AUTOMERGE_TOKEN }}');
  assert.equal(Object.keys(push.env).filter(key => key.includes('TOKEN')).sort().join(','), 'CLAUDE_CODE_OAUTH_TOKEN,PUSH_TOKEN');
  assert.deepEqual(workflow.jobs.fix.steps.filter(item => JSON.stringify(item).includes('AUTOMERGE_TOKEN')).map(item => item.name), ['Apply, commit and push the validated patch']);
});
test('a head is tried once and a pull request gets at most three fix commits', () => {
  assert.equal(eligible({ pr: pr(), statuses: red, comments: [], repo }), '');
  assert.equal(eligible({ pr: pr(), statuses: [{ context: 'pstack-verifier', state: 'success' }], comments: [], repo }), 'no red review or verifier failure');
  assert.equal(eligible({ pr: pr(), statuses: [], comments: [], reviews: [{ commit_id: sha, state: 'CHANGES_REQUESTED', user: { login: 'chatgpt-codex-connector[bot]' } }], repo }), '');
  assert.equal(eligible({ pr: pr(), statuses: [], comments: [], reviewComments: [{ commit_id: sha, line: 4, path: 'a.ts', user: { login: 'chatgpt-codex-connector[bot]' }, body: 'P1 fix this' }], repo }), '');
  assert.match(eligible({ pr: pr(), statuses: red, comments: [bot(markerBody({ sha, pushed: false, note: 'n' }))], repo }), /already tried/);
  const many = Array.from({ length: MAX_FIXES }, (_, index) => bot(markerBody({ sha: String(index + 1).repeat(40), pushed: true, note: 'n' })));
  assert.match(eligible({ pr: pr(), statuses: red, comments: many, repo }), /3 fix commits/);
  assert.deepEqual(markers([{ user: { login: 'someone' }, body: markerBody({ sha, pushed: true, note: 'n' }) }]), []);
});
test('only allowlisted reviewers trigger a fix and their findings are collected', () => {
  const humanReview = [{ commit_id: sha, state: 'CHANGES_REQUESTED', user: { login: 'reviewer' }, body: 'please change' }];
  assert.equal(eligible({ pr: pr(), statuses: [], comments: [], reviews: humanReview, repo }), 'no red review or verifier failure');
  assert.equal(findingsText({ pr: pr(), reviews: humanReview }), '');
  const codexReview = [{ commit_id: sha, state: 'CHANGES_REQUESTED', user: { login: 'chatgpt-codex-connector[bot]' }, body: 'P1: bug' }];
  assert.equal(eligible({ pr: pr(), statuses: [], comments: [], reviews: codexReview, repo }), '');
  assert.match(findingsText({ pr: pr(), reviews: codexReview }), /chatgpt-codex-connector/);
  assert.match(findingsText({ pr: pr(), reviews: codexReview }), /P1: bug/);
  const emptyBody = [{ commit_id: sha, state: 'CHANGES_REQUESTED', user: { login: 'chatgpt-codex-connector[bot]' }, body: '' }];
  assert.ok(findingsText({ pr: pr(), reviews: emptyBody }).trim().length > 0);
  const humanComment = [{ commit_id: sha, line: 3, path: 'a.ts', user: { login: 'reviewer' }, body: 'P0 bad' }];
  assert.equal(eligible({ pr: pr(), statuses: [], comments: [], reviewComments: humanComment, repo }), 'no red review or verifier failure');
  const codexComment = [{ commit_id: sha, line: 3, path: 'a.ts', user: { login: 'chatgpt-codex-connector[bot]' }, body: 'P0 bad' }];
  assert.equal(eligible({ pr: pr(), statuses: [], comments: [], reviewComments: codexComment, repo }), '');
  assert.match(findingsText({ pr: pr(), reviewComments: codexComment }), /P0 bad/);
});
test('eligibility is rechecked after the per-pull-request concurrency slot is acquired', async () => {
  const steps = workflow.jobs.fix.steps;
  const trustedIndex = steps.findIndex(item => item.with?.path === '.trusted');
  const recheckIndex = steps.findIndex(item => item.id === 'recheck');
  const prCheckoutIndex = steps.findIndex(item => item.name === 'Check out the pull request head');
  assert.ok(trustedIndex < recheckIndex && recheckIndex < prCheckoutIndex);
  assert.match(steps[recheckIndex].with.script, /recheck\(/);
  for (const item of steps.slice(recheckIndex + 1)) assert.match(String(item.if), /steps\.recheck\.outputs\.skip/);
  const pull = overrides => ({ ...pr(), number: 7, ...overrides });
  assert.deepEqual(await recheck({ github: mockGithub({ pull: pull(), statuses: red }), context, number: 7, sha, branch: 'fix', repo }), { ok: true, reason: '' });
  assert.match((await recheck({ github: mockGithub({ pull: pull({ head: { sha: 'b'.repeat(40), ref: 'fix', repo: { full_name: repo } } }), statuses: red }), context, number: 7, sha, branch: 'fix', repo })).reason, /head changed/);
  assert.match((await recheck({ github: mockGithub({ pull: pull({ labels: [{ name: 'review-fix-off' }] }), statuses: red }), context, number: 7, sha, branch: 'fix', repo })).reason, /review-fix-off/);
  assert.match((await recheck({ github: mockGithub({ pull: pull(), statuses: red, comments: [bot(markerBody({ sha, pushed: false, note: 'n' }))] }), context, number: 7, sha, branch: 'fix', repo })).reason, /already tried/);
  assert.match((await recheck({ github: mockGithub({ pull: pull(), statuses: red }), context, number: 7, sha, branch: 'fix', repo: 'fork/repo' })).reason, /outside this repository/);
});
test('a patch touching workflows or sensitive auth, billing or secret paths is refused', () => {
  for (const file of ['.github/workflows/ci-tests.yml', '.github/scripts/x.cjs', 'src/lib/auth/session.ts', 'src/app/api/stripe/webhook/route.ts', 'src/app/api/settings/billing/route.ts', '.env.local', 'secrets/key.txt', 'src/app/api/ai/_lib/aiFunding.ts']) {
    assert.equal(blockedPaths([file]).includes(file), true, file);
  }
  assert.deepEqual(blockedPaths(['src/app/page.tsx', 'tests/foo.test.cjs', './src/lib/tasks/title.ts']), []);
});
test('cancellation never marks a head tried and pushes lease the head they started from', () => {
  assert.match(step('Record the attempt').if, /steps\.recheck\.outputs\.skip == 'false'/);
  assert.match(step('Record the attempt').if, /success\(\) \|\| failure\(\)/);
  assert.deepEqual(workflow.jobs.fix.concurrency, { group: 'review-fix-pr-${{ matrix.pull.number }}', 'cancel-in-progress': false });
  assert.equal(step('Apply, commit and push the validated patch').env.EXPECTED_SHA, '${{ matrix.pull.sha }}');
});
