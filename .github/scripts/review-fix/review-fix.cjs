'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_FIXES = 3;
const MAX_FINDINGS_CHARS = 60_000;
const OFF_LABEL = 'review-fix-off';
const RED_CONTEXTS = ['ai-review', 'claude-review', 'pstack-verifier'];
const FINDING_AUTHORS = new Set(['chatgpt-codex-connector', 'github-actions', 'hypertask-runners']);
const FORBIDDEN = [
  /^\.github\//,
  /^\.git(\/|$)/,
  /(^|\/)\.env(\.|$)/,
  /^secrets?\//,
  /^src\/(?:.*\/)?(?:auth|billing|stripe|subscriptions?|payments?|credentials?|secrets?)(\/|\.|$)/i,
  /^src\/app\/api\/ai\/_lib\/aiFunding\.ts$/,
];
const MARKER = /^<!-- review-fix:v1 (\{.*?\}) -->/s;

const login = user => String(user?.login ?? '').replace(/\[bot\]$/, '');
const norm = file => String(file ?? '').replace(/^\.\//, '');
const blockedPaths = files => (files ?? []).map(norm).filter(file => FORBIDDEN.some(rx => rx.test(file)));
const markers = comments => (comments ?? []).filter(comment => login(comment.user) === 'github-actions').flatMap(comment => {
  try {
    const state = JSON.parse(MARKER.exec(String(comment.body ?? ''))?.[1] ?? 'null');
    return state && typeof state.sha === 'string' ? [state] : [];
  } catch { return []; }
});
const markerBody = ({ sha, pushed, note }) => `<!-- review-fix:v1 ${JSON.stringify({ sha, pushed })} -->\nReview fix on ${sha.slice(0, 7)}: ${note}`;
const redReview = ({ reviews = [], reviewComments = [], head }) =>
  reviews.some(review => review.commit_id === head && FINDING_AUTHORS.has(login(review.user)) && String(review.state ?? '').toUpperCase() === 'CHANGES_REQUESTED')
  || reviewComments.some(comment => comment.commit_id === head && comment.line != null && !comment.in_reply_to_id
    && FINDING_AUTHORS.has(login(comment.user)) && /\bP[01]\b/.test(String(comment.body ?? '')));

function eligible({ pr, statuses, comments, reviews, reviewComments, repo }) {
  if (pr.state !== 'open' || pr.draft || pr.base?.ref !== 'production') return 'not an open production PR';
  if (pr.head?.repo?.full_name !== repo) return 'head is outside this repository';
  if (login(pr.user) === 'dependabot') return 'dependabot PR';
  if ((pr.labels ?? []).some(label => label.name === OFF_LABEL)) return `label ${OFF_LABEL}`;
  const latest = new Map();
  for (const status of statuses ?? []) if (!latest.has(status.context)) latest.set(status.context, status.state);
  const red = RED_CONTEXTS.some(context => ['failure', 'error'].includes(latest.get(context))) || redReview({ reviews, reviewComments, head: pr.head.sha });
  if (!red) return 'no red review or verifier failure';
  const tried = markers(comments);
  if (tried.some(state => state.sha === pr.head.sha)) return 'this head was already tried';
  if (tried.filter(state => state.pushed).length >= MAX_FIXES) return `already ${MAX_FIXES} fix commits`;
  return '';
}

function findingsText({ pr, statuses = [], comments = [], reviews = [], reviewComments = [] }) {
  const head = pr.head.sha;
  const parts = [
    ...statuses.filter(status => RED_CONTEXTS.includes(status.context) && ['failure', 'error'].includes(status.state))
      .map(status => `## Status ${status.context}: ${status.state}\n${status.description ?? ''}`),
    ...reviews.filter(review => review.commit_id === head && FINDING_AUTHORS.has(login(review.user))
      && (String(review.state ?? '').toUpperCase() === 'CHANGES_REQUESTED' || String(review.body ?? '').trim()))
      .map(review => `## Review by ${login(review.user)}\n${review.body ?? ''}`),
    ...reviewComments.filter(comment => comment.commit_id === head && comment.line != null && !comment.in_reply_to_id && FINDING_AUTHORS.has(login(comment.user)))
      .map(comment => `## ${comment.path}:${comment.line} (${login(comment.user)})\n${comment.body}`),
    ...[...comments].reverse().filter(comment => FINDING_AUTHORS.has(login(comment.user))
      && String(comment.body ?? '').includes(head.slice(0, 7)) && /<!-- (?:review-fix|claude-review|codex-review|pstack-verifier)/.test(String(comment.body ?? '')))
      .map(comment => `## Comment by ${login(comment.user)}\n${comment.body}`),
  ];
  return parts.join('\n\n').slice(0, MAX_FINDINGS_CHARS);
}

function triggerNumber(payload, single) {
  const raw = [single, payload?.inputs?.pr, payload?.pull_request?.number, payload?.workflow_run?.pull_requests?.[0]?.number]
    .find(value => value != null && value !== '' && value !== 0);
  if (raw == null) return 0;
  if (!/^[1-9]\d*$/.test(String(raw))) throw new Error('PR input must be a positive integer');
  return Number(raw);
}

function reads(github, owner, repo, number, head) {
  return Promise.all([
    github.paginate(github.rest.repos.listCommitStatusesForRef, { owner, repo, ref: head, per_page: 100 }),
    github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 }),
    github.paginate(github.rest.pulls.listReviews, { owner, repo, pull_number: number, per_page: 100 }),
    github.paginate(github.rest.pulls.listReviewComments, { owner, repo, pull_number: number, per_page: 100 }),
  ]);
}

async function pick({ github, context, core, single = '' }) {
  const { owner, repo } = context.repo;
  const full = `${owner}/${repo}`;
  const number = triggerNumber(context.payload, single);
  const eventSha = number ? '' : String(context.payload?.workflow_run?.head_sha ?? '');
  const listed = number
    ? [(await github.rest.pulls.get({ owner, repo, pull_number: number })).data]
    : await github.paginate(github.rest.pulls.list, { owner, repo, state: 'open', base: 'production', per_page: 30, sort: 'updated', direction: 'desc' });
  const picked = [];
  for (const pr of (eventSha ? listed.filter(item => item.head?.sha === eventSha) : listed).slice(0, 10)) {
    const [statuses, comments, reviews, reviewComments] = await reads(github, owner, repo, pr.number, pr.head.sha);
    const reason = eligible({ pr, statuses, comments, reviews, reviewComments, repo: full });
    core?.info?.(`#${pr.number} ${pr.head.sha.slice(0, 7)}: ${reason || 'picked'}`);
    if (!reason) picked.push({ number: pr.number, sha: pr.head.sha, branch: pr.head.ref, repo: pr.head.repo.full_name });
  }
  return picked;
}

async function recheck({ github, context, number, sha, branch = '', repo = '' }) {
  const { owner, repo: name } = context.repo;
  const full = `${owner}/${name}`;
  if (repo && repo !== full) return { ok: false, reason: 'head is outside this repository' };
  const { data: pr } = await github.rest.pulls.get({ owner, repo: name, pull_number: number });
  if (pr.head?.sha !== sha) return { ok: false, reason: 'head changed' };
  if (branch && pr.head?.ref !== branch) return { ok: false, reason: 'branch changed' };
  if (pr.head?.repo?.full_name !== full) return { ok: false, reason: 'head is outside this repository' };
  const [statuses, comments, reviews, reviewComments] = await reads(github, owner, name, number, pr.head.sha);
  const reason = eligible({ pr, statuses, comments, reviews, reviewComments, repo: full });
  return reason ? { ok: false, reason } : { ok: true, reason: '' };
}

async function collect({ github, context, number }) {
  const { owner, repo } = context.repo;
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  const [statuses, comments, reviews, reviewComments] = await reads(github, owner, repo, number, pr.head.sha);
  return { pr, findings: findingsText({ pr, statuses, comments, reviews, reviewComments }) };
}

function git(args, env = process.env, repoDir = env.REPO_DIR ? path.resolve(env.REPO_DIR) : process.cwd()) {
  return execFileSync('git', ['-C', repoDir, '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
}

function changedFiles(env = process.env, repoDir = env.REPO_DIR ? path.resolve(env.REPO_DIR) : process.cwd()) {
  const parts = git(['status', '--porcelain', '-z', '--untracked-files=all'], env, repoDir).split('\0').filter(Boolean);
  const files = [];
  for (let index = 0; index < parts.length; index += 1) {
    files.push(parts[index].slice(3));
    if (/[RC]/.test(parts[index].slice(0, 2)) && parts[index + 1]) files.push(parts[++index]);
  }
  return files;
}

function push(env = process.env) {
  const repoDir = path.resolve(env.REPO_DIR || process.cwd());
  const answerFile = path.join(env.RUNNER_TEMP || os.tmpdir(), 'review-fix-answer.txt');
  const answerSource = path.join(repoDir, '.review-fix', 'answer.md');
  const answer = fs.existsSync(answerSource) ? fs.readFileSync(answerSource, 'utf8').slice(0, 3000) : '';
  fs.rmSync(path.join(repoDir, '.review-fix'), { recursive: true, force: true });
  fs.writeFileSync(answerFile, answer);
  const finish = (pushed, note) => {
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `pushed=${pushed}\nnote=${note}\n`);
    return { pushed, note };
  };
  const files = changedFiles(env, repoDir);
  if (!files.length) return finish(false, 'no change made');
  const blocked = blockedPaths(files);
  if (blocked.length) return finish(false, `refused: ${blocked[0]} is protected`);
  const secret = env.CLAUDE_CODE_OAUTH_TOKEN;
  const leaks = secret && files.some(file => {
    try { return fs.readFileSync(path.join(repoDir, file), 'utf8').includes(secret); } catch { return false; }
  });
  if (leaks) return finish(false, 'refused: secret appeared in the change');
  if (!env.PUSH_TOKEN) throw new Error('AUTOMERGE_TOKEN is missing');
  if (!/^[A-Za-z0-9._/-]+$/.test(env.BRANCH ?? '') || !/^[0-9a-f]{40}$/.test(env.EXPECTED_SHA ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? '')) {
    throw new Error('push target is invalid');
  }
  git(['add', '-A'], env, repoDir);
  git(['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '-q',
    '-m', `Fix review findings on ${env.EXPECTED_SHA.slice(0, 7)}`, '-m', 'Co-Authored-By: Claude Sonnet <noreply@anthropic.com>'], env, repoDir);
  const auth = Buffer.from(`x-access-token:${env.PUSH_TOKEN}`).toString('base64');
  git(['push', `--force-with-lease=refs/heads/${env.BRANCH}:${env.EXPECTED_SHA}`, `https://github.com/${env.GITHUB_REPOSITORY}.git`, `HEAD:refs/heads/${env.BRANCH}`], {
    ...env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}`,
  }, repoDir);
  return finish(true, 'pushed a fix commit');
}

if (require.main === module && process.argv[2] === 'push') console.log(JSON.stringify(push()));

module.exports = { MAX_FIXES, OFF_LABEL, RED_CONTEXTS, FINDING_AUTHORS, blockedPaths, markers, markerBody, eligible, findingsText, triggerNumber, pick, recheck, collect, changedFiles, push };
