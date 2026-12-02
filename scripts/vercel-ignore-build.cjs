const { execFileSync } = require('node:child_process');

const BUILD_INPUTS = new Set([
  '.github/scripts/feature-flag-registry.mjs',
  'scripts/build-memory-plugin.cjs',
  'scripts/generate-flag-index.mjs',
  'scripts/install-git-hooks.mjs',
  'scripts/next-font-smoke-mock.cjs',
  'scripts/run-production-migrations.mjs',
  'scripts/vercel-ignore-build.cjs',
]);

const isNonAppFile = file => !BUILD_INPUTS.has(file) && (
  /^(docs|\.claude|\.agents\/skills|skills|tests|e2e|\.github|scripts)\//.test(file) ||
  (!file.includes('/') && file.endsWith('.md')));

function canSkipBuild(from, to, allowEmpty) {
  if (![from, to].every(sha => /^[a-f0-9]{40}$/.test(sha || ''))) return false;
  const git = args => execFileSync('git', args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000,
  });
  try {
    git(['merge-base', '--is-ancestor', from, to]);
    const diff = git(['diff', '--no-renames', '--name-only', '-z', from, to]);
    if (!diff) return allowEmpty;
    if (!diff.endsWith('\0')) return false;
    return diff.slice(0, -1).split('\0').every(isNonAppFile);
  } catch {
    return false;
  }
}

function gitIntegrationSkipReason(env) {
  if (env.VERCEL_PREBUILT_ONLY === '1') return 'Skip build: production deploys come prebuilt from GitHub Actions.';
  if (env.VERCEL_ENV === 'preview' && env.VERCEL_ALLOW_PREVIEW_BUILD !== '1') return 'Skip build: automatic preview builds are off.';
  return null;
}

const between = process.argv[2] === '--between';
const reason = between ? null : gitIntegrationSkipReason(process.env);
const [from, to] = between
  ? process.argv.slice(3)
  : [process.env.VERCEL_GIT_PREVIOUS_SHA, process.env.VERCEL_GIT_COMMIT_SHA];
const skip = Boolean(reason) || canSkipBuild(from, to, between);
console.log(reason || (skip ? 'Skip build: only docs, skills, CI, tests or non-build scripts changed.'
  : 'Build required: app inputs changed or deployment comparison is unknown.'));
process.exitCode = skip ? 0 : 1;
