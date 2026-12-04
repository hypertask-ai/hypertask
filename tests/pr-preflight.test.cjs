const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, '../.github/scripts/pr-preflight.cjs');
const { preflight, titleProblem, countHandWritten, parseNumstat } = require(script);
const GOOD = 'HTPR-8935 [INFRA] Stop oversized pull requests';

function gitRepo(t, files, baseFiles = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-preflight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', ...args], {
    cwd: root, encoding: 'utf8',
  });
  const writeFiles = (files) => {
    for (const [name, lines] of Object.entries(files)) {
      const file = path.join(root, name);
      if (lines === null) fs.rmSync(file);
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Array.from({ length: lines }, (_, index) => `line ${index}\n`).join(''));
      }
    }
  };
  assert.equal(git('init', '-q', '-b', 'production').status, 0);
  fs.writeFileSync(path.join(root, 'base.txt'), 'base\n');
  writeFiles(baseFiles);
  assert.equal(git('add', '-A').status, 0);
  assert.equal(git('commit', '-q', '-m', 'base').status, 0);
  assert.equal(git('checkout', '-q', '-b', 'feature').status, 0);
  writeFiles(files);
  git('add', '-A');
  assert.equal(git('commit', '-q', '-m', 'feature').status, 0);
  return root;
}

function runCli(args, cwd) {
  return spawnSync('node', [script, ...args], { cwd, encoding: 'utf8', timeout: 30_000 });
}

test('a 1256-line change is refused with the split message, before anything opens', (t) => {
  const root = gitRepo(t, { 'src/big.ts': 1256 });
  const result = preflight({ title: GOOD, base: 'production', cwd: root });
  assert.equal(result.ok, false);
  assert.equal(result.output, 'PR size: 1256 hand-written lines is over the 400-line cap. ' +
    'Split it into smaller changes that each build green.');
  const cli = runCli(['--title', GOOD, '--base', 'production'], root);
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /^PR size: 1256 hand-written lines is over the 400-line cap\./);
});

test('a normal 50-line pull request passes on the command line', (t) => {
  const root = gitRepo(t, { 'src/small.ts': 50 });
  const cli = runCli(['--title', GOOD, '--base', 'production'], root);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /50 hand-written lines \(cap 400/);
});

test('a title with no ticket and tag is refused and the right shape is shown', (t) => {
  const result = runCli(['--title', 'Fix the sidebar'], gitRepo(t, { 'src/a.ts': 1 }));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /got:      Fix the sidebar/);
  assert.match(result.stderr, /expected: \(HTPR\|HYFA\|YPER4\|HYCI\)-<n> \[TAG\] <summary>/);
  assert.match(result.stderr, /Example: HTPR-5626 \[INFRA\]/);
});

for (const [title, reason] of [
  ['HTPR-1 fix the sidebar', 'no tag'],
  ['NOPE-12 [INFRA] do a thing', 'unknown ticket prefix'],
  ['HTPR-12 [NOPE] do a thing', 'unknown tag'],
  ['HTPR-12 [INFRA] ', 'no summary'],
]) {
  test(`a title with ${reason} is refused`, () => assert.ok(titleProblem(title)));
}

test('generated and fixture lines are skipped, like the GitHub guard skips them', () => {
  const size = countHandWritten(parseNumstat(
    '1256\t0\tsrc/big.ts\n900\t0\tpackage-lock.json\n40\t40\ttests/fixtures/large.json',
  ));
  assert.deepEqual(size, { counted: 1256, ignored: 980, cap: 400, overCap: true });
});

test('deleted flag definitions do not count toward the cap', () => {
  const size = countHandWritten([
    { filenames: ['src/lib/flags/definitions/a.ts'], lines: 500, status: 'removed' },
  ]);
  assert.deepEqual(size, { counted: 0, ignored: 500, cap: 400, overCap: false });
});

test('a flag retirement ignores deleted lines in step with the GitHub guard', () => {
  const changes = [
    { filenames: ['src/lib/flags/definitions/expired.ts'], additions: 0, deletions: 600, lines: 600, status: 'removed' },
    { filenames: ['tests/retired-flag.test.cjs'], additions: 40, deletions: 600, lines: 640, status: 'modified' },
  ];
  assert.deepEqual(countHandWritten(changes), { counted: 40, ignored: 1200, cap: 400, overCap: false });
  assert.deepEqual(countHandWritten([changes[0], { ...changes[1], additions: 450, lines: 1050 }]),
    { counted: 450, ignored: 1200, cap: 400, overCap: true });
});

test('preflight ignores deletions on a flag-retirement diff and still counts additions', (t) => {
  const definition = 'src/lib/flags/definitions/retired.ts';
  const baseFiles = { [definition]: 500, 'tests/retired-flag.test.cjs': 600 };
  const distinctNext = (root, lines) => {
    fs.writeFileSync(path.join(root, 'tests/next.test.cjs'),
      Array.from({ length: lines }, (_, index) => `new test line ${index}\n`).join(''));
    const git = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qa', '--amend', '--no-edit'], { cwd: root, encoding: 'utf8' });
    assert.equal(git.status, 0, git.stderr);
  };
  const small = gitRepo(t, { [definition]: null, 'tests/retired-flag.test.cjs': null, 'tests/next.test.cjs': 40 }, baseFiles);
  distinctNext(small, 40);
  const result = preflight({ title: GOOD, base: 'production', cwd: small });
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /40 hand-written lines \(cap 400, 1100 .* skipped\)/);
  const large = gitRepo(t, { [definition]: null, 'tests/retired-flag.test.cjs': null, 'tests/next.test.cjs': 450 }, baseFiles);
  distinctNext(large, 450);
  const refused = preflight({ title: GOOD, base: 'production', cwd: large });
  assert.equal(refused.ok, false, refused.output);
  assert.match(refused.output, /450 hand-written lines is over the 400-line cap/);
});

test('preflight lets a dead workflow and its tests go while still capping additions', (t) => {
  const workflow = '.github/workflows/retired-guard.yml';
  const retiredTest = 'tests/retired-guard.test.cjs';
  const baseFiles = { [workflow]: 600, [retiredTest]: 500 };
  const distinctNext = (root, lines) => {
    fs.writeFileSync(path.join(root, 'tests/pr-guards.test.cjs'),
      Array.from({ length: lines }, (_, index) => `new guard line ${index}\n`).join(''));
    const git = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qa', '--amend', '--no-edit'], { cwd: root, encoding: 'utf8' });
    assert.equal(git.status, 0, git.stderr);
  };
  const small = gitRepo(t, { [workflow]: null, [retiredTest]: null, 'tests/pr-guards.test.cjs': 400 }, baseFiles);
  distinctNext(small, 400);
  const result = preflight({ title: GOOD, base: 'production', cwd: small });
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /400 hand-written lines \(cap 400, 1100 .* skipped\)/);
  const large = gitRepo(t, { [workflow]: null, [retiredTest]: null, 'tests/pr-guards.test.cjs': 401 }, baseFiles);
  distinctNext(large, 401);
  const refused = preflight({ title: GOOD, base: 'production', cwd: large });
  assert.equal(refused.ok, false, refused.output);
  assert.match(refused.output, /401 hand-written lines is over the 400-line cap/);
});

test('preflight lets a retired doc and skill go while still capping additions', (t) => {
  const guide = 'docs/retired-guide.md';
  const skill = '.claude/skills/retired/SKILL.md';
  const plan = 'STALE_PLAN.md';
  const baseFiles = { [guide]: 600, [skill]: 500, [plan]: 300 };
  const distinctNext = (root, lines) => {
    fs.writeFileSync(path.join(root, 'tests/doc-guards.test.cjs'),
      Array.from({ length: lines }, (_, index) => `new guard line ${index}\n`).join(''));
    const git = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qa', '--amend', '--no-edit'], { cwd: root, encoding: 'utf8' });
    assert.equal(git.status, 0, git.stderr);
  };
  const small = gitRepo(t, { [guide]: null, [skill]: null, [plan]: null, 'tests/doc-guards.test.cjs': 400 }, baseFiles);
  distinctNext(small, 400);
  const result = preflight({ title: GOOD, base: 'production', cwd: small });
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /400 hand-written lines \(cap 400, 1400 .* skipped\)/);
  const large = gitRepo(t, { [guide]: null, [skill]: null, [plan]: null, 'tests/doc-guards.test.cjs': 401 }, baseFiles);
  distinctNext(large, 401);
  const refused = preflight({ title: GOOD, base: 'production', cwd: large });
  assert.equal(refused.ok, false, refused.output);
  assert.match(refused.output, /401 hand-written lines is over the 400-line cap/);
});

test('preflight still counts deleted operational files beside a retired doc', (t) => {
  const guide = 'docs/retired-guide.md';
  const collector = '.claude/skills/ship/scripts/collector.mjs';
  const shell = 'scripts/retired-tool.sh';
  const policyDoc = 'docs/ci-policy.yml';
  const under = gitRepo(t, { [guide]: null, [shell]: null }, { [guide]: 600, [shell]: 100 });
  const passed = preflight({ title: GOOD, base: 'production', cwd: under });
  assert.equal(passed.ok, true, passed.output);
  assert.match(passed.output, /100 hand-written lines \(cap 400, 600 .* skipped\)/);
  const over = gitRepo(t, { [guide]: null, [collector]: null, [policyDoc]: null },
    { [guide]: 600, [collector]: 250, [policyDoc]: 200 });
  const refused = preflight({ title: GOOD, base: 'production', cwd: over });
  assert.equal(refused.ok, false, refused.output);
  assert.match(refused.output, /450 hand-written lines is over the 400-line cap/);
});

for (const status of ['added', 'modified', undefined, 'renamed']) {
  test(`flag definitions with status ${status} still count toward the cap`, () => {
    const change = { filenames: ['src/lib/flags/definitions/a.ts'], lines: 500 };
    if (status) change.status = status;
    assert.deepEqual(countHandWritten([change]), { counted: 500, ignored: 0, cap: 400, overCap: true });
  });
}

test('only single-path deletions inside the flag definitions directory are exempt', () => {
  const changes = [
    { filenames: ['src/lib/flags/other.ts'], lines: 500, status: 'removed' },
    { filenames: ['src/lib/flags/definitions-other/a.ts'], lines: 500, status: 'removed' },
    { filenames: ['src/lib/flags/definitions/a.ts', 'src/lib/flags/definitions/b.ts'], lines: 500, status: 'removed' },
  ];
  assert.deepEqual(countHandWritten(changes), { counted: 1500, ignored: 0, cap: 400, overCap: true });
});

test('preflight accepts over-cap deletions of flag definitions', (t) => {
  const filename = 'src/lib/flags/definitions/retired flag.ts';
  const root = gitRepo(t, { [filename]: null }, { [filename]: 500 });
  const result = preflight({ title: GOOD, base: 'production', cwd: root });
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /0 hand-written lines \(cap 400, 500 .* skipped\)/);
});

for (const [status, baseFiles] of [
  ['added', {}],
  ['modified', { 'src/lib/flags/definitions/a.ts': 1 }],
]) {
  test(`preflight rejects over-cap ${status} flag definitions`, (t) => {
    const root = gitRepo(t, { 'src/lib/flags/definitions/a.ts': 501 }, baseFiles);
    const result = preflight({ title: GOOD, base: 'production', cwd: root });
    assert.equal(result.ok, false, result.output);
    assert.match(result.output, /PR size: 50[01] hand-written lines is over the 400-line cap/);
  });
}

test('preflight counts renamed definitions with spaces alongside exempt deletions', (t) => {
  const old = 'src/lib/flags/definitions/old flag.ts';
  const renamed = 'src/lib/flags/definitions/new flag.ts';
  const removed = 'src/lib/flags/definitions/retired flag.ts';
  const root = gitRepo(t, { [old]: null, [renamed]: 1500, [removed]: null }, { [old]: 1000, [removed]: 500 });
  const result = preflight({ title: GOOD, base: 'production', cwd: root });
  assert.equal(result.ok, false, result.output);
  assert.match(result.output, /PR size: 500 hand-written lines is over the 400-line cap/);
});

test('a rename counts once, braced or plain, and checks both names against the exclusions', () => {
  const changes = parseNumstat([
    '10\t2\tsrc/{old.ts => new.ts}',
    '30\t0\tsrc/generated/{a.ts => b.ts}',
    '5\t0\ta.ts => b.ts',
  ].join('\n'));
  assert.equal(changes[0].filenames.join(','), 'src/old.ts,src/new.ts');
  assert.equal(changes[2].filenames.join(','), 'a.ts,b.ts');
  assert.deepEqual(countHandWritten(changes), { counted: 17, ignored: 30, cap: 400, overCap: false });
});

test('NUL-delimited counts and statuses preserve unusual paths and renames', () => {
  const numstat = [
    '1\t0\tadded path.ts', '0\t500\tremoved path.ts', '2\t3\tmodified\tpath\n.ts',
    '10\t2\t', 'old => file.ts', 'new\tfile.ts', '',
  ].join('\0');
  const statuses = [
    'A', 'added path.ts', 'D', 'removed path.ts', 'M', 'modified\tpath\n.ts',
    'R090', 'old => file.ts', 'new\tfile.ts', '',
  ].join('\0');
  assert.deepEqual(parseNumstat(numstat, statuses), [
    { filenames: ['added path.ts'], additions: 1, deletions: 0, lines: 1, status: 'added' },
    { filenames: ['removed path.ts'], additions: 0, deletions: 500, lines: 500, status: 'removed' },
    { filenames: ['modified\tpath\n.ts'], additions: 2, deletions: 3, lines: 5, status: 'modified' },
    { filenames: ['old => file.ts', 'new\tfile.ts'], additions: 10, deletions: 2, lines: 12, status: 'renamed' },
  ]);
});

test('mismatched status paths or lengths are refused instead of guessed', () => {
  assert.throws(() => parseNumstat('0\t500\ta.ts\0', 'D\0b.ts\0'), /paths do not match/);
  assert.throws(() => parseNumstat('0\t500\ta.ts\0', 'D\0a.ts\0D\0b.ts\0'), /lengths do not match/);
  assert.throws(() => parseNumstat('0\t500\ta.ts\0', 'D\0'), /paths do not match/);
  assert.throws(() => parseNumstat('0\t500\ta.ts\0', 'R100\0a.ts\0b.ts\0'), /paths do not match/);
});

test('an unreadable line count is refused instead of guessed', () => {
  assert.throws(() => parseNumstat('12\t0'), /Unreadable git diff line/);
  assert.throws(() => countHandWritten([{ filenames: ['src/a.ts'], lines: Number.NaN }]), /no trustworthy size count/);
});

test('an over-cap change opens only with a recorded reason', (t) => {
  const root = gitRepo(t, { 'src/big.ts': 1256 });
  const result = runCli(['--title', GOOD, '--base', 'production', '--allow-over-cap', 'one mechanical rename'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PR size exception recorded: one mechanical rename/);
});

test('an unreadable base or a missing title is refused, never treated as small', (t) => {
  const root = gitRepo(t, { 'src/small.ts': 5 });
  assert.match(preflight({ title: GOOD, base: 'origin/missing', cwd: root }).output,
    /PR size could not be measured against origin\/missing/);
  const cli = runCli([], root);
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /--title is required/);
});
