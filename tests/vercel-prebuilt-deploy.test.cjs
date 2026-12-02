const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const yaml = require('js-yaml');

const root = join(__dirname, '..');
const workflow = yaml.load(readFileSync(join(root, '.github/workflows/vercel-prebuilt-deploy.yml'), 'utf8'));
const job = workflow.jobs.deploy;
const step = name => job.steps.find(s => s.name === name);
const sha = 'a'.repeat(40);

function ignoreBuild(env, args = []) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VERCEL_')));
  return spawnSync(process.execPath, ['scripts/vercel-ignore-build.cjs', ...args], {
    cwd: root, encoding: 'utf8', env: { ...clean, ...env },
  });
}

test('only the latest production push builds, and only after the cutover switch', () => {
  assert.deepEqual(job.concurrency, { group: 'vercel-prebuilt-deploy', 'cancel-in-progress': true });
  assert.deepEqual(workflow.on.push.branches, ['production']);
  assert.ok('workflow_dispatch' in workflow.on);
  assert.match(job.if, /github\.ref == 'refs\/heads\/production'/);
  assert.match(job.if, /vars\.VERCEL_PREBUILT_DEPLOY == 'true'/);
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.deepEqual(workflow.permissions, { contents: 'read' });
});

test('every action is pinned to a full commit SHA', () => {
  for (const { uses } of job.steps.filter(s => s.uses)) assert.match(uses, /@[0-9a-f]{40}$/, uses);
});

test('deploy carries the built commit as githubCommitSha so health and drift checks match it', () => {
  assert.match(step('Decide whether app inputs changed since the live deploy').run, /vercel-ignore-build\.cjs --between "\$live" "\$sha"/);
  assert.match(step('Build production').run, /vercel@latest build --prod/);
  assert.equal(step('Build production').env.BUILD_ID, '${{ steps.scope.outputs.sha }}');
  const deploy = step('Deploy prebuilt output to production');
  assert.equal(deploy.env.SHA, '${{ steps.scope.outputs.sha }}');
  assert.match(deploy.run, /deploy --prebuilt --prod/);
  assert.match(deploy.run, /--meta githubCommitSha="\$SHA"/);
});

test('Vercel git builds skip previews and every build once prebuilt deploys are on', () => {
  assert.equal(ignoreBuild({ VERCEL_ENV: 'preview' }).status, 0);
  assert.equal(ignoreBuild({ VERCEL_ENV: 'preview', VERCEL_ALLOW_PREVIEW_BUILD: '1' }).status, 1);
  assert.equal(ignoreBuild({ VERCEL_ENV: 'production', VERCEL_PREBUILT_ONLY: '1' }).status, 0);
  assert.equal(ignoreBuild({ VERCEL_ENV: 'production' }).status, 1);
});

test('the --between comparison ignores the git-integration switches', () => {
  const env = { VERCEL_ENV: 'preview', VERCEL_PREBUILT_ONLY: '1' };
  assert.equal(ignoreBuild(env, ['--between', '', sha]).status, 1);
  assert.equal(ignoreBuild(env, ['--between', sha, 'f'.repeat(40)]).status, 1);
});
