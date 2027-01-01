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
const { phrases, negatedQueries } = require(path.join(dir, "data/search-battery.json"));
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

const LEAN = ["hypertask_code_search", "hypertask_code_execute", "hypertask_code_query"];
const HEALTHY = { discover: true, search: "ranked", codeMode: true, repeatPage: false, toolPadding: 0, cpuError: "Code Mode script used more than 250 ms of CPU", rate: () => ({}), badInputs: {}, ignoreSection: false, readBackFails: false, totalFollowsLimit: false, blockedId: "-126845", blocker: {}, reportDate: "refused", dryRunStatus: 404, quotedIdStatus: 400 };
const { InboxItemSummary, BlockerItemSummary } = require("../src/generated/openapi.json").components.schemas;
const BLOCKER = {
  id: 5, ticketNumber: null, url: "https://app.hypertask.ai/detail/project-1/5", title: TOKEN, projectId: 1, boardTitle: TOKEN, section: "Doing",
  priority: null, waitingSince: null, blockerCommentId: null, question: null, recommendation: null, state: "no-question",
};
const BAD_INPUTS = { limit: ["abc", "0", "101"], sort_order: ["invalid"], unknown_param: ["1"], from: ["last week"], section_id: ["zz"], state: ["zzz"] };
const FIXTURE_TASKS = [9, 8, 7, 6, 5, 4, 3].map((id) => ({ id, title: `${TOKEN} test`, sectionId: 4389 + (id % 2), section: `Column ${id % 2}` }));

function rateHeaders(overrides) {
  const values = { limit: 120, remaining: 119, reset: Math.floor(Date.now() / 1000) + 30, ...overrides };
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null).map(([field, value]) => [`x-ratelimit-${field}`, String(value)]));
}

function taskPage(cursor, repeatPage) {
  const start = cursor && !repeatPage ? 5 : 0;
  const tasks = [9, 8, 7, 6, 5, 4, 3].slice(start, start + 5).map((id) => ({ id, title: TOKEN }));
  return { tasks, nextCursor: tasks.length === 5 ? "5" : null };
}

function searchTasks(params, { ignoreSection, totalFollowsLimit }) {
  const limit = Number(params.get("limit"));
  const sectionId = ignoreSection ? null : params.get("section_id");
  const matches = FIXTURE_TASKS.filter((task) => !sectionId || task.sectionId === Number(sectionId));
  const tasks = matches.slice(0, limit).map(({ sectionId: _, ...task }) => task);
  return { success: true, tasks, total: totalFollowsLimit ? Math.min(limit * 5, matches.length) : matches.length };
}

function runTool({ name, arguments: { query, code } }, search) {
  if (name === "hypertask_code_search") {
    if (search === "empty") return { tools: [] };
    if (search === "destructive-negation" && negatedQueries.includes(query)) return { tools: [{ name: "hypertask_comments", matchedActions: ["delete"] }] };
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
  let timed = 0;
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/.well-known/oauth-protected-resource") return json(res, 200, { resource: "http://fixture/mcp", authorization_servers: ["https://app.hypertask.ai"] });
    if (url.pathname === "/openapi.json") return json(res, 200, { components: { schemas: { InboxItemSummary, BlockerItemSummary } } });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, { jsonrpc: "2.0", error: { code: -32001, message: "Authentication required." }, id: null }, { "www-authenticate": `Bearer realm="hypertask-mcp", ${req.headers.authorization ? 'error="invalid_token", ' : ""}resource_metadata="http://fixture/.well-known/oauth-protected-resource"` });
    const bad = [...url.searchParams].find(([name, value]) => BAD_INPUTS[name]?.includes(value));
    if (bad) {
      const status = behavior.badInputs[`${url.pathname}?${bad.join("=")}`] ?? 400;
      return json(res, status, { success: status === 200, status }, { "content-type": status === 200 ? "application/json" : "application/problem+json" });
    }
    const timing = { "server-timing": `auth_db;dur=1.5, total;dur=4.2;desc="${TOKEN}"`, "retry-after": "1", ...rateHeaders(behavior.rate(timed++)) };
    if (url.pathname === "/api/mcp/projects") return json(res, 200, { success: true, projects: [{ id: 1, name: TOKEN }] }, timing);
    if (url.pathname === "/api/mcp/tasks/search") return json(res, 200, searchTasks(url.searchParams, behavior), timing);
    const taskIds = url.pathname === "/api/mcp/tasks" && url.searchParams.get("task_id")?.split(",").map(Number);
    if (taskIds && behavior.readBackFails) return json(res, 500, { success: false }, timing);
    if (taskIds) return json(res, 200, { success: true, tasks: FIXTURE_TASKS.filter(({ id }) => taskIds.includes(id)) }, timing);
    if (url.pathname === "/api/mcp/tasks") return json(res, 200, { success: true, ...taskPage(url.searchParams.get("cursor"), behavior.repeatPage) }, timing);
    if (url.pathname === "/api/mcp/tasks/mine") return json(res, 200, { success: true, total: 0, overdue_total: 0, board_count: 0, returned: 0, truncated: false, boards: [] }, timing);
    if (url.pathname === "/api/mcp/tasks/update") return json(res, behavior.dryRunStatus, { success: behavior.dryRunStatus === 200 }, timing);
    if (url.pathname === "/api/mcp/tasks/move") return json(res, behavior.quotedIdStatus, { success: false }, timing);
    if (url.searchParams.has("waiting_on")) return json(res, 200, { success: true, blockers: [{ ...BLOCKER, ...behavior.blocker }], total: 1 }, timing);
    if (url.pathname === "/api/mcp/inbox/list") return json(res, 200, { success: true, user_notifications: [{ id: 7, projectId: null }, { id: behavior.blockedId, waitingOnSynthetic: true }] }, timing);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { id, method, params } = JSON.parse(raw);
    if (method === "server/discover" && !behavior.discover) return json(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    const lean = url.searchParams.get("mode") === "code" || req.headers["x-mcp-mode"] === "code";
    const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "hyperTask", version: "1.0.0" } }
      : method === "tools/list" ? { tools: (lean ? LEAN : ["hypertask_tasks", ...(behavior.codeMode ? LEAN : [])]).map((name) => ({ name, description: lean ? TOKEN : TOKEN + "x".repeat(behavior.toolPadding), inputSchema: { type: "object" } })) }
      : method === "server/discover" ? { supportedVersions: ["2026-07-28"] }
      : params.name === "hypertask_time" ? { isError: behavior.reportDate === "refused", content: [{ type: "text", text: 'Remove unsupported fields date from input. Use "from" and "to" for a date range.' }] }
      : params.arguments.code?.includes("throw new Error") ? { isError: true, content: [{ type: "text", text: params.arguments.code }] }
      : params.arguments.code?.includes("while(true)") ? { isError: true, content: [{ type: "text", text: behavior.cpuError }] }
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
    if (args[1] === "rest-tasks-boards") assert.deepEqual(result.data.checks.find((check) => check.name === "search section filter").found, [4389, 4389, 4389]);
    if (args[1] === "rate-limit-headers") {
      const { "x-ratelimit-reset": reset, ...rest } = result.data.checks[0].rateLimitHeaders[0];
      assert.deepEqual(rest, { "retry-after": "1", "x-ratelimit-limit": "120", "x-ratelimit-remaining": "119" });
      assert.ok(Number(reset) > 0);
    }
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
  ["code-mode", { cpuError: "Code Mode execution timed out" }, "code execute stops a CPU loop"],
  ["mcp-tools", { toolPadding: 40_000 }, "tools/list size default"],
  ["code-mode", { search: "destructive-negation" }, "code search negation offers no delete or archive"],
  ["rest-tasks-boards", { repeatPage: true }, "cursor pagination"],
  ["rest-tasks-boards", { badInputs: { "/api/mcp/tasks?limit=abc": 200 } }, "bad input 400 /api/mcp/tasks?limit=abc"],
  ["rest-tasks-boards", { badInputs: { "/api/mcp/projects?unknown_param=1": 500 } }, "bad input 400 /api/mcp/projects?unknown_param=1"],
  ["rest-tasks-boards", { badInputs: { "/api/mcp/time/report?from=last week": 200 } }, "bad filter 400 /api/mcp/time/report?from=last+week"],
  ["rest-tasks-boards", { badInputs: { "/api/mcp/tasks/search?section_id=zz": 200 } }, "bad filter 400 /api/mcp/tasks/search?q=test&section_id=zz"],
  ["rest-tasks-boards", { badInputs: { "/api/mcp/inbox/list?state=zzz": 200 } }, "bad filter 400 /api/mcp/inbox/list?state=zzz"],
  ["rest-tasks-boards", { blockedId: true }, "inbox rows match openapi"],
  ["rest-tasks-boards", { blocker: { waitingSince: 5 } }, "blockers match openapi"],
  ["rest-tasks-boards", { blocker: { question: undefined } }, "blockers match openapi"],
  ["rest-tasks-boards", { dryRunStatus: 200 }, "dry run on a missing ticket 404"],
  ["rest-tasks-boards", { quotedIdStatus: 500 }, "quoted task id on move 400"],
  ["mcp-tools", { reportDate: "ignored" }, "time report refuses date"],
  ["rest-tasks-boards", { ignoreSection: true }, "search section filter"],
  ["rest-tasks-boards", { readBackFails: true }, "search section filter"],
  ["rest-tasks-boards", { totalFollowsLimit: true }, "search total ignores limit"],
]) {
  test(`${area} fails only on: ${expected}`, async (t) => {
    const { cli } = await startFixture(t, overrides);
    const { stdout, code } = await cli(["drive", area]);
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(stdout).data.checks.filter((check) => !check.ok).map((check) => check.name), [expected]);
  });
}

for (const [name, rate, problems] of [
  ["a missing limit", { limit: null }, ["limit is not an integer"]],
  ["a missing remaining", { remaining: null }, ["remaining is not an integer"]],
  ["a missing reset", { reset: null }, ["reset is not an integer"]],
  ["a fractional remaining", { remaining: 1.5 }, ["remaining is not an integer"]],
  ["remaining above limit", { remaining: 121 }, ["remaining is above limit"]],
  ["a past reset", { reset: 1_700_000_000 }, ["reset is in the past"]],
  ["a millisecond reset", { reset: 4_000_000_000_000 }, ["reset is beyond the window"]],
]) {
  test(`rate-limit-headers fails every route on ${name}`, async (t) => {
    const { cli } = await startFixture(t, { rate: () => rate });
    const { stdout, code } = await cli(["drive", "rate-limit-headers"]);
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(stdout).data.checks.map((check) => ({ ok: check.ok, problems: check.problems })), Array(3).fill({ ok: false, problems: Array(3).fill(problems) }));
  });
}

test("rate-limit-headers reports a rising remaining in one window without failing", async (t) => {
  const reset = Math.floor(Date.now() / 1000) + 40;
  const { cli } = await startFixture(t, { rate: (index) => ({ remaining: 50 + index, reset }) });
  const { stdout, code } = await cli(["drive", "rate-limit-headers"]);
  assert.equal(code, 0, stdout);
  assert.deepEqual(JSON.parse(stdout).data.checks.map((check) => check.remainingIncreases), [2, 2, 2]);
});

test("the nightly workflow drives every area against production and cannot hide a failure", () => {
  const source = readFileSync(path.resolve(__dirname, "../.github/workflows/mcp-api-live-verify.yml"), "utf8");
  const workflow = yaml.load(source);
  const { drive } = workflow.jobs;
  assert.equal(workflow.on.schedule.length, 1);
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  assert.deepEqual(Object.keys(workflow.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.deepEqual([workflow.on.workflow_dispatch.inputs.post_deploy.type, workflow.on.workflow_dispatch.inputs.post_deploy.default], ["boolean", false]);
  assert.equal(drive.if, "github.ref == 'refs/heads/production'");
  assert.match(drive.strategy.matrix.exclude, /inputs\.post_deploy && '\[\{"area":"write-idempotency"\}\]' \|\| '\[\]'/);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(drive.strategy.matrix.area, [...AREAS, "write-idempotency"]);
  assert.equal(drive.strategy["fail-fast"], false);
  const driveStep = drive.steps.find((step) => step.env?.HYPERTASKS_JWT_TOKEN);
  assert.ok(driveStep && driveStep.run.includes('ht-verify-api drive "$AREA" --base-url https://app.hypertask.ai --out '));
  assert.ok(String(driveStep.env.HYPERTASKS_JWT_TOKEN).includes("HYPERTASK_HEALTH_USER_TOKEN"));
  assert.ok(drive.steps.every((step) => !step["continue-on-error"] && !String(step.run ?? "").includes("|| true")));
  assert.ok(!drive["continue-on-error"]);
});

test("a healthy production deploy starts the live checks only after the health verdict", () => {
  const { jobs } = yaml.load(readFileSync(path.resolve(__dirname, "../.github/workflows/prod-health.yml"), "utf8"));
  const starter = jobs["live-api-verify"];
  assert.equal(starter.needs, "health");
  for (const condition of ["github.event_name == 'push'", "needs.health.outputs.live == 'true'", "needs.health.result == 'success'"]) assert.ok(starter.if.includes(condition), condition);
  assert.deepEqual(starter.permissions, { actions: "write" });
  assert.match(starter.steps[0].run, /^gh workflow run mcp-api-live-verify\.yml .*--ref production -f post_deploy=true$/);
});
