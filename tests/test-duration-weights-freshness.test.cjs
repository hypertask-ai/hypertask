const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const weights = JSON.parse(readFileSync(path.join(root, "config/test-duration-weights.json"), "utf8"));

test("duration weights are positive integers", () => {
  assert.ok(Object.values(weights.files).every(value => Number.isInteger(value) && value >= 1));
});

test("at most 20% of runnable tests lack duration weights", async () => {
  const { discoverTestFiles } = await import(pathToFileURL(path.join(root, "scripts/test-inventory.mjs")).href);
  const { supported } = await discoverTestFiles({ root, testsRoot: path.join(root, "tests") });
  const missing = supported.filter(file => !Object.hasOwn(weights.files, file));
  assert.ok(missing.length <= supported.length * 0.2,
    `${missing.length}/${supported.length} tests lack weights; regenerate config/test-duration-weights.json`);
});

test("at most 10% of duration weights reference deleted files", () => {
  const files = Object.keys(weights.files);
  const deleted = files.filter(file => !existsSync(path.resolve(root, file)));
  assert.ok(deleted.length <= files.length * 0.1,
    `${deleted.length}/${files.length} weights reference deleted files; regenerate with --prune-missing`);
});

test("duration regeneration carries forward unseen weights and prunes only when requested", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "test-weights-freshness-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const folder of ["tests", "reports/a", "reports/b"]) mkdirSync(path.join(directory, folder), { recursive: true });
  for (const file of ["measured.test.cjs", "carried.test.cjs"]) writeFileSync(path.join(directory, "tests", file), "");
  for (const report of ["a", "b"]) {
    writeFileSync(path.join(directory, `reports/${report}/test-durations.json`), JSON.stringify({
      files: [
        { file: "tests/measured.test.cjs", durationMs: 4000, concurrency: 2 },
        { file: "tests/missing-report.test.cjs", durationMs: 8000, concurrency: 2 },
      ],
    }));
  }
  writeFileSync(path.join(directory, "fallback.json"), JSON.stringify({
    files: {
      "tests/measured.test.cjs": 9999,
      "tests/carried.test.cjs": 123,
      "tests/missing-fallback.test.cjs": 456,
    },
  }));

  const cases = [
    [[], { "tests/measured.test.cjs": 4000, "tests/missing-report.test.cjs": 8000 }],
    [["--fallback", "fallback.json"], {
      "tests/carried.test.cjs": 123,
      "tests/measured.test.cjs": 4000,
      "tests/missing-fallback.test.cjs": 456,
      "tests/missing-report.test.cjs": 8000,
    }],
    [["--prune-missing"], { "tests/measured.test.cjs": 4000 }],
    [["--fallback", "fallback.json", "--prune-missing"], { "tests/carried.test.cjs": 123, "tests/measured.test.cjs": 4000 }],
    [["--fallback", "absent.json", "--prune-missing"], { "tests/measured.test.cjs": 4000 }],
  ];
  for (const [flags, expected] of cases) {
    const result = spawnSync(process.execPath, [
      path.join(root, "scripts/test-duration-weights.mjs"), "--input", "reports", "--out", "weights.json", ...flags,
    ], { cwd: directory, encoding: "utf8", timeout: 20000 });
    assert.equal(result.status, 0, result.stderr);
    const generated = JSON.parse(readFileSync(path.join(directory, "weights.json"), "utf8"));
    assert.deepEqual(generated.files, expected, flags.join(" "));
    assert.equal(generated.defaultWorkMs, 6000);
    assert.equal(generated.reports, 2);
  }
});

test("duration regeneration rejects disjoint shards from a single CI run", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "test-weights-single-run-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const shard of ["0", "1", "2"]) {
    mkdirSync(path.join(directory, `reports/${shard}`), { recursive: true });
    writeFileSync(path.join(directory, `reports/${shard}/test-durations.json`), JSON.stringify({
      files: [{ file: `tests/own-${shard}.test.cjs`, durationMs: 4000, concurrency: 2 }],
      sharedFiles: [{ file: `tests/shared-${shard}.test.cjs`, testMs: 1000 }],
    }));
  }
  const result = spawnSync(process.execPath, [
    path.join(root, "scripts/test-duration-weights.mjs"), "--input", "reports", "--out", "weights.json",
  ], { cwd: directory, encoding: "utf8", timeout: 20000 });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /at least 2 independent CI runs, not disjoint shards of a single run/);
  assert.equal(existsSync(path.join(directory, "weights.json")), false);
});

test("duration regeneration clamps measured and fallback weights to positive integers", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "test-weights-clamp-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const report of ["a", "b"]) {
    mkdirSync(path.join(directory, `reports/${report}`), { recursive: true });
    writeFileSync(path.join(directory, `reports/${report}/test-durations.json`), JSON.stringify({
      files: [{ file: "tests/measured.test.cjs", durationMs: 0.4, concurrency: 2 }],
      sharedFiles: [{ file: "tests/shared.test.cjs", testMs: 0 }],
    }));
  }
  writeFileSync(path.join(directory, "fallback.json"), JSON.stringify({
    files: {
      "tests/measured.test.cjs": 9999,
      "tests/carried-zero.test.cjs": 0,
      "tests/carried-fraction.test.cjs": 1.6,
      "tests/carried-negative.test.cjs": -1,
      "tests/carried-invalid.test.cjs": "invalid",
    },
  }));
  const result = spawnSync(process.execPath, [
    path.join(root, "scripts/test-duration-weights.mjs"), "--input", "reports", "--out", "weights.json", "--fallback", "fallback.json",
  ], { cwd: directory, encoding: "utf8", timeout: 20000 });
  assert.equal(result.status, 0, result.stderr);
  const generated = JSON.parse(readFileSync(path.join(directory, "weights.json"), "utf8"));
  assert.deepEqual(generated.files, {
    "tests/carried-fraction.test.cjs": 2,
    "tests/carried-zero.test.cjs": 1,
    "tests/measured.test.cjs": 1,
    "tests/shared.test.cjs": 1,
  });
  assert.equal(generated.defaultWorkMs, 1);
});

for (const [name, concurrencies] of [["mixed", [1, 3]], ["serial-only", [1, 1]]]) {
  test(`${name} concurrency reports record own-process and shared files in one duration unit`, (t) => {
    const directory = mkdtempSync(path.join(tmpdir(), "test-weights-unit-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    for (const [index, concurrency] of concurrencies.entries()) {
      mkdirSync(path.join(directory, `reports/${index}`), { recursive: true });
      writeFileSync(path.join(directory, `reports/${index}/test-durations.json`), JSON.stringify({
        files: [{ file: "tests/own.test.cjs", durationMs: 6000, concurrency }],
        sharedFiles: [{ file: "tests/shared.test.cjs", testMs: 6000 }],
      }));
    }
    const result = spawnSync(process.execPath, [
      path.join(root, "scripts/test-duration-weights.mjs"), "--input", "reports", "--out", "weights.json",
    ], { cwd: directory, encoding: "utf8", timeout: 20000 });
    assert.equal(result.status, 0, result.stderr);
    const generated = JSON.parse(readFileSync(path.join(directory, "weights.json"), "utf8"));
    assert.deepEqual(generated.files, { "tests/own.test.cjs": 6000, "tests/shared.test.cjs": 6000 });
    assert.equal(generated.defaultWorkMs, 6000);
  });
}
