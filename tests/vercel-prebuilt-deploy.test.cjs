const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const yaml = require('js-yaml');

const root = join(__dirname, '..');
const workflow = yaml.load(readFileSync(join(root, '.github/workflows/vercel-prebuilt-deploy.yml'), 'utf8'));
const job = workflow.jobs.deploy;
const step = name => job.steps.find(s => s.name === name);
const stepIndex = name => job.steps.findIndex(s => s.name === name);

test('only the latest production push builds, and only after the cutover switch', () => {
  assert.deepEqual(job.concurrency, { group: 'vercel-prebuilt-deploy', 'cancel-in-progress': true });
  assert.deepEqual(workflow.on.push.branches, ['production']);
  assert.ok('workflow_dispatch' in workflow.on);
  assert.match(job.if, /github\.ref == 'refs\/heads\/production'/);
  assert.match(job.if, /vars\.VERCEL_PREBUILT_DEPLOY != 'false'/);
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.equal(job['timeout-minutes'], 45);
  assert.deepEqual(workflow.permissions, { actions: 'write', contents: 'read' });
});

test('every action is pinned to a full commit SHA', () => {
  for (const { uses } of job.steps.filter(s => s.uses)) assert.match(uses, /@[0-9a-f]{40}$/, uses);
});

test('a missing DIRECT_URL secret fails before the build starts', () => {
  const guard = step('Require migration database URL');
  assert.equal(guard.env.DIRECT_URL, '${{ secrets.DIRECT_URL }}');
  assert.match(guard.run, /if \[ -z "\$DIRECT_URL" \]/);
  assert.match(guard.run, /DIRECT_URL GitHub secret is required for production migrations during vercel build/);
  assert.match(guard.run, /exit 1/);
  assert.ok(stepIndex('Require migration database URL') < stepIndex('Pull production settings'));
});

test('the git link check reports whether the project still auto-builds on git pushes', () => {
  const gitlinkIndex = job.steps.findIndex(s => s.id === 'gitlink');
  const gitlink = job.steps[gitlinkIndex];
  assert.ok(gitlink);
  assert.equal(gitlink.env.VERCEL_TOKEN, '${{ secrets.VERCEL_TOKEN }}');
  assert.ok(gitlinkIndex < stepIndex('Decide whether app inputs changed since the live deploy'));
  assert.match(gitlink.run, /v9\/projects\/\$VERCEL_PROJECT_ID\?teamId=\$VERCEL_ORG_ID/);
  assert.match(gitlink.run, /\.link\.type \/\/ empty/);
  assert.match(gitlink.run, /linked=true/);
  assert.match(gitlink.run, /linked=false/);
});

test('git auto-builds are disconnected with the official Vercel CLI, after node is set up', () => {
  const disconnect = step('Disconnect Vercel git auto-builds');
  const setupNodeIndex = job.steps.findIndex(s => s.uses && s.uses.startsWith('actions/setup-node@'));
  assert.ok(disconnect);
  assert.equal(disconnect.if, "steps.gitlink.outputs.linked == 'true'");
  assert.equal(disconnect.env.VERCEL_TOKEN, '${{ secrets.VERCEL_TOKEN }}');
  assert.equal(job.steps[setupNodeIndex].if, "steps.scope.outputs.build == 'true' || steps.gitlink.outputs.linked == 'true'");
  assert.match(job.steps[setupNodeIndex].uses, /@49933ea5288caeca8642d1e84afbd3f7d6820020$/);
  assert.ok(setupNodeIndex < stepIndex('Disconnect Vercel git auto-builds'));
  assert.ok(stepIndex('Disconnect Vercel git auto-builds') < stepIndex('Build production'));
  assert.match(disconnect.run, /jq -n --arg projectId "\$VERCEL_PROJECT_ID" --arg orgId "\$VERCEL_ORG_ID"/);
  assert.match(disconnect.run, /\{projectId: \$projectId, orgId: \$orgId\}' > \.vercel\/project\.json/);
  assert.match(disconnect.run, /npx --yes vercel@latest git disconnect --yes --token="\$VERCEL_TOKEN"/);
  assert.match(disconnect.run, /v9\/projects\/\$VERCEL_PROJECT_ID\?teamId=\$VERCEL_ORG_ID/);
  assert.match(disconnect.run, /\.link\.type \/\/ empty/);
  assert.match(disconnect.run, /::error::Vercel git auto-builds are still linked to git/);
  assert.match(disconnect.run, /Vercel git auto-builds disconnected\. Vercel will no longer build on git pushes\./);
  assert.doesNotMatch(disconnect.run, /gitRepository/);
  assert.doesNotMatch(disconnect.run, /-X PATCH/);
});

test('the build sees the production ref, built SHA and migration URL', () => {
  const build = step('Build production');
  assert.match(build.run, /vercel@latest build --prod/);
  assert.deepEqual(build.env, {
    VERCEL_GIT_COMMIT_SHA: '${{ steps.scope.outputs.sha }}',
    VERCEL_GIT_COMMIT_REF: 'production',
    BUILD_ID: '${{ steps.scope.outputs.sha }}',
    DIRECT_URL: '${{ secrets.DIRECT_URL }}',
  });
});

test('deploy carries the built commit as githubCommitSha so health and drift checks match it', () => {
  assert.match(step('Decide whether app inputs changed since the live deploy').run, /vercel-ignore-build\.cjs --between "\$live" "\$sha"/);
  const deploy = step('Deploy prebuilt output to production');
  assert.equal(deploy.env.SHA, '${{ steps.scope.outputs.sha }}');
  assert.match(deploy.run, /deploy --prebuilt --prod/);
  assert.match(deploy.run, /--meta githubCommitSha="\$SHA"/);
});

test('production health runs after the prebuilt deploy lands', () => {
  const health = step('Run production health check on the prebuilt deploy');
  assert.equal(health.if, "steps.scope.outputs.build == 'true'");
  assert.equal(health.env.GH_TOKEN, '${{ github.token }}');
  assert.match(health.run, /gh workflow run prod-health\.yml .*--ref production/);
  assert.equal(stepIndex('Run production health check on the prebuilt deploy'), job.steps.length - 1);
  assert.ok(stepIndex('Deploy prebuilt output to production') < stepIndex('Run production health check on the prebuilt deploy'));
});
