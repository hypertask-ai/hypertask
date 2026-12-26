const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const { mkdtempSync, readFileSync, readdirSync, statSync } = require("node:fs");
const yaml = require("js-yaml");

const dir = path.resolve(__dirname, "../.claude/skills/verify-mcp-api");
const bin = path.join(dir, "bin/ht-verify-api");
const read = (file) => readFileSync(path.join(dir, file), "utf8");
const AREAS = ["rest-tasks-boards", "mcp-tools", "auth-oauth", "code-mode", "rate-limit-headers"];
const { phrases } = require(path.join(dir, "data/search-battery.json"));
const TOKEN = "sentinel-agent-token-10581";
const H2S = ["## Sub-features", "## How to get to it (user POV)", "## Driving it with ht-verify-api", "## Gotchas"];

test("skill, feature map and helper keep the verification skill shape", () => {
  const skill = read("SKILL.md");
  assert.match(skill, /^---\nname: verify-mcp-api\ndescription: .+\n---/);
  for (const section of ["Launch", "Doctor", "Drive", "Evidence", "Cleanup", "Helpers"]) assert.match(skill, new RegExp(`^## ${section}$`, "m"));
  for (const area of [...AREAS, "write-idempotency"]) {
    assert.ok(read("features/README.md").includes(`(${area}.md)`), area);
    assert.deepEqual(read(`features/${area}.md`).match(/^## .+$/gm), H2S, area);
  }
  assert.ok(statSync(bin).mode & 0o100);
});

test("the search battery holds 30 distinct phrases with expected tools and actions", () => {
  assert.equal(Object.keys(phrases).length, 30);
  assert.ok(Object.values(phrases).every((expect) => expect.length > 0 && expect.every((entry) => /^hypertask_\w+\.\w+$/.test(entry))));
});

const LEAN = ["hypertask_code_search", "hypertask_code_execute"];
const HEALTHY = { discover: true, search: "ranked", codeMode: true, repeatPage: false, limitHeader: "x-ratelimit-limit" };

function taskPage(cursor, repeatPage) {
  const start = cursor && !repeatPage ? 5 : 0;
  const tasks = [9, 8, 7, 6, 5, 4, 3].slice(start, start + 5).map((id) => ({ id, title: TOKEN }));
  return { tasks, nextCursor: tasks.length === 5 ? "5" : null };
}

function runTool({ name, arguments: { query, code } }, search) {
  if (name === "hypertask_code_search") {
    if (search === "empty") return { tools: [] };
    const [name, action] = (phrases[query]?.[0] ?? "hypertask_tasks.list").split(".");
    return { tools: [{ name, matchedActions: [search === "wrong-action" ? "other" : action], description: search === "oversized" ? "x".repeat(9000) : "" }] };
  }
  if (code.includes("1 + 1")) return { result: 2 };
  if (code.includes("steps")) return { result: { steps: 2, tasks: 1 } };
  if (code.includes("typeof process")) return { result: { process: "undefined", evalCall: "blocked" } };
  return { result: { accepted: 25, refusal: "Code Mode tool call limit exceeded" } };
}

function fixture(behavior) {
  const json = (res, status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/.well-known/oauth-protected-resource") return json(res, 200, { resource: "http://fixture/mcp", authorization_servers: ["https://app.hypertask.ai"] });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, { jsonrpc: "2.0", error: { code: -32001, message: "Authentication required." }, id: null }, { "www-authenticate": 'Bearer realm="hypertask-mcp", error="invalid_token", resource_metadata="http://fixture/.well-known/oauth-protected-resource"' });
    if (url.searchParams.get("sort_order") === "invalid") return json(res, 400, { success: false, error: "sort_order must be asc or desc" });
    const timing = { "server-timing": `auth_db;dur=1.5, total;dur=4.2;desc="${TOKEN}"`, "retry-after": "1", ...(behavior.limitHeader ? { [behavior.limitHeader]: "120" } : {}) };
    if (url.pathname === "/api/mcp/projects") return json(res, 200, { success: true, projects: [{ id: 1, name: TOKEN }] }, timing);
    if (url.pathname === "/api/mcp/tasks") return json(res, 200, { success: true, ...taskPage(url.searchParams.get("cursor"), behavior.repeatPage) }, timing);
    if (url.pathname === "/api/mcp/tasks/mine") return json(res, 200, { success: true, total: 0, overdue_total: 0, board_count: 0, returned: 0, truncated: false, boards: [] }, timing);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { id, method, params } = JSON.parse(raw);
    if (method === "server/discover" && !behavior.discover) return json(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    const lean = url.searchParams.get("mode") === "code" || req.headers["x-mcp-mode"] === "code";
    const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "hyperTask", version: "1.0.0" } }
      : method === "tools/list" ? { tools: (lean ? LEAN : ["hypertask_tasks", ...(behavior.codeMode ? LEAN : [])]).map((name) => ({ name, description: TOKEN, inputSchema: { type: "object" } })) }
      : method === "server/discover" ? { supportedVersions: ["2026-07-28"] }
      : params.arguments.code?.includes("throw new Error") ? { isError: true, content: [{ type: "text", text: params.arguments.code }] }
      : { structuredContent: runTool(params, behavior.search), content: [{ type: "text", text: "{}" }] };
    json(res, 200, { jsonrpc: "2.0", id, result }, { "mcp-protocol-version": params?.protocolVersion ?? "2025-11-25" });
  });
}

async function startFixture(t, overrides = {}) {
  const server = fixture({ ...HEALTHY, ...overrides });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const out = mkdtempSync(path.join(os.tmpdir(), "ht-verify-api-"));
  const cli = (args, token = TOKEN) => promisify(execFile)(bin, [...args, "--base-url", `http://127.0.0.1:${server.address().port}`, "--out", out], { env: { ...process.env, HYPERTASKS_JWT_TOKEN: token } }).then((r) => ({ ...r, code: 0 }), (e) => e);
  return { out, cli };
}

test("ht-verify-api proves every area against a loopback fixture without leaking the token", async (t) => {
  const { out, cli } = await startFixture(t);
  for (const args of [["doctor"], ...AREAS.map((area) => ["drive", area])]) {
    const { stdout, code } = await cli(args);
    assert.ok(!stdout.includes(TOKEN), args.join(" "));
    const result = JSON.parse(stdout);
    assert.equal(result.ok, true, stdout);
    assert.equal(code, 0);
    assert.ok(!readFileSync(result.evidence, "utf8").includes(TOKEN), result.evidence);
    if (args[1] === "code-mode") assert.ok(result.data.checks.some((check) => check.executed === true), stdout);
    if (args[1] === "rest-tasks-boards") assert.ok(result.data.checks.some((check) => check.exercised && check.page2 === 2), stdout);
    if (args[1] === "rate-limit-headers") assert.deepEqual(result.data.checks[0].rateLimitHeaders[0], { "retry-after": "1", "x-ratelimit-limit": "120" });
  }
  assert.deepEqual(readdirSync(out).sort(), ["doctor", ...AREAS].map((name) => `${name}.json`).sort());
  const refused = await cli(["drive", "rest-tasks-boards"], "wrong-token");
  assert.equal(refused.code, 1);
  assert.equal(JSON.parse(refused.stdout).ok, false);
});

for (const [area, overrides, expected] of [
  ["mcp-tools", { discover: false }, "protocol 2026-07-28 discovery"],
  ["code-mode", { search: "empty" }, "code search top-3 hit rate"],
  ["code-mode", { search: "wrong-action" }, "code search top-3 hit rate"],
  ["code-mode", { search: "oversized" }, "code search responses under byte cap"],
  ["code-mode", { codeMode: false }, "code mode exposed for caller"],
  ["rest-tasks-boards", { repeatPage: true }, "cursor pagination"],
]) {
  test(`${area} fails only on: ${expected}`, async (t) => {
    const { cli } = await startFixture(t, overrides);
    const { stdout, code } = await cli(["drive", area]);
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(stdout).data.checks.filter((check) => !check.ok).map((check) => check.name), [expected]);
  });
}

test("rate-limit-headers fails every route once the limit header is stripped", async (t) => {
  const { cli } = await startFixture(t, { limitHeader: null });
  const { stdout, code } = await cli(["drive", "rate-limit-headers"]);
  const result = JSON.parse(stdout);
  assert.equal(code, 1);
  assert.equal(result.ok, false);
  assert.deepEqual(result.data.checks.map(({ ok, statuses, missingLimit }) => ({ ok, statuses, missingLimit })), Array(3).fill({ ok: false, statuses: [200, 200, 200], missingLimit: 3 }));
});

test("rate-limit-headers accepts the standard RateLimit-Limit name", async (t) => {
  const { cli } = await startFixture(t, { limitHeader: "RateLimit-Limit" });
  assert.equal((await cli(["drive", "rate-limit-headers"])).code, 0);
});

test("the nightly workflow drives every read-only area against production and cannot hide a failure", () => {
  const source = readFileSync(path.resolve(__dirname, "../.github/workflows/mcp-api-live-verify.yml"), "utf8");
  const workflow = yaml.load(source);
  const { drive } = workflow.jobs;
  assert.equal(workflow.on.schedule.length, 1);
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(drive.strategy.matrix.area, AREAS);
  assert.equal(drive.strategy["fail-fast"], false);
  const driveStep = drive.steps.find((step) => step.env?.HYPERTASKS_JWT_TOKEN);
  assert.ok(driveStep && driveStep.run.includes('ht-verify-api drive "$AREA" --base-url https://app.hypertask.ai --out '));
  assert.ok(drive.steps.every((step) => !step["continue-on-error"] && !String(step.run ?? "").includes("|| true")));
  assert.ok(!drive["continue-on-error"]);
});
