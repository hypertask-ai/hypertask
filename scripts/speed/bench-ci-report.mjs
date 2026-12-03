import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
const metrics = ['contentMs', 'jsTransferKB', 'jsDecodedKB', 'scriptCount', 'longTaskMs'];
const surfaces = ['board', 'inbox', 'my-tasks', 'task-from-board'];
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
async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' }, compare: { type: 'string' } } });
  if (!values.out || !values.compare) throw new Error('--out <candidate.json> and --compare <base.json> are required');
  console.log(formatComparisonMarkdown(JSON.parse(await readFile(values.compare, 'utf8')), JSON.parse(await readFile(values.out, 'utf8'))));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
