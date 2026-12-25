const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const { mkdtempSync, readFileSync, readdirSync, statSync } = require("node:fs");

const dir = path.resolve(__dirname, "../.claude/skills/verify-mcp-api");
const bin = path.join(dir, "bin/ht-verify-api");
const read = (file) => readFileSync(path.join(dir, file), "utf8");
const { phrases, broadQueries } = require(path.join(dir, "data/search-battery.json"));
const AREAS = ["rest-tasks-boards", "mcp-tools", "auth-oauth", "code-mode", "rate-limit-headers", "write-idempotency"];
const SANDBOX_PROJECT = 77;
const MISSING_ID = "999999999";
const TOKEN = "sentinel-agent-token-10581";
const H2S = ["## Sub-features", "## How to get to it (user POV)", "## Driving it with ht-verify-api", "## Gotchas"];

test("skill, feature map and helper keep the verification skill shape", () => {
  const skill = read("SKILL.md");
  assert.match(skill, /^---\nname: verify-mcp-api\ndescription: .+\n---/);
  for (const section of ["Launch", "Doctor", "Drive", "Evidence", "Cleanup", "Helpers"]) assert.match(skill, new RegExp(`^## ${section}$`, "m"));
  for (const area of AREAS) {
    assert.ok(read("features/README.md").includes(`(${area}.md)`), area);
    assert.deepEqual(read(`features/${area}.md`).match(/^## .+$/gm), H2S, area);
  }
  assert.ok(statSync(bin).mode & 0o100);
});

test("the search battery holds 30 distinct phrases with expected tools", () => {
  assert.equal(phrases.length, 30);
  assert.equal(new Set(phrases.map(({ query }) => query)).size, 30);
  assert.ok(phrases.every(({ expect }) => expect.length > 0));
  assert.ok(broadQueries.includes("tasks"));
});

const HEALTHY = { discover: true, replay: true, search: "ranked", stackTrace: false, codeMode: true, throttledDeletes: 0 };
const ANNOTATIONS = { readOnlyHint: true, destructiveHint: false };
const COMMIT_ID = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}\b/;
const LEAN = ["hypertask_code_search", "hypertask_code_execute"];

function fixture(behavior) {
  const state = { requests: 0, tasks: [], comments: [], trashed: [], replays: new Map(), nextId: 1000, throttledDeletes: behavior.throttledDeletes };
  const json = (res, status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  const once = (req, produce) => {
    const key = req.headers["idempotency-key"];
    if (behavior.replay && state.replays.has(key)) return { ...state.replays.get(key), idempotent_replayed: true };
    const value = produce();
    state.replays.set(key, value);
    return value;
  };
  const listTasks = (query) => {
    const board = Array.from({ length: 12 }, (_, index) => ({ id: 12 - index, title: TOKEN }));
    const taskId = Number(query.get("task_id"));
    if (taskId) return { tasks: state.tasks.filter((task) => task.id === taskId), nextCursor: null };
    if (query.get("project_id") === String(SANDBOX_PROJECT)) return { tasks: state.tasks.filter((task) => !state.trashed.includes(task.id)), nextCursor: null };
    const start = query.get("cursor") ? board.findIndex((task) => String(task.id) === query.get("cursor")) + 1 : 0;
    const tasks = board.slice(start, start + 5);
    return { tasks, nextCursor: tasks.length === 5 ? String(tasks[4].id) : null };
  };
  const toolError = (text) => ({ isError: true, content: [{ type: "text", text }] });
  const toolResult = (value) => ({ structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] });
  const runCode = (code) => {
    if (code.includes("throw new Error")) return toolError(code.match(/'(.+)'/)[1]);
    if (code.includes("1 + 1")) return toolResult({ result: 2 });
    if (code.includes("steps")) return toolResult({ result: { steps: 2, boards: 1, tasks: 1 } });
    if (code.includes("typeof process")) return toolResult({ result: { process: "undefined", fetchCall: "blocked" } });
    return toolResult({ result: { accepted: 25, refusal: "Code Mode tool call limit exceeded" } });
  };
  const runSearch = (query) => {
    if (behavior.search === "empty") return toolResult({ tools: [] });
    const name = phrases.find((phrase) => phrase.query === query)?.expect[0] ?? "hypertask_tasks";
    return toolResult({ tools: [{ name, description: behavior.search === "oversized" ? "x".repeat(9000) : "" }] });
  };
  const runTool = ({ name, arguments: args }) => {
    if (name === "hypertask_code_search") return runSearch(args.query);
    if (name === "hypertask_code_execute") return runCode(args.code);
    const task = state.tasks.find((candidate) => candidate.id === args.input?.task_id);
    if (task) return toolResult({ data: { success: true, tasks: [task] } });
    return toolError(behavior.stackTrace ? "Failed\n    at run (/app/handler.js:10:5)" : "Task not found or access denied");
  };
  const server = http.createServer(async (req, res) => {
    state.requests++;
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/.well-known/oauth-protected-resource") return json(res, 200, { resource: "http://fixture/mcp", authorization_servers: ["https://app.hypertask.ai"] });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, { jsonrpc: "2.0", error: { code: -32001, message: "Authentication required." }, id: null }, { "www-authenticate": 'Bearer realm="hypertask-mcp", error="invalid_token", resource_metadata="http://fixture/.well-known/oauth-protected-resource"' });
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const timing = { "server-timing": `auth_db;dur=1.5, total;dur=4.2;desc="${TOKEN}"`, "x-ratelimit-limit": "120" };
    if (url.searchParams.get("sort_order") === "invalid") return json(res, 400, { success: false, error: "sort_order must be asc or desc" });
    if (url.searchParams.get("project_id") === MISSING_ID) return json(res, 403, { success: false, error: "Project not found or access denied" });
    if (url.searchParams.get("task_id") === MISSING_ID) return json(res, 404, { success: false, error: "Task not found or access denied" });
    if (url.pathname === "/api/mcp/projects") return json(res, 200, { success: true, projects: [{ id: 1, name: TOKEN }] }, timing);
    if (url.pathname === "/api/mcp/tasks") return json(res, 200, { success: true, ...listTasks(url.searchParams) }, timing);
    if (url.pathname === "/api/mcp/tasks/mine") return json(res, 200, { success: true, total: 0, overdue_total: 0, board_count: 0, returned: 0, truncated: false, boards: [] }, timing);
    if (url.pathname === "/api/mcp/tasks/create") return json(res, 200, once(req, () => {
      const task = { id: state.nextId++, title: body.title };
      state.tasks.push(task);
      return { success: true, task };
    }));
    if (url.pathname === "/api/mcp/tasks/delete") {
      if (state.throttledDeletes-- > 0) return json(res, 429, { success: false, error: "Rate limited" }, { "retry-after": "0" });
      state.trashed.push(body.task_id);
      return json(res, 200, { success: true, task: { id: body.task_id, status: "Deleted" } });
    }
    if (url.pathname === "/api/mcp/comments" && req.method === "GET") return json(res, 200, { success: true, comments: state.comments });
    if (url.pathname === "/api/mcp/comments" && COMMIT_ID.test(body.text)) return json(res, 400, { success: false, error: "Technical details belong in the agent log" });
    if (url.pathname === "/api/mcp/comments") return json(res, 200, once(req, () => {
      const comment = { id: state.nextId++, text: body.text, commentText: body.text };
      state.comments.push(comment);
      return { success: true, routedTo: "comments", comment };
    }));
    const { id, method, params } = body;
    const reply = (result) => json(res, 200, { jsonrpc: "2.0", id, result }, { "mcp-protocol-version": params?.protocolVersion ?? "2025-11-25" });
    const lean = url.searchParams.get("mode") === "code" || req.headers["x-mcp-mode"] === "code";
    if (method === "initialize") return reply({ protocolVersion: params.protocolVersion === "2025-06-18" ? "2025-03-26" : params.protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "hyperTask", version: "1.0.0" } });
    if (method === "tools/list") return reply({ tools: (lean ? LEAN : ["hypertask_tasks", ...(behavior.codeMode ? LEAN : [])]).map((name) => ({ name, description: TOKEN, inputSchema: { type: "object" }, annotations: ANNOTATIONS })) });
    if (method === "tools/call") return reply(runTool(params));
    if (method === "server/discover" && behavior.discover) return reply({ supportedVersions: ["2026-07-28"] });
    return json(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  });
  return { server, state };
}

async function startFixture(t, overrides = {}) {
  const { server, state } = fixture({ ...HEALTHY, ...overrides });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const out = mkdtempSync(path.join(os.tmpdir(), "ht-verify-api-"));
  const run = async (args, token = TOKEN) => {
    const { stdout, code } = await promisify(execFile)(bin, [...args, "--base-url", `http://127.0.0.1:${server.address().port}`, "--out", out], { env: { ...process.env, HYPERTASKS_JWT_TOKEN: token } }).then((r) => ({ ...r, code: 0 }), (e) => e);
    const result = JSON.parse(stdout);
    return { stdout, code, result, check: (name) => result.data.checks.find((check) => check.name === name), failed: result.data.checks.filter((check) => !check.ok).map((check) => check.name) };
  };
  return { state, out, run };
}

const driveArgs = (area) => ["drive", area, ...(area === "write-idempotency" ? ["--project", String(SANDBOX_PROJECT)] : [])];

test("ht-verify-api proves every area against a loopback fixture without leaking the token", async (t) => {
  const { out, run } = await startFixture(t);
  for (const args of [["doctor"], ...AREAS.map(driveArgs)]) {
    const { stdout, code, result, check } = await run(args);
    assert.ok(!stdout.includes(TOKEN), args.join(" "));
    assert.equal(result.ok, true, stdout);
    assert.equal(code, 0);
    assert.ok(!readFileSync(result.evidence, "utf8").includes(TOKEN), result.evidence);
    if (args[1] === "code-mode") assert.equal(check("code execute returns 2").executed, true);
    if (args[1] === "rest-tasks-boards") {
      assert.equal(check("cursor pagination").exercised, true);
      assert.equal(check("server-timing on tasks list").authDbMs, 1.5);
    }
    if (args[1] === "rate-limit-headers") assert.deepEqual(check("observed /api/mcp/projects").rateLimitHeaders[0], { "x-ratelimit-limit": "120" });
  }
  assert.deepEqual(readdirSync(out).sort(), ["doctor", ...AREAS].map((name) => `${name}.json`).sort());
  const refused = await run(["drive", "rest-tasks-boards"], "wrong-token");
  assert.equal(refused.code, 1);
  assert.equal(refused.result.ok, false);
});

test("mcp-tools fails when a claimed protocol has no server/discover", async (t) => {
  const { run } = await startFixture(t, { discover: false });
  const { code, failed } = await run(driveArgs("mcp-tools"));
  assert.equal(code, 1);
  assert.deepEqual(failed, ["protocol 2026-07-28 discovery"]);
});

test("mcp-tools fails when an error carries a stack trace", async (t) => {
  const { run } = await startFixture(t, { stackTrace: true });
  const { code, check } = await run(driveArgs("mcp-tools"));
  assert.equal(code, 1);
  assert.deepEqual(check("redacted error: missing task").leaks, ["stack trace"]);
});

test("code-mode fails on empty and on oversized searches", async (t) => {
  const empty = await (await startFixture(t, { search: "empty" })).run(driveArgs("code-mode"));
  assert.deepEqual(empty.failed, ["code search top-3 hit rate"]);
  assert.equal(empty.check("code search top-3 hit rate").misses.length, 30);
  const oversized = await (await startFixture(t, { search: "oversized" })).run(driveArgs("code-mode"));
  assert.deepEqual(oversized.failed, ["code search responses under byte cap"]);
});

test("write-idempotency trashes its probe, and both tasks when a replay duplicates", async (t) => {
  const healthy = await startFixture(t);
  assert.equal((await healthy.run(driveArgs("write-idempotency"))).code, 0);
  assert.deepEqual(healthy.state.trashed, healthy.state.tasks.map((task) => task.id));
  assert.equal(healthy.state.tasks.length, 1);

  const broken = await startFixture(t, { replay: false });
  const { code, failed, check } = await broken.run(driveArgs("write-idempotency"));
  assert.equal(code, 1);
  assert.ok(failed.includes("task replay returns the same id"));
  assert.ok(failed.includes("comment replay returns the same id"));
  assert.equal(broken.state.tasks.length, 2);
  assert.deepEqual(broken.state.trashed.sort(), broken.state.tasks.map((task) => task.id).sort());
  assert.equal(check("cleanup trashed every probe task").ok, true);
});

test("code-mode fails when the caller cannot see Code Mode", async (t) => {
  const { run } = await startFixture(t, { codeMode: false });
  const { code, failed } = await run(driveArgs("code-mode"));
  assert.equal(code, 1);
  assert.deepEqual(failed, ["code mode exposed for caller"]);
});

test("write-idempotency cleanup waits out a rate limit", async (t) => {
  const { state, run } = await startFixture(t, { throttledDeletes: 2 });
  assert.equal((await run(driveArgs("write-idempotency"))).code, 0);
  assert.deepEqual(state.trashed, state.tasks.map((task) => task.id));
});

test("write-idempotency without a sandbox project sends nothing", async (t) => {
  const { state, run } = await startFixture(t);
  const { code, result } = await run(["drive", "write-idempotency"]);
  assert.equal(code, 2);
  assert.equal(result.error.code, "usage");
  assert.equal(state.requests, 0);
});
