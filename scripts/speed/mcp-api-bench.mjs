import { readFile, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
const ENDPOINTS = ['projects', 'tasks-project', 'tasks-by-id', 'tasks-mine', 'comments', 'mcp-tools'];
const TIMING_FIELDS = ['dbQueryMs', 'dbQueries', 'dbMaxMs', 'authDbMs'];
const WARMUP_SECONDS = 2;
const VOLATILE = new Set(['createdAt', 'updatedAt', 'sectionChangedAt', 'lastUsedAt', 'lastActiveAt', 'expiresAt', 'timestamp']);
const median = values => { const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };
const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
const authHeaders = token => token ? { Authorization: `Bearer ${token}` } : {};
export function assertLoopbackUrl(value) { let url; try { url = new URL(value); } catch { throw new Error('Invalid URL'); } if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password) throw new Error(`Refused non-loopback URL: ${value}`); return url; }
export function computePercentiles(values) { if (!values?.length || values.some(value => !Number.isFinite(value) || value < 0)) throw new Error('Non-negative finite samples required'); const sorted = [...values].sort((a, b) => a - b), rank = q => sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)]; return { p50: rank(0.5), p95: rank(0.95), p99: rank(0.99) }; }
export function parseServerTiming(header) {
  const phases = { auth: 'authMs', auth_db: 'authDbMs', ratelimit: 'rateMs', handler: 'handlerMs', total: 'totalMs' }, out = {};
  for (const part of String(header ?? '').split(',')) {
    const [rawName, ...attrs] = part.trim().split(';'), name = rawName?.trim();
    if (!name) continue;
    const attr = key => {
      const prefix = `${key}=`;
      const hit = attrs.map(item => item.trim()).find(item => item.startsWith(prefix));
      return hit ? hit.slice(prefix.length).replace(/^"|"$/g, '') : undefined;
    };
    const dur = attr('dur'), desc = attr('desc');
    if (name === 'db_q') { if (dur !== undefined) out.dbQueryMs = Number(dur); if (desc !== undefined) out.dbQueries = Number(desc); }
    else if (name === 'db_max' && dur !== undefined) out.dbMaxMs = Number(dur);
    else if (phases[name] && dur !== undefined) out[phases[name]] = Number(dur);
  }
  return out;
}
export function canonicalizeBody(value) { if (Array.isArray(value)) return value.map(canonicalizeBody); return value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, VOLATILE.has(key) ? '<ts>' : canonicalizeBody(value[key])])) : value; }
export function diffContractSnapshots(baseSnap, candSnap) {
  const diffs = [], before = baseSnap ?? {}, after = candSnap ?? {};
  for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const left = before[key], right = after[key];
    if (!left || !right) { diffs.push(`${key}: missing on ${left ? 'candidate' : 'base'}`); continue; }
    if (left.status !== right.status) diffs.push(`${key}: status ${left.status} != ${right.status}`);
    for (const header of ['content-type', 'cache-control']) if ((left.headers?.[header] ?? null) !== (right.headers?.[header] ?? null)) diffs.push(`${key}: header ${header} ${left.headers?.[header] ?? null} != ${right.headers?.[header] ?? null}`);
    if (JSON.stringify(canonicalizeBody(left.body)) !== JSON.stringify(canonicalizeBody(right.body))) diffs.push(`${key}: body changed`);
  }
  return diffs;
}
function endpointNames(report) {
  if (!Array.isArray(report?.runs) || !report.runs.length) throw new Error('Benchmark runs required');
  const names = Object.keys(report.runs[0]?.endpoints ?? {}).sort();
  if (!names.length) throw new Error('Benchmark endpoints required');
  for (const run of report.runs) if (Object.keys(run.endpoints ?? {}).sort().join('|') !== names.join('|')) throw new Error('Endpoint set differs between runs');
  return names;
}
export function evaluateComparison(baseReport, candReport) {
  for (const key of ['rps', 'durationSeconds', 'runs']) if (baseReport?.config?.[key] !== candReport?.config?.[key]) throw new Error(`Config mismatch: ${key}`);
  const baseNames = endpointNames(baseReport), candNames = endpointNames(candReport);
  if (baseNames.join('|') !== candNames.join('|')) throw new Error('Endpoint sets differ');
  const errorFailures = [], regressions = [], values = (report, name, field) => report.runs.map(run => run.endpoints[name][field]), total = (report, name, field) => values(report, name, field).reduce((sum, value) => sum + value, 0), timing = (report, name, field) => median(report.runs.map(run => run.endpoints[name].serverTiming?.[field] ?? 0)), spread = p99s => Math.abs(Math.max(...p99s) - Math.min(...p99s)) / Math.max(1, Math.min(...p99s)) * 100;
  for (const name of baseNames) for (const [label, report] of [['base', baseReport], ['candidate', candReport]]) for (const [index, run] of report.runs.entries()) {
    const endpoint = run.endpoints?.[name];
    if (!endpoint) { errorFailures.push(`${label} ${name} run ${index + 1}: missing endpoint`); continue; }
    if (endpoint.errors !== 0) errorFailures.push(`${label} ${name} run ${index + 1}: ${endpoint.errors} errors`);
    if (!(endpoint.workCount > 0)) errorFailures.push(`${label} ${name} run ${index + 1}: workCount ${endpoint.workCount ?? 0}`);
  }
  const contractDiffs = diffContractSnapshots(baseReport.contract, candReport.contract);
  const rows = ['| Endpoint | Before p50/p95/p99 ms | After p50/p95/p99 ms | Delta % | Noise % | Server-Timing db_q ms/q · auth_db ms | Errors | Work | Contract |', '| --- | --- | --- | ---: | ---: | --- | ---: | ---: | --- |'];
  for (const name of baseNames) {
    const baseP99 = values(baseReport, name, 'p99Ms'), candP99 = values(candReport, name, 'p99Ms'), baseMedian = median(baseP99), candMedian = median(candP99), noise = Math.max(spread(baseP99), spread(candP99)), delta = (candMedian - baseMedian) / Math.max(1, baseMedian) * 100;
    if (delta > 5 && delta > noise) regressions.push(`${name} p99 regressed ${delta.toFixed(1)}%, above 5% and the ${noise.toFixed(1)}% noise floor`);
    const triple = report => ['p50Ms', 'p95Ms', 'p99Ms'].map(field => median(values(report, name, field)).toFixed(1)).join('/'), dbQ = report => `${timing(report, name, 'dbQueryMs').toFixed(1)}/${timing(report, name, 'dbQueries').toFixed(1)}`, verdict = contractDiffs.some(diff => diff.startsWith(`${name}:`)) ? 'drift' : 'locked';
    rows.push(`| ${name} | ${triple(baseReport)} | ${triple(candReport)} | ${delta >= 0 ? '+' : ''}${delta.toFixed(1)} | ${noise.toFixed(1)} | ${dbQ(baseReport)} · ${timing(baseReport, name, 'authDbMs').toFixed(1)} -> ${dbQ(candReport)} · ${timing(candReport, name, 'authDbMs').toFixed(1)} | ${total(baseReport, name, 'errors')}/${total(candReport, name, 'errors')} | ${total(baseReport, name, 'workCount')}/${total(candReport, name, 'workCount')} | ${verdict} |`);
  }
  const baseCpu = baseReport.environment?.cpu ?? 'unknown', candCpu = candReport.environment?.cpu ?? 'unknown';
  const lines = ['# MCP API speed comparison', `${baseReport.revision ?? 'base'} -> ${candReport.revision ?? 'candidate'}`, `CPU before: ${baseCpu} · after: ${candCpu}`];
  if (baseCpu !== candCpu) lines.push(`> **Warning: CPU mismatch.** Before ran on ${baseCpu}, after on ${candCpu}. Timing deltas are not comparable.`);
  lines.push(...rows, ...regressions.map(item => `- Regression: ${item}`), ...contractDiffs.map(item => `- Contract drift: ${item}`), ...errorFailures.map(item => `- Error: ${item}`));
  return { ok: regressions.length === 0 && contractDiffs.length === 0 && errorFailures.length === 0, regressions, contractDiffs, errorFailures, markdown: lines.join('\n') + '\n' };
}
export function gateFails(result, allowContractDrift = false) { return result.regressions.length > 0 || result.errorFailures.length > 0 || (!allowContractDrift && result.contractDiffs.length > 0); }
async function localFetch(baseUrl, path, options = {}) { const url = new URL(path, assertLoopbackUrl(baseUrl)); assertLoopbackUrl(url.href); return fetch(url, { redirect: 'manual', ...options }); }
async function parseBody(response, rpcId) {
  const text = await response.text();
  if (!response.headers.get('content-type')?.includes('text/event-stream')) { try { return JSON.parse(text); } catch { return text; } }
  const events = text.split(/\r?\n\r?\n/).flatMap(block => block.split(/\r?\n/).filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))));
  return events.find(event => event.id === rpcId) ?? events.at(-1) ?? null;
}
async function mintToken(baseUrl, caller) {
  const cookie = caller.cookies.filter(item => ['ht_session', 'nookies_user'].includes(item.name)).map(item => `${item.name}=${item.value}`).join('; ');
  const response = await localFetch(baseUrl, '/api/mcp/token', { method: 'POST', headers: { Cookie: cookie } });
  if (!response.ok) throw new Error(`Token mint ${caller.id}: HTTP ${response.status}`);
  const data = await response.json(); if (typeof data.token !== 'string' || !data.token) throw new Error('Token mint: missing token'); return data.token;
}
function workCount(body) { if (!body || typeof body !== 'object') return 0; const tools = body.result?.tools ?? body.tools; return (body.tasks?.length ?? 0) + (body.task ? 1 : 0) + (body.projects?.length ?? 0) + (body.comments?.length ?? 0) + (Array.isArray(tools) ? tools.length : 0) + (body.boards?.reduce((sum, board) => sum + (board.tasks?.length ?? 0), 0) ?? 0); }
async function boardTasks(baseUrl, token, boardId) { const response = await localFetch(baseUrl, `/api/mcp/tasks?project_id=${boardId}&limit=100`, { headers: authHeaders(token) }); if (!response.ok) throw new Error(`Board read: HTTP ${response.status}`); return (await response.json()).tasks ?? []; }
export function seedTaskBody(fixture, boardIndex, index) { const board = fixture.boards[boardIndex]; return { project_id: board.id, section_id: board.columns?.[0]?.id, title: `MCP speed seed ${board.id} ${index}`, description: `Seeded task ${index} for the MCP API speed benchmark.`, priority: index % 5, assignee: [(boardIndex * 10 + index) % 2 ? fixture.callers.member.id : fixture.callers.owner.id] }; }
async function seedTasks(baseUrl, token, fixture) {
  for (const [boardIndex, board] of fixture.boards.entries()) {
    const titles = new Set((await boardTasks(baseUrl, token, board.id)).map(task => task.title));
    for (let index = 0; index < 10; index++) {
      const body = seedTaskBody(fixture, boardIndex, index);
      if (titles.has(body.title)) continue;
      const response = await localFetch(baseUrl, '/api/mcp/tasks/create', { method: 'POST', headers: { ...authHeaders(token), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`Seed task create: HTTP ${response.status}`);
    }
  }
}
function contractCases(boardId, taskId) {
  const rpc = JSON.stringify({ jsonrpc: '2.0', id: 'bench-tools', method: 'tools/list', params: {} }), get = path => ({ method: 'GET', path }), post = path => ({ method: 'POST', path, body: rpc, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }), cases = [], standard = [['owner', 'owner'], ['member', 'member'], ['unauthed', null]];
  const add = (name, path, roles = standard, bad = null) => { for (const [role, tokenRole] of roles) cases.push([`${name}:${role}`, tokenRole, get(path)]); if (bad) cases.push([`${name}:bad`, 'owner', get(bad)]); };
  add('projects', '/api/mcp/projects', [['owner', 'owner'], ['member', 'member'], ['guest', 'guest'], ['unauthed', null]]);
  add('tasks-project', `/api/mcp/tasks?project_id=${boardId}&limit=25`, standard, `/api/mcp/tasks?project_id=${boardId}&limit=25&sort_order=invalid`);
  add('tasks-by-id', `/api/mcp/tasks?task_id=${taskId}&limit=25`, standard, '/api/mcp/tasks?task_id=99999999999');
  add('tasks-mine', '/api/mcp/tasks/mine?limit=25', standard, '/api/mcp/tasks/mine?project_id=abc');
  add('comments', `/api/mcp/comments?task_id=${taskId}`, standard, '/api/mcp/comments?task_id=abc');
  cases.push(['mcp-tools:owner', 'owner', post('/mcp')], ['mcp-tools:unauthed', null, post('/mcp')]);
  return cases;
}
async function snapshotContract(baseUrl, tokens, boardId, taskId) {
  const entries = [];
  for (const [key, role, request] of contractCases(boardId, taskId)) {
    const response = await localFetch(baseUrl, request.path, { method: request.method, headers: { ...authHeaders(role ? tokens[role] : null), ...request.headers }, body: request.body });
    entries.push([key, { status: response.status, headers: { 'content-type': response.headers.get('content-type'), 'cache-control': response.headers.get('cache-control') }, body: canonicalizeBody(await parseBody(response, 'bench-tools')) }]);
  }
  return Object.fromEntries(entries);
}
function loadTargets(tokens, fixture, taskIds) {
  const targets = [], add = (endpoint, token, path, method = 'GET', body = undefined, headers = {}) => targets.push({ endpoint, token, path, method, body, headers });
  for (const token of [tokens.owner, tokens.member]) {
    add('projects', token, '/api/mcp/projects');
    for (const board of fixture.boards) add('tasks-project', token, `/api/mcp/tasks?project_id=${board.id}&limit=25&sort_order=${board.id % 2 ? 'asc' : 'desc'}`);
    for (const taskId of taskIds) add('tasks-by-id', token, `/api/mcp/tasks?task_id=${taskId}&limit=25`);
    add('tasks-mine', token, '/api/mcp/tasks/mine?limit=25');
    for (const board of fixture.boards) add('comments', token, `/api/mcp/comments?task_id=${board.task.id}`);
  }
  add('mcp-tools', tokens.owner, '/mcp', 'POST', JSON.stringify({ jsonrpc: '2.0', id: 'bench-tools', method: 'tools/list', params: {} }), { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' });
  return targets;
}
async function measureRun(baseUrl, tokens, targets, rps, durationSeconds, runIndex) {
  const byEndpoint = Object.fromEntries(ENDPOINTS.map(name => [name, targets.filter(item => item.endpoint === name)]));
  const samples = Object.fromEntries(ENDPOINTS.map(name => [name, []])), errors = Object.fromEntries(ENDPOINTS.map(name => [name, 0])), works = Object.fromEntries(ENDPOINTS.map(name => [name, 0])), timings = Object.fromEntries(ENDPOINTS.map(name => [name, Object.fromEntries(TIMING_FIELDS.map(field => [field, []]))]));
  const total = Math.max(ENDPOINTS.length, Math.round(rps * durationSeconds)), interval = 1000 / rps, startedAt = performance.now(), pending = [];
  for (let index = 0; index < total; index++) {
    const endpoint = ENDPOINTS[(index + runIndex) % ENDPOINTS.length], group = byEndpoint[endpoint], target = group[(Math.floor(index / ENDPOINTS.length) + runIndex) % group.length], wait = startedAt + index * interval - performance.now();
    if (wait > 1) await new Promise(resolve => setTimeout(resolve, wait));
    pending.push((async () => {
      const started = performance.now();
      try {
        const response = await localFetch(baseUrl, target.path, { method: target.method, headers: { ...authHeaders(target.token), ...target.headers }, body: target.body }), body = await parseBody(response, 'bench-tools');
        samples[target.endpoint].push(performance.now() - started);
        if (response.status !== 200 || !body || typeof body !== 'object' || Boolean(body.error) || body.success === false || body.result?.isError === true) errors[target.endpoint]++;
        works[target.endpoint] += workCount(body);
        const timing = parseServerTiming(response.headers.get('server-timing'));
        for (const field of TIMING_FIELDS) if (Number.isFinite(timing[field])) timings[target.endpoint][field].push(timing[field]);
      } catch { errors[target.endpoint]++; samples[target.endpoint].push(performance.now() - started); }
    })());
  }
  await Promise.all(pending);
  return { endpoints: Object.fromEntries(ENDPOINTS.map(name => { const pct = computePercentiles(samples[name]); return [name, { p50Ms: pct.p50, p95Ms: pct.p95, p99Ms: pct.p99, errors: errors[name], workCount: works[name], serverTiming: Object.fromEntries(TIMING_FIELDS.map(field => [field, average(timings[name][field])])) }]; })) };
}
export function formatSingleReportMarkdown(report) {
  const names = endpointNames(report), rows = ['# MCP API speed baseline', `Revision: ${report.revision ?? 'unknown'} · CPU: ${report.environment?.cpu ?? 'unknown'} (${report.environment?.cores ?? '?'} cores)`, '| Endpoint | p50/p95/p99 ms | Noise % | db_q ms/q · auth_db ms | Errors | Work |', '| --- | --- | ---: | --- | ---: | ---: |'];
  for (const name of names) {
    const runs = report.runs.map(run => run.endpoints[name]), p99s = runs.map(item => item.p99Ms), noise = Math.abs(Math.max(...p99s) - Math.min(...p99s)) / Math.max(1, Math.min(...p99s)) * 100;
    const triple = ['p50Ms', 'p95Ms', 'p99Ms'].map(field => median(runs.map(item => item[field])).toFixed(1)).join('/');
    rows.push(`| ${name} | ${triple} | ${noise.toFixed(1)} | ${median(runs.map(item => item.serverTiming?.dbQueryMs ?? 0)).toFixed(1)}/${median(runs.map(item => item.serverTiming?.dbQueries ?? 0)).toFixed(1)} · ${median(runs.map(item => item.serverTiming?.authDbMs ?? 0)).toFixed(1)} | ${runs.reduce((s, item) => s + item.errors, 0)} | ${runs.reduce((s, item) => s + item.workCount, 0)} |`);
  }
  return rows.join('\n') + '\n';
}
async function main() {
  const { values: options } = parseArgs({ options: { compare: { type: 'string' }, summary: { type: 'string' }, out: { type: 'string' }, gate: { type: 'boolean', default: false }, 'allow-contract-drift': { type: 'boolean', default: false }, 'base-url': { type: 'string' }, fixture: { type: 'string' }, 'seed-only': { type: 'boolean', default: false }, rps: { type: 'string' }, duration: { type: 'string' }, runs: { type: 'string' } } });
  if (options.summary) { console.log(formatSingleReportMarkdown(JSON.parse(await readFile(options.summary, 'utf8')))); return; }
  if (options.compare && options.out) {
    const result = evaluateComparison(JSON.parse(await readFile(options.compare, 'utf8')), JSON.parse(await readFile(options.out, 'utf8')));
    console.log(result.markdown);
    if (!result.ok) console.error([...result.regressions, ...result.contractDiffs, ...result.errorFailures].join('\n'));
    if (options.gate && gateFails(result, options['allow-contract-drift'])) process.exitCode = 1;
    return;
  }
  if (!options['base-url'] || !options.fixture || (!options['seed-only'] && !options.out)) throw new Error('--base-url <url> --fixture <contract-fixture.json> (--seed-only or --out <json>) are required');
  const baseUrl = assertLoopbackUrl(options['base-url']).origin, fixture = JSON.parse(await readFile(options.fixture, 'utf8')), callers = fixture.callers ?? {};
  if (!callers.owner || !callers.member || !callers.guest || fixture.boards?.length !== 2) throw new Error('Contract fixture with owner, member, guest and two boards required');
  const tokens = { owner: await mintToken(baseUrl, callers.owner) };
  if (options['seed-only']) { await seedTasks(baseUrl, tokens.owner, fixture); console.log('Seeded MCP API speed fixture tasks'); return; }
  tokens.member = await mintToken(baseUrl, callers.member); tokens.guest = await mintToken(baseUrl, callers.guest);
  const rps = Number(options.rps ?? 20), durationSeconds = Number(options.duration ?? 15), runs = Number(options.runs ?? 2);
  if (!(rps > 0) || !(durationSeconds > 0) || !Number.isInteger(runs) || runs < 1) throw new Error('Positive rps and duration, plus integer runs, are required');
  const seeded = []; for (const board of fixture.boards) seeded.push(...(await boardTasks(baseUrl, tokens.owner, board.id)).map(task => task.id));
  const firstBoard = fixture.boards[0], taskIds = [...new Set([firstBoard.task.id, fixture.boards[1].task.id, ...seeded.slice(0, 8)])];
  const contract = await snapshotContract(baseUrl, tokens, firstBoard.id, firstBoard.task.id), targets = loadTargets(tokens, fixture, taskIds), runReports = [];
  await measureRun(baseUrl, tokens, targets, rps, WARMUP_SECONDS, 0);
  for (let run = 0; run < runs; run++) runReports.push(await measureRun(baseUrl, tokens, targets, rps, durationSeconds, run));
  const drift = diffContractSnapshots(contract, await snapshotContract(baseUrl, tokens, firstBoard.id, firstBoard.task.id));
  if (drift.length) throw new Error(`Contract drifted under load: ${drift.join('; ')}`);
  const summary = { endpoints: Object.fromEntries(ENDPOINTS.map(name => { const entries = runReports.map(run => run.endpoints[name]); return [name, { p50Ms: median(entries.map(item => item.p50Ms)), p95Ms: median(entries.map(item => item.p95Ms)), p99Ms: median(entries.map(item => item.p99Ms)), errors: entries.reduce((sum, item) => sum + item.errors, 0), workCount: entries.reduce((sum, item) => sum + item.workCount, 0), serverTiming: Object.fromEntries(TIMING_FIELDS.map(field => [field, median(entries.map(item => item.serverTiming[field]))])) }]; })) };
  await writeFile(options.out, JSON.stringify({ schemaVersion: 1, revision: process.env.BENCH_REVISION ?? process.env.GITHUB_SHA ?? 'unknown', environment: { cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length }, config: { rps, durationSeconds, runs }, contract, runs: runReports, summary }, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
