const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync, mkdtempSync, rmSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createRequire } = require('node:module');
const yaml = require('js-yaml');
const reportSize = require('../.github/scripts/pr-size.cjs');
const policy = require('../.github/scripts/pr-size-policy.json');
const AGENT = { login: 'app/hypertask-runners', type: 'Bot' };
const OBSERVING = Date.parse(policy.observation.endsAt);
const BLOCKING = Date.parse(policy.blockFrom) + 1000;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const workflow = yaml.load(readFileSync('.github/workflows/pr-guards-trusted.yml', 'utf8'));
const steps = workflow.jobs['pr-guards-trusted'].steps;
const file = (filename, additions, deletions = 0, extra = {}) => ({ filename, additions, deletions, ...extra });

function fixture(files, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'pr-size-'));
  const pr = {
    number: 2079, state: 'open', title: 'HYCI-29 [INFRA] Size report', labels: [],
    user: { login: 'valentinyeo', type: 'User' },
    head: { sha: 'a'.repeat(40), repo: { full_name: 'hypertask-ai/hypertask' } },
    base: { ref: 'production' }, changed_files: files.length,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0), ...overrides,
  };
  const calls = { comments: [], outputs: {}, warnings: [], failures: [], summaries: [], pageSizes: [] };
  const methods = { files: Symbol('files'), comments: Symbol('comments') };
  const github = {
    rest: {
      repos: {
        getCommit: async options => {
          assert.equal(options.ref, 'production');
          return { data: { sha: 'c'.repeat(40) } };
        },
        compareCommitsWithBasehead: async options => {
          calls.comparison = options.basehead;
          return { data: { files } };
        },
      },
      pulls: { listFiles: methods.files, get: async () => ({ data: pr }) },
      issues: {
        listComments: methods.comments,
        createComment: async body => calls.comments.push({ type: 'create', ...body }),
        updateComment: async body => calls.comments.push({ type: 'update', ...body }),
      },
    },
    paginate: async (method, options) => {
      calls.pageSizes.push(options.per_page);
      if (method === methods.files) return files;
      assert.equal(method, methods.comments);
      return calls.existing || [];
    },
  };
  const core = {
    setOutput: (key, value) => { calls.outputs[key] = value; },
    info() {}, warning: value => calls.warnings.push(value), setFailed: value => calls.failures.push(value),
    summary: { addRaw: value => ({ write: async () => calls.summaries.push(value) }) },
  };
  const context = { repo: { owner: 'hypertask-ai', repo: 'hypertask' }, runId: 123, payload: { pull_request: pr } };
  return {
    pr, github, core, context, calls, reportDirectory: directory,
    artifact: () => JSON.parse(readFileSync(join(directory, readdirSync(directory)[0]), 'utf8')),
    close: () => rmSync(directory, { recursive: true, force: true }),
  };
}

async function run(files, overrides, verify, now = OBSERVING) {
  const f = fixture(files, overrides);
  try { const result = await reportSize({ ...f, now }); await verify(result, f); }
  finally { f.close(); }
}

const agent = overrides => ({ user: AGENT, ...overrides });

test('200-line handwritten control remains passing without a new warning comment', async () => {
  await run([file('src/example.ts', 150, 50)], {}, (result, f) => {
    assert.equal(result.verdict, 'within-cap');
    assert.deepEqual([result.counted, result.ignored, result.overCap], [200, 0, false]);
    assert.deepEqual(f.calls.comments, []);
    assert.deepEqual(f.calls.failures, []);
    assert.equal(f.artifact().sha, 'a'.repeat(40));
    assert.equal(f.artifact().phase, 'observation');
    assert.equal(f.calls.outputs.blocked, 'false');
  });
});

test('400 is inclusive; an agent PR at 401 reports only until the blocking date', async () => {
  for (const n of [400, 401]) await run([file('src/a.ts', n)], agent(), (result, f) => {
    assert.equal(result.overCap, n === 401);
    assert.equal(result.counted, n);
    assert.equal(f.calls.comments.length, n === 401 ? 1 : 0);
    assert.deepEqual(f.calls.failures, []);
    assert.equal(f.artifact().phase, 'observation');
    if (n === 401) {
      assert.match(f.calls.comments[0].body, /Blocking starts 2026-11-08T00:00:00Z/);
      assert.match(f.calls.comments[0].body, /Would be blocked once blocking starts\./);
      assert.match(f.calls.comments[0].body, /comment "size-ok: <reason>", then add the size-ok label/);
    }
  });
});

test('an agent PR over the cap fails with the ticket message once blocking starts', async () => {
  await run([file('src/a.ts', 1108)], agent(), (result, f) => {
    assert.equal(result.verdict, 'blocked');
    assert.equal(result.counted, 1108);
    assert.equal(f.artifact().verdict, 'blocked');
    assert.equal(f.artifact().phase, 'blocking');
    assert.equal(f.calls.failures.length, 1);
    assert.match(f.calls.failures[0], /1108 hand-written lines is over the 400-line cap/);
    assert.match(f.calls.failures[0], /Split it into smaller changes that each build green\./);
    assert.equal(f.calls.comments.length, 1);
    assert.match(f.calls.comments[0].body, /PR size: blocked/);
    assert.equal(f.calls.outputs.blocked, 'true');
  }, BLOCKING);
});

test('the size block reddens the existing required context instead of a new check', () => {
  const publish = steps.at(-1).with.script;
  assert.match(publish, /const sizeBlocked = results\.size\?\.outputs\?\.blocked === 'true';/);
  assert.match(publish, /const passed = !sizeBlocked/);
  assert.match(publish, /context: 'pr-title'/);
  assert.deepEqual(steps.filter(step => step.id).map(step => step.id), ['metadata', 'outside', 'size', 'title', 'feature-map', 'runner-policy']);
  assert.equal(steps.find(step => step.id === 'metadata').with.script.includes('labels: pr.labels'), true);
});

test('an evaluation whose labels changed before publication never publishes', () => {
  const publish = steps.at(-1).with.script;
  assert.match(publish, /const evaluated = JSON\.parse\(results\.metadata\?\.outputs\?\.pr \|\| '\{\}'\);/);
  assert.match(publish, /evaluated\.labels && labelNames\(current\.labels\) !== labelNames\(evaluated\.labels\)/);
});

test('a 200-line agent PR and a 1108-line human PR never fail', async () => {
  await run([file('src/a.ts', 200)], agent(), (result, f) => {
    assert.equal(result.verdict, 'within-cap');
    assert.deepEqual(f.calls.failures, []);
    assert.deepEqual(f.calls.comments, []);
  });
  await run([file('src/a.ts', 1108)], {}, (result, f) => {
    assert.equal(result.verdict, 'would-block');
    assert.equal(result.agent, false);
    assert.deepEqual(f.calls.failures, []);
    assert.match(f.calls.comments[0].body, /Human-authored changes are never blocked/);
  }, BLOCKING);
});

test('dependabot changes are measured and never blocked', async () => {
  await run([file('src/a.ts', 1108)], agent({ user: { login: 'dependabot[bot]', type: 'Bot' } }), (result, f) => {
    assert.equal(result.agent, false);
    assert.equal(result.overCap, true);
    assert.deepEqual(f.calls.failures, []);
  }, BLOCKING);
});

test('a human size-ok label and reason allow an over-cap agent PR', async () => {
  const f = fixture([file('src/a.ts', 1108)], agent({ labels: [{ name: 'size-ok' }] }));
  try {
    f.calls.existing = [{ id: 4, user: { login: 'valentinyeo', type: 'User' }, body: 'size-ok: one mechanical rename across the fleet' }];
    const result = await reportSize({ ...f, now: BLOCKING });
    assert.equal(result.verdict, 'would-block');
    assert.deepEqual(result.exception, { by: 'valentinyeo', reason: 'one mechanical rename across the fleet' });
    assert.deepEqual(f.calls.failures, []);
    assert.match(f.calls.comments[0].body, /Allowed by valentinyeo: one mechanical rename across the fleet/);
  } finally { f.close(); }
});

test('the label without a human reason still blocks, and an agent reason never counts', async () => {
  for (const existing of [
    [],
    [{ id: 5, user: { login: 'github-actions[bot]', type: 'Bot' }, body: 'size-ok: the agent decided' }],
    [{ id: 6, user: { login: 'app/hypertask-runners', type: 'Bot' }, body: 'size-ok: self approved' }],
  ]) {
    const f = fixture([file('src/a.ts', 1108)], agent({ labels: [{ name: 'size-ok' }] }));
    try {
      f.calls.existing = existing;
      const result = await reportSize({ ...f, now: BLOCKING });
      assert.equal(result.verdict, 'blocked');
      assert.equal(result.exception.missing, 'reason');
      assert.equal(f.calls.failures.length, 1);
    } finally { f.close(); }
  }
  await run([file('src/a.ts', 1108)], agent(), (result, f) => {
    assert.equal(result.verdict, 'blocked');
    assert.equal(result.exception.missing, 'label');
    assert.equal(f.calls.failures.length, 1);
  }, BLOCKING);
});

test('narrow config excludes generated, lock, snapshot and listed fixtures only', async () => {
  await run([
    file('package-lock.json', 900), file('src/generated/client.ts', 900),
    file('src/flags.generated.ts', 900), file('tests/view.snap', 900),
    file('eslint-local-rules/style-guide-suppressions.json', 900),
    file('config/test-duration-weights.json', 900), file('config/other.json', 100),
    file('tests/fixtures/context.json', 900), file('src/fixtures/real-code.ts', 100),
    file('tests/other-fixtures/real-test.cjs', 100), file('src/package-lock.json', 100),
  ], {}, (result, f) => {
    assert.deepEqual([result.counted, result.ignored, result.total, result.overCap], [400, 6300, 6700, false]);
    assert.equal(f.artifact().counted, 400);
  });
});

test('deleted flag definitions are ignored for a 25-flag retirement wave', () => {
  const files = Array.from({ length: 25 }, (_, n) =>
    file(`src/lib/flags/definitions/expired-${n}.ts`, 0, 100, { status: 'removed' }));
  assert.deepEqual(reportSize.countChangedFiles(files), { counted: 0, ignored: 2500, overCap: false });
  assert.deepEqual(reportSize.countChangedFiles([
    ...files,
    file('src/lib/flags/definitions-other/added.ts', 401),
  ]), { counted: 401, ignored: 2500, overCap: true });
});

test('a flag retirement ignores deleted lines while added lines still reach the cap', () => {
  const retirement = [
    file('src/lib/flags/definitions/expired.ts', 0, 600, { status: 'removed' }),
    file('tests/retired-flag.test.cjs', 40, 600),
  ];
  assert.deepEqual(reportSize.countChangedFiles(retirement), { counted: 40, ignored: 1200, overCap: false });
  assert.deepEqual(reportSize.countChangedFiles([retirement[0], file('tests/retired-flag.test.cjs', 450, 600)]),
    { counted: 450, ignored: 1200, overCap: true });
});

test('a workflow retirement ignores the deleted workflow and its dead tests while added lines still reach the cap', () => {
  const retirement = [
    file('.github/workflows/retired-guard.yml', 0, 600, { status: 'removed' }),
    file('tests/retired-guard.test.cjs', 0, 500, { status: 'removed' }),
  ];
  assert.deepEqual(reportSize.countChangedFiles([...retirement, file('tests/pr-guards.test.cjs', 40, 0)]),
    { counted: 40, ignored: 1100, overCap: false });
  assert.deepEqual(reportSize.countChangedFiles([...retirement, file('tests/pr-guards.test.cjs', 401, 0)]),
    { counted: 401, ignored: 1100, overCap: true });
});

test('a retired doc and skill ignore their deleted lines while added lines still reach the cap', () => {
  const retirement = [
    file('docs/retired-guide.md', 0, 600, { status: 'removed' }),
    file('.claude/skills/retired/SKILL.md', 0, 500, { status: 'removed' }),
    file('STALE_PLAN.md', 0, 300, { status: 'removed' }),
  ];
  assert.deepEqual(reportSize.countChangedFiles([...retirement, file('tests/doc-guards.test.cjs', 400, 0)]),
    { counted: 400, ignored: 1400, overCap: false });
  assert.deepEqual(reportSize.countChangedFiles([...retirement, file('tests/doc-guards.test.cjs', 401, 0)]),
    { counted: 401, ignored: 1400, overCap: true });
});

test('deleted operational files still count even beside a deleted doc', () => {
  const doc = file('docs/retired-guide.md', 0, 600, { status: 'removed' });
  assert.deepEqual(reportSize.countChangedFiles([
    doc,
    file('.claude/skills/ship/scripts/collector.mjs', 0, 250, { status: 'removed' }),
    file('docs/ci-policy.yml', 0, 200, { status: 'removed' }),
    file('scripts/retired-tool.sh', 0, 100, { status: 'removed' }),
  ]), { counted: 550, ignored: 600, overCap: true });
  assert.deepEqual(reportSize.countChangedFiles([
    doc,
    file('scripts/retired-tool.py', 400, 401),
  ]), { counted: 801, ignored: 600, overCap: true });
});

test('added and modified flag definitions still count toward the cap', () => {
  for (const status of ['added', 'modified']) {
    assert.deepEqual(reportSize.countChangedFiles([
      file('src/lib/flags/definitions/active.ts', 401, 0, { status }),
    ]), { counted: 401, ignored: 0, overCap: true });
  }
});

test('flag definition renames still count within and across the directory', () => {
  for (const [filename, previous_filename] of [
    ['src/lib/flags/definitions/new.ts', 'src/lib/flags/definitions/old.ts'],
    ['src/lib/flags/definitions/new.ts', 'src/old.ts'],
    ['src/new.ts', 'src/lib/flags/definitions/old.ts'],
    ['src/lib/flags/definitions/new.ts', 'tests/fixtures/old.ts'],
    ['tests/fixtures/new.ts', 'src/lib/flags/definitions/old.ts'],
  ]) {
    assert.deepEqual(reportSize.countChangedFiles([
      file(filename, 210, 191, { status: 'renamed', previous_filename }),
    ]), { counted: 401, ignored: 0, overCap: true });
  }
});

test('renames crossing an exclusion boundary still count', async () => {
  await run([
    file('tests/fixtures/a.json', 210, 10, { status: 'renamed', previous_filename: 'src/a.ts' }),
    file('src/b.ts', 180, 20, { status: 'renamed', previous_filename: 'tests/fixtures/b.json' }),
    file('tests/fixtures/c.json', 900, 0, { status: 'renamed', previous_filename: 'tests/fixtures/d.json' }),
  ], {}, result => assert.deepEqual([result.counted, result.ignored, result.overCap], [420, 900, true]));
});

test('comparison includes late files rather than measuring only the first 100', async () => {
  await run(Array.from({ length: 101 }, (_, n) => file(`src/${n}.ts`, 4)), {}, (result, f) => {
    assert.equal(result.counted, 404);
    assert.equal(result.overCap, true);
    assert.deepEqual(f.calls.pageSizes, [100]);
    assert.equal(f.calls.comparison, `${'c'.repeat(40)}...${'a'.repeat(40)}`);
  });
});

test('truncated comparisons and malformed counts leave error evidence, not a false pass', async () => {
  const cases = [
    [Array.from({ length: 300 }, (_, n) => file(`src/${n}.ts`, 1)), {}],
    [[file('src/a.ts', -1)], {}],
    [[file('tests/fixtures/a', 10, 0, { status: 'renamed' })], {}],
  ];
  for (const [files, overrides] of cases) await run(files, overrides, (result, f) => {
    assert.equal(result.verdict, 'error');
    assert.equal(f.artifact().verdict, 'error');
    assert.equal(f.calls.warnings.length, 1);
    assert.deepEqual(f.calls.comments, []);
    assert.deepEqual(f.calls.failures, []);
  });
});

test('changed head cannot publish a stale size comment', async () => {
  const f = fixture([file('src/a.ts', 401)]);
  try {
    f.github.rest.pulls.get = async () => ({ data: { ...f.pr, head: { sha: 'b'.repeat(40) } } });
    const result = await reportSize(f);
    assert.equal(result.verdict, 'stale');
    assert.equal(f.artifact().verdict, 'stale');
    assert.deepEqual(f.calls.comments, []);
  } finally { f.close(); }
});

test('errors remain advisory and preserve run evidence', async () => {
  const f = fixture([file('src/a.ts', 401)]);
  try {
    f.github.paginate = async () => { throw new Error('GitHub unavailable'); };
    const result = await reportSize(f);
    assert.equal(result.verdict, 'error');
    assert.equal(f.artifact().reason, 'GitHub unavailable');
    assert.match(f.calls.summaries[0], /Measurement result: error/);
    assert.deepEqual(f.calls.failures, []);
  } finally { f.close(); }
});

test('existing marker updated once; foreign warning comments remain untouched', async () => {
  const f = fixture([file('src/a.ts', 200)]);
  try {
    f.calls.existing = [
      { id: 10, user: { login: 'attacker' }, body: '<!-- pr-size-warning -->' },
      { id: 11, user: { login: 'github-actions[bot]' }, body: '<!-- pr-size-warning --> old' },
    ];
    await reportSize(f);
    assert.deepEqual(f.calls.comments.map(c => [c.type, c.comment_id]), [['update', 11]]);
    f.calls.existing[1].body = f.calls.comments[0].body;
    await reportSize(f);
    assert.equal(f.calls.comments.length, 1);
  } finally { f.close(); }
});

test('fork behavior stays skipped and still produces an explicit artifact', async () => {
  await run([file('src/a.ts', 401)], { head: { sha: 'a'.repeat(40), repo: { full_name: 'fork/hypertask' } } }, (result, f) => {
    assert.equal(result.verdict, 'skipped');
    assert.equal(f.artifact().verdict, 'skipped');
    assert.deepEqual(f.calls.comments, []);
    assert.deepEqual(f.calls.failures, []);
  });
});

test('actual metadata and size workflow dispatch preserve changed_files and run the reporter', async () => {
  const f = fixture([file('src/a.ts', 401)]);
  const previous = { workspace: process.env.GITHUB_WORKSPACE, metadata: process.env.PR_METADATA, temp: process.env.RUNNER_TEMP };
  try {
    process.env.GITHUB_WORKSPACE = resolve('.');
    process.env.RUNNER_TEMP = f.reportDirectory;
    await new AsyncFunction('github', 'context', 'core', steps.find(s => s.id === 'metadata').with.script)(f.github, f.context, f.core);
    process.env.PR_METADATA = f.calls.outputs.pr;
    await new AsyncFunction('require', 'github', 'context', 'core', steps.find(s => s.id === 'size').with.script)(createRequire(resolve('package.json')), f.github, f.context, f.core);
    assert.equal(f.artifact().counted, 401);
    assert.equal(f.artifact().verdict, 'would-block');
    assert.equal(f.calls.comments.length, 1);
    assert.deepEqual(f.calls.failures, []);
  } finally {
    for (const [key, value] of Object.entries({ GITHUB_WORKSPACE: previous.workspace, PR_METADATA: previous.metadata, RUNNER_TEMP: previous.temp })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    f.close();
  }
});

test('missing or invalid workflow metadata still produces explicit error artifacts and summaries', async () => {
  for (const prMetadata of [undefined, '{invalid']) {
    const f = fixture([file('src/a.ts', 1)]);
    try {
      const result = await reportSize({ ...f, pr: undefined, prMetadata });
      assert.equal(result.verdict, 'error');
      assert.equal(f.artifact().verdict, 'error');
      assert.equal(f.artifact().pr, 2079);
      assert.match(f.calls.summaries[0], /Measurement result: error/);
      assert.deepEqual(f.calls.failures, []);
    } finally { f.close(); }
  }
});

test('rerun attempts preserve distinct measurement artifacts', async () => {
  const f = fixture([file('src/a.ts', 1)]);
  try {
    f.context.runAttempt = 1;
    await reportSize(f);
    f.context.runAttempt = 2;
    await reportSize(f);
    assert.equal(readdirSync(f.reportDirectory).length, 2);
    assert.match(steps.find(s => s.name === 'Save size measurement').with.name, /github\.run_attempt/);
  } finally { f.close(); }
});


test('stale PR metadata cannot inflate the current production comparison', async () => {
  await run([file('src/auto.ts', 366, 34)], agent({
    changed_files: 38, additions: 431, deletions: 98,
    base: { ref: 'production', sha: 'b'.repeat(40) },
  }), (result, f) => {
    assert.equal(result.counted, 400);
    assert.equal(result.verdict, 'within-cap');
    assert.equal(result.base, 'c'.repeat(40));
    assert.equal(f.calls.outputs.blocked, 'false');
    assert.equal(f.calls.comparison, `${result.base}...${f.pr.head.sha}`);
  }, BLOCKING);
});

test('missing comparison files cannot become a passing measurement', async () => {
  const f = fixture([]);
  try {
    f.github.rest.repos.compareCommitsWithBasehead = async () => ({ data: {} });
    const result = await reportSize(f);
    assert.equal(result.verdict, 'error');
    assert.equal(f.calls.outputs.blocked, undefined);
  } finally { f.close(); }
});
