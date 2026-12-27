import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';

const KB = 1024;
const CORE_ROUTES = ['project', 'inbox', 'my-tasks'];
const CHUNK_REFERENCE = /static\/chunks\/[-\w.]+\.js/g;
const SERVER_ONLY_APP_ROUTE_CHUNK = /^static\/chunks\/app\/(?:.+\/)?route(?:-[^/]+)?\.js$/;
const LABELS = {
  rootShellGzipKB: 'Root shell gzip (KB)',
  rootShellRawKB: 'Root shell raw (KB)',
  largestChunkGzipKB: 'Largest chunk gzip (KB)',
  totalClientChunksGzipKB: 'All client chunks gzip (KB)',
  clientChunkCount: 'Client chunk count',
};
const round = value => Number(value.toFixed(2));
const jsOnly = entries => entries.filter(entry => entry.endsWith('.js'));

function jsFiles(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) jsFiles(path, found);
    else if (entry.name.endsWith('.js')) found.push(path);
  }
  return found;
}

function resolveEntries(nextDir, entries) {
  return jsOnly(entries).map(entry => join(nextDir, entry)).filter(existsSync);
}

function coreRouteChunks(nextDir) {
  const references = [];
  for (const route of CORE_ROUTES) {
    const file = join(nextDir, 'server', 'app', route, 'page_client-reference-manifest.js');
    if (!existsSync(file)) continue;
    for (const [reference] of readFileSync(file, 'utf8').matchAll(CHUNK_REFERENCE)) references.push(reference);
  }
  return references;
}

export function isServerOnlyAppRouteChunk(nextDir, filePath) {
  return SERVER_ONLY_APP_ROUTE_CHUNK.test(relative(nextDir, filePath).replaceAll('\\', '/'));
}

export function measureNextBuild(nextDir = '.next') {
  const manifest = JSON.parse(readFileSync(join(nextDir, 'build-manifest.json'), 'utf8'));
  const rootShell = resolveEntries(nextDir, [
    ...(manifest.rootMainFiles ?? []),
    ...(manifest.polyfillFiles ?? []),
  ]);
  const clientChunks = [...new Set([
    ...jsFiles(join(nextDir, 'static', 'chunks')).filter(file => !isServerOnlyAppRouteChunk(nextDir, file)),
    ...resolveEntries(nextDir, manifest.lowPriorityFiles ?? []),
    ...resolveEntries(nextDir, coreRouteChunks(nextDir)),
  ])];
  const gzipped = clientChunks.map(path => gzipSync(readFileSync(path)).length);
  return {
    rootShellGzipKB: round(rootShell.reduce((total, path) => total + gzipSync(readFileSync(path)).length, 0) / KB),
    rootShellRawKB: round(rootShell.reduce((total, path) => total + statSync(path).size, 0) / KB),
    largestChunkGzipKB: round((gzipped.length ? Math.max(...gzipped) : 0) / KB),
    totalClientChunksGzipKB: round(gzipped.reduce((total, bytes) => total + bytes, 0) / KB),
    clientChunkCount: clientChunks.length,
  };
}

export function evaluateBundleBudget(measured, budget = {}) {
  const ceilings = budget.ceilings ?? {};
  const failures = [];
  const rows = Object.keys(ceilings).map(key => {
    const value = measured[key];
    const ceiling = ceilings[key];
    if (!Number.isFinite(value)) throw new Error(`No measurement for ${key}`);
    if (!Number.isFinite(ceiling) || ceiling <= 0) throw new Error(`Ceiling for ${key} must be a positive number`);
    const label = LABELS[key] ?? key;
    if (value > ceiling) failures.push(`${label} ${value} exceeds its ceiling ${ceiling}`);
    return { key, label, measured: value, ceiling, headroom: round(ceiling - value) };
  });
  if (!rows.length) throw new Error('Bundle budget has no ceilings');
  return { ok: failures.length === 0, failures, rows, maxGrowthPercent: budget.maxGrowthPercent ?? 0 };
}

export function formatBudgetTable({ rows, maxGrowthPercent }) {
  return [
    `Startup bundle budget (measured against the ceiling, ${maxGrowthPercent}% headroom target before it moves)`,
    '',
    '| Metric | Measured | Ceiling | Headroom |',
    '| --- | ---: | ---: | ---: |',
    ...rows.map(row => `| ${row.label} | ${row.measured} | ${row.ceiling} | ${row.headroom} |`),
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({
    options: {
      next: { type: 'string', default: '.next' },
      budget: { type: 'string', default: 'config/bundle-budget.json' },
      'print-json': { type: 'boolean', default: false },
    },
  });
  const measured = measureNextBuild(values.next);
  const result = evaluateBundleBudget(measured, JSON.parse(readFileSync(values.budget, 'utf8')));
  console.log(formatBudgetTable(result));
  if (values['print-json']) console.log(JSON.stringify({ measured, ...result }, null, 2));
  if (!result.ok) {
    for (const failure of result.failures) console.error(failure);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
