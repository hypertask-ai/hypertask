const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const helpers = import('../scripts/speed/bench-ci.mjs');
const metrics = ['contentMs', 'jsTransferKB', 'jsDecodedKB', 'scriptCount', 'longTaskMs'];
const sample = (surface, value) => ({ profile: 'desktop', surface, ...Object.fromEntries(metrics.map(m => [m, value])), largestJsChunks: [{ path: '/large.js', decodedKB: value }], slowestApiRequests: [{ path: '/api/tasks', durationMs: value }], duplicateApiPaths: { '/api/tasks': 2 } });
const samples = value => ['board', 'inbox', 'my-tasks', 'task-from-board'].flatMap(s => [sample(s, value), sample(s, value + 20)]);
const report = async value => ({ schemaVersion: 1, samples: 2, profile: 'desktop', results: (await helpers).summarizeSamples(samples(value)) });
test('stats calculate median and nearest-rank p90 without mutating samples', async () => {
  const { computeStats } = await helpers, values = [50, 10, 30, 20, 40];
  assert.deepEqual(computeStats(values), { median: 30, p90: 50 });
  assert.deepEqual(values, [50, 10, 30, 20, 40]);
  assert.deepEqual(computeStats([10, 20]), { median: 15, p90: 20 });
  assert.deepEqual(computeStats([0]), { median: 0, p90: 0 });
  for (const value of [[], [NaN], [-1], [undefined]]) assert.throws(() => computeStats(value));
});
test('summaries isolate profiles, aggregate metrics, retain largest chunks and API duplicates', async () => {
  const { summarizeSamples } = await helpers;
  const summary = summarizeSamples([...samples(100), { ...sample('board', 500), profile: 'mobile' }]);
  assert.equal(Object.keys(summary).length, 5);
  assert.deepEqual(summary['desktop/board'].contentMs, { median: 110, p90: 120 });
  for (const metric of metrics) assert.equal(summary['mobile/board'][metric].median, 500);
  assert.deepEqual(summary['desktop/board'].largestJsChunks, [{ path: '/large.js', decodedKB: 120 }]);
  assert.deepEqual(summary['desktop/board'].slowestApiRequests, [{ path: '/api/tasks', durationMs: 120 }]);
  assert.deepEqual(summary['desktop/board'].duplicateApiPaths, { '/api/tasks': 2 });
  const many = sample('board', 1);
  many.largestJsChunks = Array.from({ length: 12 }, (_, i) => ({ path: `/${i}.js`, decodedKB: i }));
  assert.deepEqual(summarizeSamples([many])['desktop/board'].largestJsChunks.map(c => c.decodedKB), [11, 10, 9, 8, 7, 6, 5, 4]);
  assert.throws(() => summarizeSamples([]));
});
test('comparison exposes a seeded regression, not a mismatched or missing result', async () => {
  const { formatComparisonMarkdown } = await helpers, before = await report(100), after = await report(200);
  const markdown = formatComparisonMarkdown(before, after);
  assert.match(markdown, /desktop\/board \| contentMs median \| 110\.00 \| 210\.00 \| \+100\.00 \(90\.9%\)/);
  assert.match(markdown, /contentMs p90 \| 120\.00 \| 220\.00/);
  assert.match(formatComparisonMarkdown(after, before), /-100\.00 \(-47\.6%\)/);
  assert.throws(() => formatComparisonMarkdown(undefined, after));
  assert.throws(() => formatComparisonMarkdown(before, { ...after, profile: 'both' }));
  assert.throws(() => formatComparisonMarkdown(before, { ...after, samples: 3 }));
  const missing = structuredClone(after);
  delete missing.results['desktop/inbox'];
  assert.throws(() => formatComparisonMarkdown(before, missing));
  const invalid = structuredClone(after);
  delete invalid.results['desktop/board'].jsDecodedKB;
  assert.throws(() => formatComparisonMarkdown(before, invalid));
  const cpuWarning = /Warning: CPU mismatch/;
  const on = (report, cpu) => ({ ...report, environment: { cpu, cores: 4 } });
  assert.doesNotMatch(formatComparisonMarkdown(on(before, 'AMD EPYC 7763'), on(after, 'AMD EPYC 7763')), cpuWarning);
  const mismatched = formatComparisonMarkdown(on(before, 'AMD EPYC 9V45'), on(after, 'AMD EPYC 7763'));
  assert.match(mismatched, /CPU before: AMD EPYC 9V45 \/ 4 cores · after: AMD EPYC 7763 \/ 4 cores/);
  assert.match(mismatched, /Warning: CPU mismatch.*AMD EPYC 9V45.*AMD EPYC 7763/);
  assert.match(formatComparisonMarkdown(before, after), cpuWarning);
  for (const script of ['bench-ci', 'bench-ci-report']) {
    const cli = spawnSync(process.execPath, [`scripts/speed/${script}.mjs`, '--compare', 'missing.json'], { encoding: 'utf8' });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /--out/);
  }
});
test('workflow is manual-only on free hosted runners with bounded jobs', () => {
  const workflow = readFileSync('.github/workflows/speed-bench.yml', 'utf8');
  const triggers = workflow.split('\non:\n')[1]?.split('\npermissions:')[0];
  assert.ok(triggers);
  assert.deepEqual([...triggers.matchAll(/^  (\w+):/gm)].map(m => m[1]), ['workflow_dispatch']);
  const runners = [...workflow.matchAll(/runs-on: (.+)/g)].map(m => m[1]);
  assert.deepEqual(runners, ['ubuntu-latest', 'ubuntu-latest']);
  const timeouts = [...workflow.matchAll(/timeout-minutes: (\d+)/g)].map(m => Number(m[1]));
  assert.equal(timeouts.length, runners.length);
  assert.ok(timeouts.every(n => n > 0 && n <= 20));
});
test('workflow builds in parallel, then measures base and candidate on one machine with optional switches on', () => {
  const workflow = readFileSync('.github/workflows/speed-bench.yml', 'utf8');
  const lines = workflow.split('\n');
  const flagInputStart = lines.findIndex(line => line === '      all_flags_on:');
  assert.ok(flagInputStart > 0);
  const flagInputBlock = lines.slice(flagInputStart, flagInputStart + 6).map(line => line.trim());
  assert.ok(flagInputBlock.includes('type: boolean'));
  assert.ok(flagInputBlock.includes('default: false'));
  const jobs = workflow.split('\njobs:\n')[1];
  assert.deepEqual([...jobs.matchAll(/^  (\w+):/gm)].map(m => m[1]), ['build', 'measure']);
  const measure = jobs.split('\n  measure:\n')[1];
  const measureLines = measure.split('\n').map(line => line.trim());
  assert.ok(measureLines.includes('needs: build'));
  assert.equal(measureLines.some(line => line.startsWith('strategy:') || line.startsWith('matrix:')), false);
  const timeout = Number(/timeout-minutes: (\d+)/.exec(measure)?.[1]);
  assert.ok(timeout > 0 && timeout <= 20);
  assert.ok(measureLines.some(line => line.includes("ALL_FLAGS_ON: '${{ inputs.all_flags_on }}'")));
  assert.deepEqual(measureLines.filter(line => line.includes('seed-browser-smoke.mjs')), [
    'node scripts/seed-browser-smoke.mjs --qa-journeys',
    'if [ "$ALL_FLAGS_ON" = true ]; then node scripts/seed-browser-smoke.mjs --all-flags-on; fi',
  ]);
  const baseIdx = measureLines.indexOf('if [ "$COMPARE_BASE" = true ]; then measure base; fi');
  const candIdx = measureLines.indexOf('measure candidate');
  assert.ok(baseIdx > 0 && candIdx === baseIdx + 1);
});
