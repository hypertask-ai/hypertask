const assert = require("node:assert/strict");
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const yaml = require("js-yaml");

const root = path.resolve(__dirname, "..");

function fixture(t, sources) {
  const directory = mkdtempSync(path.join(tmpdir(), "run-tests-timings-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const folder of ["scripts/lib", "config", "tests/helpers", "node_modules/tsx/dist"]) mkdirSync(path.join(directory, folder), { recursive: true });
  for (const file of ["run-tests.mjs", "test-inventory.mjs", "test-duration-reporter.mjs", "test-quarantine.mjs", "test-execution-count.mjs", "todo-passing.mjs", "test-isolation.mjs", "test-lanes.mjs", "test-selection.mjs", "lib/flag-index.cjs"]) {
    copyFileSync(path.join(root, "scripts", file), path.join(directory, "scripts", file));
  }
  writeFileSync(path.join(directory, "tests/helpers/register-server-only.cjs"), "");
  writeFileSync(path.join(directory, "config/quarantined-tests.json"), '{"tests":[]}');
  writeFileSync(path.join(directory, "node_modules/tsx/dist/cli.mjs"), `import { readFileSync } from 'node:fs'; eval(readFileSync(process.argv[2], 'utf8'));`);
  for (const [file, source] of Object.entries(sources)) writeFileSync(path.join(directory, "tests", file), source);
  return directory;
}

function run(directory, files = [], overrides = {}) {
  const result = spawnSync(process.execPath, ["scripts/run-tests.mjs", ...files], {
    cwd: directory,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, npm_config_test_name_pattern: undefined, NODE_OPTIONS: "", CI: "true", TEST_CONCURRENCY: "2", GITHUB_STEP_SUMMARY: path.join(directory, "summary.md"), ...overrides },
    encoding: "utf8",
    timeout: 20000,
  });
  const reportFile = path.join(directory, "test-durations.json");
  const summaryFile = path.join(directory, "summary.md");
  return { ...result, report: existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, "utf8")) : null, summary: existsSync(summaryFile) ? readFileSync(summaryFile, "utf8") : "" };
}

test("runner publishes every process run, descending top 20 and lane accounting", (t) => {
  const sources = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [
    `shared-${index}.test.cjs`, `require('node:test')('shared ${index}', () => {});`,
  ]));
  sources["action-archive-cache.test.cjs"] = `require('node:test')('isolated fixture', () => {});`;
  sources["serial.test.ts"] = `console.log('serial TypeScript fixture');`;
  const directory = fixture(t, sources);
  const { status, stderr, stdout, report, summary } = run(directory);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /isolated fixture/);
  assert.match(stdout, /shared 0/);
  assert.match(stdout, /serial TypeScript fixture/);
  assert.equal(report.selectedFiles, 23);
  assert.equal(report.recordedRuns, 4);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.files.map(({ file }) => file).sort(), [
    "Shared Node lane 1/2 (10 files)",
    "Shared Node lane 2/2 (11 files)",
    "tests/action-archive-cache.test.cjs",
    "tests/serial.test.ts",
  ].sort());
  for (let index = 1; index < report.files.length; index++) assert.ok(report.files[index - 1].durationMs >= report.files[index].durationMs);
  const laneRows = report.files.filter(({ lane }) => lane);
  assert.equal(laneRows.reduce((total, row) => total + row.fileCount, 0), 21);
  assert.equal(report.concurrency, 2);
  assert.equal(report.sharedFiles.length, laneRows.reduce((total, row) => total + row.fileCount, 0));
  assert.equal(report.totalFileDurationMs, report.files.reduce((sum, file) => sum + file.durationMs, 0));
  assert.equal(report.longestLaneMs, Math.max(...laneRows.map(({ durationMs }) => durationMs)));
  assert.equal(report.poolEstimatedMs, 0);
  assert.equal(report.serialDurationMs, report.files.find(({ file }) => file === "tests/action-archive-cache.test.cjs").durationMs);
  assert.equal(report.tsSerialMs, report.files.find(({ file }) => file === "tests/serial.test.ts").durationMs);
  assert.equal(report.laneAdjustedDurationMs, report.serialDurationMs + Math.max(report.poolEstimatedMs, report.longestLaneMs) + report.tsSerialMs);
  assert.equal(report.differencePercent, 100 * (report.laneAdjustedDurationMs - report.durationMs) / report.durationMs);
  assert.ok(report.durationMs >= Math.max(...report.files.map(({ durationMs }) => durationMs)));
  const rows = summary.split("\n").filter(line => /^\| \d+ \|/.test(line));
  assert.equal(rows.length, report.files.length);
  assert.deepEqual(rows.map(line => line.split(" | ")[1]), report.files.map(({ file }) => file));
  assert.match(summary, /Recorded 23\/23/);
  assert.match(summary, /longest shared lane/);
  assert.match(summary, /npm\/heavy-job startup is outside/);
});

test("CI runs one lane per core unless TEST_CONCURRENCY overrides it", (t) => {
  const directory = fixture(t, { "lane.test.cjs": `require('node:test')('lane fixture', () => {});` });
  const { status, report, stdout, stderr } = run(directory, [], { TEST_CONCURRENCY: "" });
  assert.equal(status, 0, stderr);
  const cores = Math.max(1, require("node:os").availableParallelism());
  assert.equal(report.cores, cores);
  assert.equal(report.concurrency, cores);
  assert.match(stdout, new RegExp(`Test lanes: ${cores} of ${cores} cores\\.`));
});

test("an invalid TEST_CONCURRENCY fails the run instead of guessing a lane count", (t) => {
  const directory = fixture(t, { "lane.test.cjs": `require('node:test')('lane fixture', () => {});` });
  for (const value of ["0", "-1", "two", "1.5"]) {
    const result = spawnSync(process.execPath, ["scripts/run-tests.mjs"], {
      cwd: directory,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: "", CI: "true", TEST_CONCURRENCY: value },
      encoding: "utf8",
      timeout: 20000,
    });
    assert.notEqual(result.status, 0, value);
    assert.match(result.stderr, new RegExp(`TEST_CONCURRENCY must be a positive integer, got ${value.replace(".", "\\.")}`));
  }
});

test("files that need their own process stay out of a shared lane", (t) => {
  const directory = fixture(t, {
    "env-writer.test.cjs": `process.env.FIXTURE_FLAG = 'set'; require('node:test')('env writer', () => {});`,
    "clean-two.test.cjs": `require('node:test')('clean two', () => {});`,
    "clean-three.test.cjs": `require('node:test')('clean three', () => {});`,
  });
  const { status, stderr, stdout, report } = run(directory);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /env writer/);
  assert.match(stdout, /clean two/);
  assert.match(stdout, /clean three/);
  assert.equal(report.selectedFiles, 3);
  assert.ok(report.files.some(({ file }) => file === "tests/env-writer.test.cjs"), "env-writing file keeps its own process");
  assert.equal(report.sharedFiles.length, 2, "both clean files report their own time");
});

test("process-wide state, loader edits and their helpers keep their own process", async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "run-tests-classify-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(path.join(directory, "tests/helpers"), { recursive: true });
  const sources = {
    "env-write.test.cjs": `process.env.FIXTURE_FLAG = 'set';`,
    "env-delete.test.cjs": `delete process.env.FIXTURE_FLAG;`,
    "env-assign.test.cjs": `Object.assign(process.env, { FIXTURE_FLAG: 'set' });`,
    "env-alias.test.cjs": `const fixtureEnv = process.env;`,
    "globals-define.test.cjs": `Object.defineProperty(global, 'document', { configurable: true, value: {} });`,
    "jsdom-install.test.cjs": `globalThis.window = {};`,
    "stdout-listener.test.cjs": `process.stdout.on('data', () => {});`,
    "prototype-patch.test.cjs": `Date.prototype.toISOString = () => '';`,
    "loader-edit.test.cjs": `require('node:module')._resolveFilename = () => '';`,
    "self-kill.test.cjs": `process.kill(process.pid, 'SIGKILL');`,
    "module-compile.test.cjs": `const fixture = new (require('node:module'))(__filename); fixture._compile('module.exports = 1;', __filename);`,
    "helper-user.test.cjs": `require('./helpers/env-poison.cjs');`,
    "clean.test.cjs": `require('node:test')('clean', () => {});`,
  };
  for (const [file, source] of Object.entries(sources)) writeFileSync(path.join(directory, "tests", file), source);
  writeFileSync(path.join(directory, "tests/helpers/env-poison.cjs"), `Object.assign(process.env, { FIXTURE_FLAG: 'set' });`);
  const { classifySuite } = await import(pathToFileURL(path.join(root, "scripts/test-lanes.mjs")).href);
  const { pool, safe } = await classifySuite({ root: directory, files: Object.keys(sources).map(file => `tests/${file}`) });
  assert.deepEqual(safe, ["tests/clean.test.cjs"]);
  for (const file of Object.keys(sources).filter(file => file !== "clean.test.cjs")) {
    assert.ok(pool.includes(`tests/${file}`), `${file} keeps its own process`);
  }
});

test("pure loadModule callers share lanes while cache-mutating callers stay isolated", async (t) => {
  const sources = {};
  const safeFiles = [];
  const poolFiles = [];
  for (const [index, specifier] of ["tests/helpers/loadModule.cjs", "./helpers/loadModule.cjs", "../helpers/loadModule.cjs", "./helpers/loadModule"].entries()) {
    const file = `pure-${index}.test.cjs`;
    sources[file] = `const { loadModule, findElement } = require('${specifier}'); findElement(loadModule('fixture.ts'), 'div');`;
    safeFiles.push(`tests/${file}`);
    for (const method of ["stubModule", "reloadModule"]) {
      for (const style of ["destructured", "property"]) {
        const file = `${method}-${style}-${index}.test.cjs`;
        sources[file] = style === "destructured"
          ? `const { ${method} } = require('${specifier}'); ${method}('fixture');`
          : `const helpers = require('${specifier}'); helpers.${method}('fixture');`;
        poolFiles.push(`tests/${file}`);
      }
    }
  }
  sources["pure-env-writer.test.cjs"] = `${sources["pure-0.test.cjs"]} process.env.FIXTURE_FLAG = 'set';`;
  sources["pure-hazardous-helper.test.cjs"] = `${sources["pure-0.test.cjs"]} require('./helpers/env-poison.cjs');`;
  poolFiles.push("tests/pure-env-writer.test.cjs", "tests/pure-hazardous-helper.test.cjs");
  const mutations = {
    "console-computed": `console[level] = () => {};`,
    "console-delete-computed": `delete console[level];`,
    "console-delete-property": `delete console.log;`,
    "console-assign": `Object.assign(console, { log() {} });`,
    "console-define": `Object.defineProperty(console, 'log', { value() {} });`,
    "console-define-properties": `Object.defineProperties(console, { log: { value() {} } });`,
    "console-reflect-set": `Reflect.set(console, level, () => {});`,
    "console-reflect-define": `Reflect.defineProperty(console, level, { value() {} });`,
    "console-reflect-delete": `Reflect.deleteProperty(console, level);`,
    "global-define-properties": `Object.defineProperties(globalThis, { fetch: { value() {} } });`,
    "global-reflect-set": `Reflect.set(global, 'fetch', () => {});`,
    "process-reflect-define": `Reflect.defineProperty(process, 'cwd', { value() {} });`,
    "date-computed": `Date[method] = () => 0;`,
    "date-prototype-computed": `Date.prototype[method] = () => '';`,
    "math-computed": `Math[method] = () => 0;`,
    "json-computed": `JSON[method] = () => '';`,
    "date-define": `Object.defineProperty(Date, 'now', { value() {} });`,
    "math-define": `Object.defineProperty(Math, 'random', { value() {} });`,
    "json-reflect-set": `Reflect.set(JSON, 'parse', () => ({}));`,
    "fetch-define": `Object.defineProperty(fetch, 'fixture', { value: true });`,
    "global-fetch": `global.fetch = () => {};`,
    "global-this-fetch": `globalThis.fetch = () => {};`,
  };
  for (const [name, mutation] of Object.entries(mutations)) {
    const file = `pure-${name}.test.cjs`;
    sources[file] = `${sources["pure-0.test.cjs"]} ${mutation}`;
    poolFiles.push(`tests/${file}`);
  }
  const directory = fixture(t, sources);
  copyFileSync(path.join(root, "tests/helpers/loadModule.cjs"), path.join(directory, "tests/helpers/loadModule.cjs"));
  writeFileSync(path.join(directory, "tests/helpers/env-poison.cjs"), `process.env.FIXTURE_FLAG = 'set';`);
  const { classifySuite, hazardousHelpers, needsOwnProcess } = await import(pathToFileURL(path.join(root, "scripts/test-lanes.mjs")).href);
  const helpers = await hazardousHelpers(directory);
  const { safe, pool } = await classifySuite({ root: directory, files: Object.keys(sources).map(file => `tests/${file}`) });
  assert.deepEqual(safe.sort(), safeFiles.sort());
  assert.deepEqual(pool.sort(), poolFiles.sort());
  for (const file of safeFiles) assert.equal(needsOwnProcess(file, sources[file.slice(6)], helpers), false, file);
  for (const file of poolFiles) assert.equal(needsOwnProcess(file, sources[file.slice(6)], helpers), true, file);
});

test("the repository keeps at least 1120 CommonJS test files in shared lanes", async () => {
  const { discoverTestFiles } = await import(pathToFileURL(path.join(root, "scripts/test-inventory.mjs")).href);
  const { classifySuite } = await import(pathToFileURL(path.join(root, "scripts/test-lanes.mjs")).href);
  const { supported } = await discoverTestFiles({ root, testsRoot: path.join(root, "tests") });
  const { safe } = await classifySuite({ root, files: supported.filter(file => file.endsWith(".test.cjs")) });
  assert.ok(safe.length >= 1120, `expected at least 1120 safe files, got ${safe.length}`);
});

test("a lane over the file cap runs in bounded batches without dropping a file", (t) => {
  const names = Array.from({ length: 6 }, (_, index) => `batch-${index}.test.cjs`);
  const sources = Object.fromEntries(names.map((name, index) => [name, `require('node:test')('batch file ${index}', () => {});`]));
  const directory = fixture(t, sources);
  const { status, stderr, stdout, report } = run(directory, [], { TEST_LANE_FILE_CAP: "2" });
  assert.equal(status, 0, stderr);
  for (let index = 0; index < names.length; index++) assert.match(stdout, new RegExp(`batch file ${index}\\b`));
  const lanes = report.files.filter(({ lane }) => lane);
  assert.equal(lanes.length, 4);
  for (const row of lanes) assert.ok(row.fileCount <= 2, `${row.file} carried ${row.fileCount} files`);
  for (const row of lanes) assert.match(row.file, /batch \d+\/\d+/);
  assert.equal(lanes.reduce((total, row) => total + row.fileCount, 0), names.length);
  const laneWalls = lanes.reduce((walls, row) => walls.set(row.lane, (walls.get(row.lane) ?? 0) + row.durationMs), new Map());
  assert.equal(report.longestLaneMs, Math.max(...laneWalls.values()), "a lane's wall time sums its sequential batches");
});

test("a batch killed mid-flight keeps the other results and names that one file", (t) => {
  const names = Array.from({ length: 12 }, (_, index) => `neighbour-${index}.test.cjs`);
  const sources = {
    "killer.test.cjs": [
      "const { test } = require('node:test');",
      "const self = process;",
      "setTimeout(() => { self.kill(self.pid, 'SIGKILL'); }, 2500);",
      "test('killer waits for its own deadline', () => {});",
      "setInterval(() => {}, 1000);",
    ].join("\n"),
    ...Object.fromEntries(names.map((name, index) => [name, `require('node:test')('neighbour ${index} result', () => {});`])),
  };
  const directory = fixture(t, sources);
  const { status, stderr, stdout } = run(directory, [], { TEST_LANE_FILE_CAP: "3" });
  assert.equal(status, 1);
  for (let index = 0; index < names.length; index++) assert.match(stdout, new RegExp(`neighbour ${index} result`));
  assert.match(stderr, /terminated by SIGKILL; \d+ file\(s\) of this run lost their result/);
  assert.match(stderr, /Re-running \d+ file\(s\) alone so their results survive: .*tests\/killer\.test\.cjs/);
  assert.match(stderr, /Failed alone: tests\/killer\.test\.cjs/);
});

test("one worker runs every file in the pool instead of two classes at once", (t) => {
  const names = Array.from({ length: 3 }, (_, index) => `single-${index}.test.cjs`);
  const sources = {
    "single-env.test.cjs": `process.env.FIXTURE_FLAG = 'set'; require('node:test')('single env file', () => {});`,
    ...Object.fromEntries(names.map((name, index) => [name, `require('node:test')('single file ${index}', () => {});`])),
  };
  const directory = fixture(t, sources);
  const { status, stderr, stdout, report } = run(directory, [], { TEST_CONCURRENCY: "1" });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /single env file/);
  for (let index = 0; index < names.length; index++) assert.match(stdout, new RegExp(`single file ${index}\\b`));
  assert.match(stdout, /Shared lanes: 0 for 0 safe files; own-process files: 4 at pool width 1\./);
  assert.equal(report.files.filter(({ lane }) => lane).length, 0);
  assert.equal(report.sharedFiles.length, 0);
  assert.equal(report.longestLaneMs, 0);
});

test("an invalid TEST_LANE cap fails the run instead of lifting the bound", (t) => {
  const directory = fixture(t, { "lane.test.cjs": `require('node:test')('lane fixture', () => {});` });
  for (const [name, value] of [["TEST_LANE_FILE_CAP", "0"], ["TEST_LANE_FILE_CAP", "twenty"], ["TEST_LANE_BYTE_CAP", "-5"], ["TEST_LANE_CONCURRENCY", "1.5"]]) {
    const result = spawnSync(process.execPath, ["scripts/run-tests.mjs"], {
      cwd: directory,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: "", CI: "true", TEST_CONCURRENCY: "2", [name]: value },
      encoding: "utf8",
      timeout: 20000,
    });
    assert.notEqual(result.status, 0, `${name}=${value}`);
    assert.match(result.stderr, new RegExp(`${name} must be a positive integer, got ${value.replace(".", "\\.")}`));
  }
});

test("lane rows never become per-file weights", async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "test-weights-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const folder of ["scripts", "reports/a", "reports/b"]) mkdirSync(path.join(directory, folder), { recursive: true });
  copyFileSync(path.join(root, "scripts/test-duration-weights.mjs"), path.join(directory, "scripts/test-duration-weights.mjs"));
  for (const report of ["a", "b"]) {
    writeFileSync(path.join(directory, `reports/${report}/test-durations.json`), JSON.stringify({
      files: [
        { file: "tests/heavy.test.cjs", durationMs: 8000, concurrency: 2 },
        { file: "tests/safe.test.cjs", durationMs: 1200, concurrency: 1 },
        { file: "Shared Node lane 1/1, batch 1/2 (20 files)", durationMs: 90000, concurrency: 2, lane: 1, fileCount: 20 },
      ],
      sharedFiles: [{ file: "tests/safe.test.cjs", testMs: 300 }],
    }));
  }
  const result = spawnSync(process.execPath, ["scripts/test-duration-weights.mjs", "--input", "reports", "--out", "weights.json"], { cwd: directory, encoding: "utf8", timeout: 20000 });
  assert.equal(result.status, 0, result.stderr);
  const weights = JSON.parse(readFileSync(path.join(directory, "weights.json"), "utf8"));
  assert.deepEqual(Object.keys(weights.files), ["tests/heavy.test.cjs", "tests/safe.test.cjs"]);
  assert.equal(weights.files["tests/heavy.test.cjs"], 8000);
  assert.equal(weights.files["tests/safe.test.cjs"], 750);
  assert.equal(weights.defaultWorkMs, 8000);
});

test("a lane over the byte budget splits into more processes without dropping a file", (t) => {
  const names = Array.from({ length: 6 }, (_, index) => `bytes-${index}.test.cjs`);
  const padding = "x".repeat(400);
  const sources = Object.fromEntries(names.map((name, index) => [
    name, `const padding = '${padding}';\nrequire('node:test')('byte file ${index} ' + padding.length, () => {});`,
  ]));
  const directory = fixture(t, sources);
  const { status, stderr, stdout, report } = run(directory, [], { TEST_LANE_BYTE_CAP: "600", TEST_LANE_FILE_CAP: "40" });
  assert.equal(status, 0, stderr);
  for (let index = 0; index < names.length; index++) assert.match(stdout, new RegExp(`byte file ${index} 400`));
  const lanes = report.files.filter(({ lane }) => lane);
  assert.equal(lanes.length, names.length);
  for (const row of lanes) assert.equal(row.fileCount, 1, `${row.file} carried ${row.fileCount} files`);
  assert.equal(report.sharedFiles.length, names.length);
});

test("runner honors selected files and overwrites previous timing JSON", (t) => {
  const directory = fixture(t, {
    "chosen.test.cjs": `require('node:test')('chosen fixture', () => {});`,
    "other.test.cjs": `throw Error('unselected fixture ran');`,
  });
  writeFileSync(path.join(directory, "test-durations.json"), '{"stale":true}');
  const { status, report, stdout, stderr } = run(directory, ["tests/chosen.test.cjs"]);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /chosen fixture/);
  assert.doesNotMatch(stdout, /unselected fixture ran/);
  assert.equal(report.selectedFiles, 1);
  assert.deepEqual(report.files.map(({ file }) => file), ["tests/chosen.test.cjs"]);
  assert.equal(report.stale, undefined);
});

const focusedSources = {
  "alpha.test.cjs": `const test = require('node:test'); test('alpha one', () => console.log('ran alpha one')); test('alpha two', () => console.log('ran alpha two'));`,
  "beta.test.cjs": `require('node:test')('beta one', () => console.log('ran beta one'));`,
  "gamma.test.cjs": `require('node:test')('gamma', () => console.log('ran gamma'));`,
  "delta.test.ts": `import('node:test').then(({ default: test }) => { test('delta one', () => console.log('ran delta one')); test('delta two', () => console.log('ran delta two')); });`,
};
const everyFocusedCase = ["alpha one", "alpha two", "beta one", "gamma", "delta one", "delta two"];

function ranCases(stdout) {
  return everyFocusedCase.filter((name) => stdout.includes(`ran ${name}`));
}

test("a named case runs only that case, whether its file runs alone or in a shared lane", (t) => {
  const directory = fixture(t, focusedSources);
  const alone = run(directory, ["tests/alpha.test.cjs", "--test-name-pattern=alpha one"]);
  assert.equal(alone.status, 0, alone.stderr);
  assert.deepEqual(ranCases(alone.stdout), ["alpha one"]);
  assert.equal(alone.report.selectedFiles, 1);
  const shared = run(directory, ["tests/alpha.test.cjs", "tests/beta.test.cjs", "tests/gamma.test.cjs", "--test-name-pattern", "one$"]);
  assert.equal(shared.status, 0, shared.stderr);
  assert.match(shared.stdout, /Shared lanes: [1-9]/);
  assert.deepEqual(ranCases(shared.stdout), ["alpha one", "beta one"]);
  assert.equal(shared.report.selectedFiles, 3);
});

test("a named case reaches TypeScript tests too", (t) => {
  const directory = fixture(t, focusedSources);
  const mixed = run(directory, ["tests/delta.test.ts", "tests/alpha.test.cjs", "--test-name-pattern=two"]);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.deepEqual(ranCases(mixed.stdout), ["alpha two", "delta two"]);
  for (const reporter of ["", "--test-reporter=spec"]) {
    const alone = run(directory, ["tests/delta.test.ts", "--test-name-pattern=delta one"], { NODE_OPTIONS: reporter });
    assert.equal(alone.status, 0, alone.stderr);
    assert.deepEqual(ranCases(alone.stdout), ["delta one"]);
  }
});

test("a pattern npm took as its own option still selects only that case", (t) => {
  const directory = fixture(t, focusedSources);
  const { status, stdout, stderr } = run(directory, ["tests/alpha.test.cjs"], { npm_config_test_name_pattern: "alpha two" });
  assert.equal(status, 0, stderr);
  assert.deepEqual(ranCases(stdout), ["alpha two"]);
});

test("a case that matches nothing fails clearly instead of passing on empty files", (t) => {
  const directory = fixture(t, focusedSources);
  for (const selection of [
    ["tests/alpha.test.cjs"],
    ["tests/alpha.test.cjs", "tests/beta.test.cjs", "tests/gamma.test.cjs"],
    ["tests/delta.test.ts"],
  ]) {
    const { status, stdout, stderr } = run(directory, [...selection, "--test-name-pattern=no such case"], { CI: undefined, GITHUB_ACTIONS: undefined });
    assert.equal(status, 1, selection.join(" "));
    assert.match(stderr, new RegExp(`No test case matched --test-name-pattern=no such case in ${selection.join(", ")}\\.`));
    assert.deepEqual(ranCases(stdout), []);
  }
});

test("a selection the runner cannot honor fails before any test starts", (t) => {
  const directory = fixture(t, focusedSources);
  const cases = [
    [["--test-name-pattern=alpha one"], {}, /--test-name-pattern needs the test file that holds the case/],
    [["tests/alpha.test.cjs", "-t", "alpha one"], {}, /Unknown option -t\./],
    [["tests/alpha.test.cjs", "--only"], {}, /Unknown option --only\./],
    [["tests/alpha.test.cjs", "--test-name-pattern"], {}, /--test-name-pattern needs a pattern/],
    [["tests/alpha.test.cjs", "--test-name-pattern="], {}, /--test-name-pattern needs a non-empty pattern/],
    [["tests/alpha.test.cjs"], { npm_config_test_name_pattern: "true" }, /npm read --test-name-pattern as its own option/],
    [["tests/missing.test.cjs"], {}, /Requested files are not supported committed tests:\n- tests\/missing\.test\.cjs/],
  ];
  for (const [args, env, message] of cases) {
    const { status, stdout, stderr } = run(directory, args, env);
    assert.equal(status, 1, args.join(" "));
    assert.match(stderr, message);
    assert.doesNotMatch(stdout, /Test inventory/);
    assert.deepEqual(ranCases(stdout), []);
  }
});

test("no selection still runs every case in every file", (t) => {
  const directory = fixture(t, focusedSources);
  const { status, stdout, stderr, report } = run(directory);
  assert.equal(status, 0, stderr);
  assert.deepEqual(ranCases(stdout), everyFocusedCase);
  assert.equal(report.selectedFiles, Object.keys(focusedSources).length);
});

test("a selection whose tests all skip fails the run instead of showing green", (t) => {
  const directory = fixture(t, {
    "silently-skipped.test.cjs": `require('node:test')('hidden change', { skip: 'never runs' }, () => { throw Error('must not run'); });`,
  });
  const { status, stderr, report } = run(directory, ["tests/silently-skipped.test.cjs"]);
  assert.equal(status, 1);
  assert.match(stderr, /No test executed: 1 test file\(s\) selected, 1 skipped/);
  assert.equal(report.exitCode, 1);
  assert.equal(report.selectedFiles, 1);
});

test("the same all-skipped selection stays green outside CI", (t) => {
  const directory = fixture(t, {
    "silently-skipped.test.cjs": `require('node:test')('hidden change', { skip: 'never runs' }, () => { throw Error('must not run'); });`,
  });
  const { status, stderr } = run(directory, ["tests/silently-skipped.test.cjs"], { CI: undefined, GITHUB_ACTIONS: undefined });
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stderr, /No test executed/);
});

test("one executed test is enough to keep a partially skipped selection green", (t) => {
  const directory = fixture(t, {
    "silently-skipped.test.cjs": `require('node:test')('hidden change', { skip: 'never runs' }, () => { throw Error('must not run'); });`,
    "healthy.test.cjs": `require('node:test')('ordinary case', () => {});`,
  });
  const { status, stderr } = run(directory, ["tests/silently-skipped.test.cjs", "tests/healthy.test.cjs"]);
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stderr, /No test executed/);
});

test("a standalone TypeScript script that passes proves the shard ran", (t) => {
  const directory = fixture(t, {
    "agent-visibility.test.ts": `console.log('all assertions passed');`,
  });
  const { status, stdout, stderr } = run(directory, ["tests/agent-visibility.test.ts"]);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /all assertions passed/);
  assert.doesNotMatch(stderr, /No test executed/);
});

test("a TypeScript file whose node:test cases all skip still fails the run", (t) => {
  const directory = fixture(t, {
    "all-skipped.test.ts": `import('node:test').then(({ default: test }) => { test('hidden change', { skip: 'never runs' }, () => { throw Error('must not run'); }); });`,
  });
  const { status, stdout, stderr } = run(directory, ["tests/all-skipped.test.ts"]);
  assert.equal(status, 1);
  assert.match(stderr, /No test executed: 1 test file\(s\) selected, 1 skipped/);
  assert.doesNotMatch(stdout, /must not run/);
});

test("a standalone TypeScript script that fails fails the shard", (t) => {
  const directory = fixture(t, {
    "broken.test.ts": `console.error('assertion 2 failed'); process.exit(1);`,
  });
  const { status, stdout } = run(directory, ["tests/broken.test.ts"]);
  assert.equal(status, 1);
  assert.match(stdout, /assertion 2 failed/);
});

test("failed isolated files still publish partial evidence and preserve failure status", (t) => {
  const directory = fixture(t, {
    "action-archive-cache.test.cjs": `require('node:test')('failure fixture', () => { throw Error('fixture failed'); });`,
    "later.test.cjs": `throw Error('should not run after isolated failure');`,
  });
  const { status, stdout, report, summary } = run(directory);
  assert.equal(status, 1);
  assert.match(stdout, /fixture failed/);
  assert.equal(report.exitCode, 1);
  assert.equal(report.selectedFiles, 2);
  assert.equal(report.recordedRuns, 1);
  assert.deepEqual(report.files.map(({ file }) => file), ["tests/action-archive-cache.test.cjs"]);
  assert.match(summary, /Recorded 1\/2/);
});

test("production full-suite uploads timing JSON even after test failure, not on PRs", () => {
  const workflow = yaml.load(readFileSync(path.join(root, ".github/workflows/ci-tests.yml"), "utf8"));
  const steps = workflow.jobs["ci-tests"].steps;
  const shardSteps = workflow.jobs["ci-test"].steps;
  const collect = shardSteps.find(step => step.name === "Collect test durations");
  const upload = steps.find(step => step.name === "Upload test durations");
  assert.deepEqual(workflow.on.push.branches, ["production"]);
  assert.equal(collect.if, "always() && github.event_name == 'push' && steps.push-test.outcome != 'skipped'");
  assert.match(collect.run, /cp test-durations.json "\$RUNNER_TEMP\/ci-shard-upload\/test-durations.json"/);
  assert.ok(shardSteps.indexOf(collect) > shardSteps.findIndex(step => step.id === "push-test"));
  assert.ok(shardSteps.indexOf(collect) < shardSteps.findIndex(step => step.name === "Upload shard result"));
  assert.equal(upload.if, "always() && github.event_name == 'push' && needs.ci-prepare.outputs.run_tests == 'true'");
  assert.equal(upload.uses, "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02");
  assert.equal(upload.with.path, "ci-shard-results/**/test-durations.json");
  assert.equal(upload.with.name, "test-durations");
  assert.ok(steps.indexOf(upload) > steps.findIndex(step => step.name === "Download shard results"));
});

for (const extraFailure of [false, true]) {
  test(`timing reporter retains quarantine semantics with unrelated failure=${extraFailure}`, (t) => {
    const directory = fixture(t, {
      "quarantined.test.cjs": `require('node:test')('known flaky #1', () => { throw Error('known failure'); });`,
      "healthy.test.cjs": `require('node:test')('ordinary case', () => { ${extraFailure ? "throw Error('new failure');" : ""} });`,
    });
    writeFileSync(path.join(directory, "config/quarantined-tests.json"), JSON.stringify({ tests: [{ test: "known flaky #1" }] }));
    const { status, report, stderr } = run(directory);
    assert.equal(status, extraFailure ? 1 : 0, stderr);
    assert.match(stderr, /- known flaky #1 \(unowned \)/);
    assert.doesNotMatch(stderr, /- ordinary case/);
    assert.equal(report.recordedRuns, 2);
    assert.equal(report.exitCode, extraFailure ? 1 : 0);
  });
}

test("passing todo fails the run and names the marker to remove", (t) => {
  const directory = fixture(t, {
    "passing.test.cjs": `require('node:test')('repaired fixture', { todo: 'HTPR-1 known bug' }, () => {});`,
    "healthy.test.cjs": `require('node:test')('ordinary case', () => {});`,
  });
  const { status, stderr, report } = run(directory);
  assert.equal(status, 1, stderr);
  assert.match(stderr, /remove the todo marker: not found in tests repaired fixture\n/);
  assert.equal(report.exitCode, 1);
});

test("known-bug todo that still fails keeps the run green", (t) => {
  const directory = fixture(t, {
    "failing.test.cjs": `require('node:test')('broken fixture', { todo: 'HTPR-1 known bug' }, () => { throw Error('still broken'); });`,
    "healthy.test.cjs": `require('node:test')('ordinary case', () => {});`,
  });
  const { status, stderr } = run(directory);
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stderr, /remove the todo marker:/);
});

test("a real failure keeps its own exit status alongside a passing todo", (t) => {
  const directory = fixture(t, {
    "passing.test.cjs": `require('node:test')('repaired before failure', { todo: 'HTPR-1 known bug' }, () => {});`,
    "typescript.test.ts": "",
  });
  writeFileSync(path.join(directory, "node_modules/tsx/dist/cli.mjs"), "process.exit(7);");
  const { status, stderr } = run(directory);
  assert.equal(status, 7, stderr);
  assert.match(stderr, /remove the todo marker: not found in tests repaired before failure/);
});

test("the todo scan reads known-bug todos only, including indented and CRLF output", async () => {
  const { findPassingTodos } = await import(pathToFileURL(path.join(root, "scripts/todo-passing.mjs")).href);
  assert.deepEqual(findPassingTodos([
    "TAP version 13",
    "ok 1 - bare placeholder # TODO",
    "ok 2 - repaired bug # TODO HTPR-5888 stale known bug",
    "not ok 3 - still broken # TODO HTPR-5888 known bug",
    "ok 4 - skipped # SKIP",
    "ok 5 - skipped todo # TODO # SKIP",
    "ok 6 - ordinary test",
    "# ok 7 - logged text # TODO",
    "    ok 8 - nested bug # TODO HTPR-5888 nested  ",
  ].join("\r\n")), ["repaired bug", "nested bug"]);
  assert.deepEqual(findPassingTodos(""), []);
});

test("shared lanes pack on measured time, not on source length", async () => {
  const { classifySuite, partitionSafeFiles } = await import(pathToFileURL(path.join(root, "scripts/test-lanes.mjs")).href);
  const directory = mkdtempSync(path.join(tmpdir(), "run-tests-lane-work-"));
  try {
    mkdirSync(path.join(directory, "tests"), { recursive: true });
    mkdirSync(path.join(directory, "config"), { recursive: true });
    const bigFast = "x".repeat(100_000);
    const sources = {
      "wide.test.cjs": `require('node:test')('wide', () => {}); // ${bigFast}`,
      ...Object.fromEntries(Array.from({ length: 6 }, (_, index) => [
        `narrow-${index}.test.cjs`, `require('node:test')('narrow ${index}', () => {});`,
      ])),
    };
    for (const [file, source] of Object.entries(sources)) writeFileSync(path.join(directory, "tests", file), source);
    const files = Object.keys(sources).map((file) => `tests/${file}`);
    const minutes = 20 * 60 * 1000;
    const measured = { "tests/wide.test.cjs": 1000, ...Object.fromEntries(files.filter((file) => file !== "tests/wide.test.cjs").map((file) => [file, minutes])) };
    writeFileSync(path.join(directory, "config/test-duration-weights.json"), JSON.stringify({ defaultWorkMs: 280, files: measured }));

    const { safe, weightOf, workOf } = await classifySuite({ root: directory, files });
    assert.equal(safe.length, files.length, "every clean file may share a lane");
    assert.equal(workOf("tests/narrow-0.test.cjs"), minutes, "lane work comes from the measured file times");
    assert.equal(workOf("tests/unmeasured.test.cjs"), 280, "an unmeasured file falls back to the default work");
    assert.equal(weightOf("tests/wide.test.cjs"), sources["wide.test.cjs"].length, "byte weight still measures source length for the batch caps");

    const laneWall = (lanes, work) => lanes.map((lane) => lane.reduce((total, file) => total + work(file), 0));
    const onTime = laneWall(partitionSafeFiles(safe, 2, workOf), workOf);
    const onBytes = laneWall(partitionSafeFiles(safe, 2, weightOf), workOf);
    const average = (walls) => walls.reduce((total, wall) => total + wall, 0) / walls.length;
    assert.ok(Math.max(...onTime) <= average(onTime) * 1.05, `time packed lanes ${onTime} balance`);
    assert.ok(Math.max(...onBytes) > average(onBytes) * 1.9, `byte packed lanes ${onBytes} leave one lane nearly all of it`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("shared lanes are chosen by measured time, so slow sharing files get lanes", (t) => {
  const sources = {
    "env-writer.test.cjs": `process.env.FIXTURE_FLAG = 'set'; require('node:test')('env writer', () => {}); // ${"x".repeat(200_000)}`,
    ...Object.fromEntries(Array.from({ length: 5 }, (_, index) => [
      `clean-${index}.test.cjs`, `require('node:test')('clean ${index}', () => {});`,
    ])),
  };
  const directory = fixture(t, sources);
  const minutes = 20 * 60 * 1000;
  writeFileSync(path.join(directory, "config/test-duration-weights.json"), JSON.stringify({
    defaultWorkMs: 1,
    files: { ...Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`tests/clean-${index}.test.cjs`, minutes])), "tests/env-writer.test.cjs": 1 },
  }));
  const onTime = run(directory, [], { TEST_CONCURRENCY: "4" });
  assert.equal(onTime.status, 0, onTime.stderr);
  assert.match(onTime.stdout, /Shared lanes: 3 for 5 safe files; own-process files: 1 at pool width 1\./);

  rmSync(path.join(directory, "config/test-duration-weights.json"));
  const onBytes = run(directory, [], { TEST_CONCURRENCY: "4" });
  assert.equal(onBytes.status, 0, onBytes.stderr);
  assert.match(onBytes.stdout, /Shared lanes: 1 for 5 safe files; own-process files: 1 at pool width 3\./);
});

test("shared lane sizing counts the concurrent chains inside each lane", (t) => {
  const directory = fixture(t, {
    "env-writer.test.cjs": `process.env.FIXTURE_FLAG = 'set'; require('node:test')('env writer', () => {});`,
    "clean-0.test.cjs": `require('node:test')('clean 0', () => {});`,
    "clean-1.test.cjs": `require('node:test')('clean 1', () => {});`,
  });
  for (const [poolWeight, safeWeight, lanes, poolWidth] of [[494_000, 287_000, 1, 3], [200_000, 700_000, 2, 2]]) {
    writeFileSync(path.join(directory, "config/test-duration-weights.json"), JSON.stringify({
      defaultWorkMs: 1,
      files: {
        "tests/env-writer.test.cjs": poolWeight,
        "tests/clean-0.test.cjs": safeWeight / 2,
        "tests/clean-1.test.cjs": safeWeight / 2,
      },
    }));
    const { status, stdout, stderr } = run(directory, [], { TEST_CONCURRENCY: "4", TEST_LANE_CONCURRENCY: "2" });
    assert.equal(status, 0, stderr);
    assert.ok(stdout.includes(`Shared lanes: ${lanes} for 2 safe files; own-process files: 1 at pool width ${poolWidth}.`), stdout);
  }
});

test("a lane's batch chains run every batch once and stay inside the lane worker budget", async () => {
  const { batchLaneFiles, chainBatches, chainBudgets } = await import(pathToFileURL(path.join(root, "scripts/test-lanes.mjs")).href);
  const work = (file) => Number(file.replace(/\D/g, "")) + 1;
  const files = Array.from({ length: 24 }, (_, index) => `tests/shared-${index}.test.cjs`);
  const batches = batchLaneFiles([...files].reverse(), { maxFiles: 4, maxBytes: Infinity, weightOf: () => 1 });
  assert.equal(batches.length, 6, "the batch caps decide how many processes a lane had before");
  const heaviest = Math.max(...batches.map((batch) => batch.reduce((total, file) => total + work(file), 0)));
  for (const workers of [1, 2, 3]) {
    const chains = chainBatches(batches, workers, work);
    assert.deepEqual(chains.flat(2).sort(), [...files].sort(), `every batch file of a lane runs exactly once at ${workers} workers`);
    assert.equal(chains.length, Math.min(workers, batches.length), "one chain per worker while batches remain");
    const loads = chains.map((chain) => chain.flat().reduce((total, file) => total + work(file), 0));
    assert.ok(Math.max(...loads) - Math.min(...loads) <= heaviest, `chains ${loads} balance within one batch`);
    const budgets = chainBudgets(chains, workers, work);
    assert.equal(budgets.reduce((total, budget) => total + budget, 0), workers, `chain budgets ${budgets} use the lane budget exactly`);
    assert.ok(budgets.every((budget) => budget >= 1), `chain budgets ${budgets} all get a worker`);
    assert.equal(budgets[loads.indexOf(Math.max(...loads))], Math.max(...budgets), "a spare worker goes to the heaviest chain");
  }
  assert.deepEqual(chainBudgets([[["tests/only.test.cjs"]]], 2, work), [2], "a single batch keeps the whole lane budget");
});
