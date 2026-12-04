import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
const metrics = ['contentMs', 'jsTransferKB', 'jsDecodedKB', 'scriptCount', 'longTaskMs'];
const surfaces = ['board', 'inbox', 'my-tasks', 'task-from-board'];
const DEFAULT_LIMITS = { maxJsGrowthPercent: 3, maxContentMsGrowthPercent: 15, minContentMsDelta: 25 };
const growthPercent = (before, after) => (before > 0 ? (after - before) / before * 100 : after > 0 ? Infinity : 0);
export function computeStats(values) {
  if (!values?.length || values.some(v => !Number.isFinite(v) || v < 0)) throw new Error('Non-negative finite samples required');
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return { median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2, p90: sorted[Math.ceil(sorted.length * 0.9) - 1] };
}
export function summarizeSamples(samples) {
  if (!samples?.length) throw new Error('Samples required');
  return Object.fromEntries([...new Set(samples.map(s => `${s.profile}/${s.surface}`))].sort().map(key => {
    const group = samples.filter(s => `${s.profile}/${s.surface}` === key);
    const top = (field, metric) => {
      const entries = group.flatMap(s => s[field]).sort((a, b) => a[metric] - b[metric]);
      const unique = [...new Map(entries.map(v => [v.path, v])).values()];
      return unique.sort((a, b) => b[metric] - a[metric]).slice(0, 8);
    };
    return [key, { sampleCount: group.length, ...Object.fromEntries(metrics.map(m => [m, computeStats(group.map(s => s[m]))])),
      largestJsChunks: top('largestJsChunks', 'decodedKB'), slowestApiRequests: top('slowestApiRequests', 'durationMs'),
      duplicateApiPaths: Object.fromEntries([...new Set(group.flatMap(s => Object.keys(s.duplicateApiPaths)))].sort().map(path => [path, Math.max(...group.map(s => s.duplicateApiPaths[path] || 0))])) }];
  }));
}
export function formatComparisonMarkdown(base, candidate) {
  const expected = report => (report?.profile === 'both' ? ['desktop', 'mobile'] : [report?.profile]).flatMap(p => surfaces.map(s => `${p}/${s}`));
  for (const report of [base, candidate]) {
    if (report?.schemaVersion !== 1 || !['desktop', 'mobile', 'both'].includes(report.profile) || !Number.isInteger(report.samples) || report.samples < 1) throw new Error('Complete benchmark inputs required');
    if (Object.keys(report.results ?? {}).sort().join() !== expected(report).sort().join()) throw new Error('Missing benchmark surfaces');
    for (const result of Object.values(report.results)) {
      if (result.sampleCount !== report.samples) throw new Error('Missing samples');
      for (const metric of metrics) for (const stat of ['median', 'p90']) computeStats([result[metric]?.[stat]]);
    }
  }
  if (base.profile !== candidate.profile || base.samples !== candidate.samples) throw new Error('Benchmark profiles and sample counts must match');
  const cpu = report => report.environment?.cpu ?? 'unknown CPU', sameCpu = Boolean(base.environment?.cpu) && base.environment.cpu === candidate.environment?.cpu;
  const hardware = report => `${cpu(report)} / ${report.environment?.cores ?? '?'} cores`;
  const rows = ['# No-cache speed comparison', '', `Before: ${base.revision ?? 'base'} · After: ${candidate.revision ?? 'candidate'}`,
    `CPU before: ${hardware(base)} · after: ${hardware(candidate)}.`,
    ...(sameCpu ? [] : [`> **Warning: CPU mismatch.** Before ran on ${cpu(base)}, after on ${cpu(candidate)}. Timing deltas are not comparable; only sizes and counts are.`]),
    'Resources and long tasks cover navigation/click through content ready + 1 second. Task clicks follow an idle board.', '',
    '| Profile / surface | Metric | Before | After | Delta |', '| --- | --- | ---: | ---: | ---: |'];
  for (const key of expected(base)) for (const metric of metrics) for (const stat of metric === 'contentMs' ? ['median', 'p90'] : ['median']) {
    const before = base.results[key][metric][stat], after = candidate.results[key][metric][stat], delta = after - before;
    rows.push(`| ${key} | ${metric} ${stat} | ${before.toFixed(2)} | ${after.toFixed(2)} | ${delta >= 0 ? '+' : ''}${delta.toFixed(2)} (${before ? `${(delta / before * 100).toFixed(1)}%` : 'n/a'}) |`);
  }
  return rows.join('\n') + '\n';
}
export function evaluateSpeedRegressions(base, candidate, limits = {}) {
  const bounds = { ...DEFAULT_LIMITS, ...limits };
  const failures = [];
  const keys = Object.keys(candidate?.results ?? {});
  if (!keys.length) throw new Error('Benchmark candidate has no results');
  const sameCpu = Boolean(base?.environment?.cpu) && base.environment.cpu === candidate.environment?.cpu;
  for (const key of keys) {
    const before = base?.results?.[key], after = candidate.results[key];
    if (!before || !after) continue;
    for (const metric of ['jsTransferKB', 'jsDecodedKB']) {
      const growth = growthPercent(before[metric].median, after[metric].median);
      if (growth > bounds.maxJsGrowthPercent) failures.push(`${key} ${metric} median grew ${growth.toFixed(1)}% (${before[metric].median} to ${after[metric].median}), over the ${bounds.maxJsGrowthPercent}% ceiling`);
    }
    const slower = growthPercent(before.contentMs.median, after.contentMs.median);
    const delta = after.contentMs.median - before.contentMs.median;
    if (sameCpu && slower > bounds.maxContentMsGrowthPercent && delta > bounds.minContentMsDelta) {
      failures.push(`${key} contentMs median regressed ${slower.toFixed(1)}% (+${delta.toFixed(2)} ms), over the ${bounds.maxContentMsGrowthPercent}% and ${bounds.minContentMsDelta} ms ceilings`);
    }
    for (const [path, count] of Object.entries(after.duplicateApiPaths ?? {})) {
      const was = before.duplicateApiPaths?.[path] ?? 0;
      if (count > was) failures.push(`${key} requests ${path} ${count} times per load, up from ${was}`);
    }
  }
  return { ok: failures.length === 0, failures };
}
async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' }, compare: { type: 'string' }, enforce: { type: 'boolean', default: false } } });
  if (!values.out || !values.compare) throw new Error('--out <candidate.json> and --compare <base.json> are required');
  const base = JSON.parse(await readFile(values.compare, 'utf8')), candidate = JSON.parse(await readFile(values.out, 'utf8'));
  console.log(formatComparisonMarkdown(base, candidate));
  const { ok, failures } = evaluateSpeedRegressions(base, candidate);
  if (!ok) console.error([`Speed regression gate: ${failures.length} failure(s)`, ...failures].join('\n'));
  if (values.enforce && !ok) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
