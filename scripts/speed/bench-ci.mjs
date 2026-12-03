import { readFile, writeFile } from 'node:fs/promises';
import { cpus, arch, platform } from 'node:os';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { summarizeSamples, formatComparisonMarkdown } from './bench-ci-report.mjs';
export { computeStats, summarizeSamples, formatComparisonMarkdown } from './bench-ci-report.mjs';
const surfaces = ['board', 'inbox', 'my-tasks', 'task-from-board'];
async function measure(browser, options, profile, surface) {
  const context = await browser.newContext({ storageState: options.state, serviceWorkers: 'block', viewport: profile === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 1000 }, isMobile: profile === 'mobile', hasTouch: profile === 'mobile' });
  try {
    await context.addInitScript(() => {
      performance.setResourceTimingBufferSize(10000);
      window.__benchLongTasks = [];
      new PerformanceObserver(list => window.__benchLongTasks.push(...list.getEntries().map(e => ({ startTime: e.startTime, duration: e.duration })))).observe({ type: 'longtask', buffered: true });
    });
    const page = await context.newPage(), session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setCacheDisabled', { cacheDisabled: true });
    page.setDefaultTimeout(30000);
    const card = page.locator('[id^="task-"] a[href^="/detail/project-"]:visible').first();
    let startedAt = 0;
    if (surface === 'task-from-board') {
      await page.goto(new URL(options['board-path'], options['base-url']).href, { waitUntil: 'commit' });
      await card.waitFor();
      await page.waitForLoadState('networkidle');
      startedAt = await page.evaluate(() => { performance.clearResourceTimings(); window.__benchLongTasks = []; return performance.timeOrigin + performance.now(); });
      await card.click();
      await page.locator('#title-input:visible, #title-input-modal:visible, [data-testid="task-detail-title"]:visible').first().waitFor();
    } else {
      const path = surface === 'board' ? options['board-path'] : `/${surface}`;
      await page.goto(new URL(path, options['base-url']).href, { waitUntil: 'commit' });
      const target = surface === 'board' ? card : page.locator(surface === 'inbox' ? '[data-testid="inbox-list"]:visible, .fixed.opacity-100 div:text-is("INBOX ZERO"):visible' : '[data-testid="my-tasks-list"] .table-view-header:visible').first();
      await target.waitFor();
    }
    const contentMs = await page.evaluate(start => performance.now() + (start ? performance.timeOrigin - start : 0), startedAt);
    await page.waitForTimeout(1000);
    const data = await page.evaluate(startedAt => {
      const start = Math.max(0, startedAt - performance.timeOrigin);
      return { resources: performance.getEntriesByType('resource').filter(e => e.startTime >= start).map(e => ({ path: new URL(e.name).pathname, type: e.initiatorType, transfer: e.transferSize || e.encodedBodySize, decoded: e.decodedBodySize, durationMs: e.duration })), longTaskMs: window.__benchLongTasks.filter(e => e.startTime >= start).reduce((sum, e) => sum + e.duration, 0) };
    }, startedAt);
    const scripts = data.resources.filter(e => e.type === 'script' || /\.m?js$/.test(e.path)), api = data.resources.filter(e => e.path.startsWith('/api/'));
    const counts = {};
    for (const request of api) counts[request.path] = (counts[request.path] || 0) + 1;
    return { profile, surface, contentMs, jsTransferKB: scripts.reduce((n, e) => n + e.transfer, 0) / 1024, jsDecodedKB: scripts.reduce((n, e) => n + e.decoded, 0) / 1024, scriptCount: scripts.length, longTaskMs: data.longTaskMs,
      largestJsChunks: scripts.map(e => ({ path: e.path, transferKB: e.transfer / 1024, decodedKB: e.decoded / 1024 })).sort((a, b) => b.decodedKB - a.decodedKB).slice(0, 8),
      slowestApiRequests: api.map(({ path, durationMs }) => ({ path, durationMs })).sort((a, b) => b.durationMs - a.durationMs).slice(0, 8), duplicateApiPaths: Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 1)) };
  } finally { await context.close(); }
}
async function main() {
  const { values: options } = parseArgs({ options: Object.fromEntries(['base-url', 'state', 'board-path', 'samples', 'profile', 'out', 'compare'].map(key => [key, { type: 'string' }])) });
  if (!options.out) throw new Error('--out <json> is required (the candidate JSON for --compare)');
  if (options.compare) {
    console.log(formatComparisonMarkdown(JSON.parse(await readFile(options.compare, 'utf8')), JSON.parse(await readFile(options.out, 'utf8'))));
    return;
  }
  options['base-url'] ??= process.env.BASE_URL ?? 'http://127.0.0.1:3100';
  options.state ??= 'e2e/smoke/.state/smoke-state.json';
  options.samples = Number(options.samples ?? 5);
  options.profile ??= 'both';
  if (!Number.isInteger(options.samples) || options.samples < 1 || options.samples > 20 || !['desktop', 'mobile', 'both'].includes(options.profile)) throw new Error('Use 1–20 samples and desktop, mobile or both');
  const state = JSON.parse(await readFile(options.state, 'utf8'));
  if (!state.cookies?.length) throw new Error('Seeded authenticated storage state required');
  if (!options['board-path']) {
    const fixture = JSON.parse(await readFile(resolve(dirname(options.state), 'card-fixture.json'), 'utf8'));
    options['board-path'] = fixture.boardPath ?? `/project?id=${/^\/detail\/project-(\d+)\//.exec(fixture.detailPath)?.[1]}&surface=board`;
  }
  if (!/^\/project\?id=\d+/.test(options['board-path'])) throw new Error('Seeded --board-path required');
  const { chromium } = await import('playwright');
  const browser = await chromium.launch(), samples = [];
  try {
    for (const profile of options.profile === 'both' ? ['desktop', 'mobile'] : [options.profile]) for (const surface of surfaces) for (let i = 0; i < options.samples; i++) samples.push(await measure(browser, options, profile, surface));
  } finally { await browser.close(); }
  await writeFile(options.out, JSON.stringify({ schemaVersion: 1, revision: process.env.BENCH_REVISION, environment: { platform: platform(), arch: arch(), cpu: cpus()[0]?.model, cores: cpus().length, node: process.version, browser: browser.version() }, samples: options.samples, profile: options.profile, results: summarizeSamples(samples), rawSamples: samples }, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
