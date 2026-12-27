const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const budgetHelpers = import('../scripts/speed/check-bundle-budget.mjs');
const reportHelpers = import('../scripts/speed/bench-ci-report.mjs');

function nextBuild() {
  const root = mkdtempSync(join(tmpdir(), 'bundle-budget-'));
  mkdirSync(join(root, 'static', 'chunks'), { recursive: true });
  writeFileSync(join(root, 'static', 'chunks', 'main.js'), 'm'.repeat(4096));
  writeFileSync(join(root, 'static', 'chunks', 'polyfill.js'), 'p'.repeat(1024));
  writeFileSync(join(root, 'static', 'chunks', 'feature.js'), 'f'.repeat(8192));
  writeFileSync(join(root, 'static', '_buildManifest.js'), 'b'.repeat(256));
  writeFileSync(join(root, 'build-manifest.json'), JSON.stringify({
    rootMainFiles: ['static/chunks/main.js'],
    polyfillFiles: ['static/chunks/polyfill.js'],
    lowPriorityFiles: ['static/_buildManifest.js'],
  }));
  return root;
}

const budget = ceilings => ({ maxGrowthPercent: 5, ceilings: {
  rootShellGzipKB: 100, rootShellRawKB: 100, largestChunkGzipKB: 100,
  totalClientChunksGzipKB: 100, clientChunkCount: 10, ...ceilings,
} });

const surface = (overrides) => ({
  contentMs: { median: 100, p90: 120 },
  jsTransferKB: { median: 200, p90: 200 },
  jsDecodedKB: { median: 800, p90: 800 },
  duplicateApiPaths: {},
  ...overrides,
});
const report = (overrides = {}, cpu = 'AMD EPYC 7763') => ({
  environment: { cpu, cores: 4 },
  results: Object.fromEntries(['desktop/board', 'mobile/inbox'].map(key => [key, surface(overrides)])),
});

test('measures the root shell and every client chunk of a Next build', async () => {
  const { measureNextBuild } = await budgetHelpers;
  const measured = measureNextBuild(nextBuild());
  assert.equal(measured.rootShellRawKB, 5);
  assert.equal(measured.clientChunkCount, 4);
  assert.ok(measured.rootShellGzipKB > 0 && measured.rootShellGzipKB < measured.rootShellRawKB);
  assert.ok(measured.largestChunkGzipKB <= measured.totalClientChunksGzipKB);
  assert.ok(measured.totalClientChunksGzipKB >= measured.rootShellGzipKB);
});

test('excludes server-only App Router route handler stubs while keeping real page chunks', async () => {
  const { measureNextBuild, isServerOnlyAppRouteChunk } = await budgetHelpers;
  const root = nextBuild();
  mkdirSync(join(root, 'static', 'chunks', 'app', 'api', 'notifications'), { recursive: true });
  mkdirSync(join(root, 'static', 'chunks', 'app', 'mcp'), { recursive: true });
  mkdirSync(join(root, 'static', 'chunks', 'app', 'project'), { recursive: true });
  mkdirSync(join(root, 'static', 'chunks', 'pages'), { recursive: true });
  const apiStub = join(root, 'static', 'chunks', 'app', 'api', 'notifications', 'route-a1b2c3.js');
  const mcpStub = join(root, 'static', 'chunks', 'app', 'mcp', 'route-d4e5f6.js');
  const appPage = join(root, 'static', 'chunks', 'app', 'project', 'page-111111.js');
  const pagesRoute = join(root, 'static', 'chunks', 'pages', 'route-222222.js');
  writeFileSync(apiStub, 'a'.repeat(512));
  writeFileSync(mcpStub, 'b'.repeat(512));
  writeFileSync(appPage, 'c'.repeat(2048));
  writeFileSync(pagesRoute, 'd'.repeat(2048));
  assert.equal(isServerOnlyAppRouteChunk(root, apiStub), true);
  assert.equal(isServerOnlyAppRouteChunk(root, mcpStub), true);
  assert.equal(isServerOnlyAppRouteChunk(root, appPage), false);
  assert.equal(isServerOnlyAppRouteChunk(root, pagesRoute), false);
  const measured = measureNextBuild(root);
  assert.equal(measured.clientChunkCount, 6);
});

test('passes a build that sits inside every ceiling', async () => {
  const { measureNextBuild, evaluateBundleBudget } = await budgetHelpers;
  const result = evaluateBundleBudget(measureNextBuild(nextBuild()), budget());
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
  assert.equal(result.rows.length, 5);
  assert.equal(result.rows.find(row => row.key === 'rootShellRawKB').headroom, 95);
  assert.equal(result.maxGrowthPercent, 5);
});

test('fails a build that passes a ceiling and names the measurement', async () => {
  const { measureNextBuild, evaluateBundleBudget } = await budgetHelpers;
  const result = evaluateBundleBudget(measureNextBuild(nextBuild()), budget({ rootShellRawKB: 4, clientChunkCount: 2 }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures, [
    'Root shell raw (KB) 5 exceeds its ceiling 4',
    'Client chunk count 4 exceeds its ceiling 2',
  ]);
  assert.equal(result.rows.find(row => row.key === 'clientChunkCount').headroom, -2);
  assert.throws(() => evaluateBundleBudget({}, { ceilings: { rootShellRawKB: 4 } }), /No measurement for rootShellRawKB/);
});

test('passes a candidate that shrinks scripts and speeds content up', async () => {
  const { evaluateSpeedRegressions } = await reportHelpers;
  const result = evaluateSpeedRegressions(report(), report({ jsTransferKB: { median: 180, p90: 180 }, jsDecodedKB: { median: 700, p90: 700 }, contentMs: { median: 90, p90: 110 } }));
  assert.deepEqual(result, { ok: true, failures: [] });
});

test('fails a JavaScript size growth over three percent', async () => {
  const { evaluateSpeedRegressions } = await reportHelpers;
  const atCeiling = evaluateSpeedRegressions(report(), report({ jsTransferKB: { median: 206, p90: 206 } }));
  assert.equal(atCeiling.ok, true);
  const overCeiling = evaluateSpeedRegressions(report(), report({ jsDecodedKB: { median: 825, p90: 825 } }));
  assert.equal(overCeiling.ok, false);
  assert.equal(overCeiling.failures.length, 2);
  assert.match(overCeiling.failures[0], /desktop\/board jsDecodedKB median grew 3\.1% \(800 to 825\), over the 3% ceiling/);
  assert.match(overCeiling.failures[1], /^mobile\/inbox jsDecodedKB/);
});

test('fails a slow content render only when the CPU matches and both ceilings are passed', async () => {
  const { evaluateSpeedRegressions } = await reportHelpers;
  const underDelta = evaluateSpeedRegressions(report(), report({ contentMs: { median: 120, p90: 120 } }));
  assert.equal(underDelta.ok, true);
  const regressed = evaluateSpeedRegressions(report(), report({ contentMs: { median: 130, p90: 130 } }));
  assert.equal(regressed.ok, false);
  assert.match(regressed.failures[0], /desktop\/board contentMs median regressed 30\.0% \(\+30\.00 ms\), over the 15% and 25 ms ceilings/);
  const mismatched = evaluateSpeedRegressions(report(), report({ contentMs: { median: 900, p90: 900 } }, 'AMD EPYC 9V45'));
  assert.deepEqual(mismatched, { ok: true, failures: [] });
});

test('fails a new or repeated duplicate API request path', async () => {
  const { evaluateSpeedRegressions } = await reportHelpers;
  const introduced = evaluateSpeedRegressions(report(), report({ duplicateApiPaths: { '/api/projects/boardTasks': 2 } }));
  assert.equal(introduced.ok, false);
  assert.match(introduced.failures[0], /desktop\/board requests \/api\/projects\/boardTasks 2 times per load, up from 0/);
  const repeated = evaluateSpeedRegressions(report({ duplicateApiPaths: { '/api/tasks': 2 } }), report({ duplicateApiPaths: { '/api/tasks': 3 } }));
  assert.equal(repeated.ok, false);
  assert.match(repeated.failures[0], /requests \/api\/tasks 3 times per load, up from 2/);
  const unchanged = evaluateSpeedRegressions(report({ duplicateApiPaths: { '/api/tasks': 2 } }), report({ duplicateApiPaths: { '/api/tasks': 2 } }));
  assert.deepEqual(unchanged, { ok: true, failures: [] });
});
