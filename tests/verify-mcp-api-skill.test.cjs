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
const AREAS = ["rest-tasks-boards", "mcp-tools", "auth-oauth", "code-mode"];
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

function fixture() {
  const json = (res, status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/.well-known/oauth-protected-resource") return json(res, 200, { resource: "http://fixture/mcp", authorization_servers: ["https://app.hypertask.ai"] });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, { jsonrpc: "2.0", error: { code: -32001, message: "Authentication required." }, id: null }, { "www-authenticate": 'Bearer realm="hypertask-mcp", error="invalid_token", resource_metadata="http://fixture/.well-known/oauth-protected-resource"' });
    if (url.searchParams.get("sort_order") === "invalid") return json(res, 400, { success: false, error: "sort_order must be asc or desc" });
    const timing = { "server-timing": `total;dur=4.2;desc="${TOKEN}"` };
    if (url.pathname === "/api/mcp/projects") return json(res, 200, { success: true, projects: [{ id: 1, name: TOKEN }] }, timing);
    if (url.pathname === "/api/mcp/tasks") return json(res, 200, { success: true, tasks: [{ id: 2, title: TOKEN }] }, timing);
    if (url.pathname === "/api/mcp/tasks/mine") return json(res, 200, { success: true, total: 0, overdue_total: 0, board_count: 0, returned: 0, truncated: false, boards: [] });
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { id, method, params } = JSON.parse(raw);
    const lean = url.searchParams.get("mode") === "code" || req.headers["x-mcp-mode"] === "code";
    const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "hyperTask", version: "1.0.0" } }
      : method === "tools/list" ? { tools: (lean ? ["hypertask_code_search", "hypertask_code_execute"] : ["hypertask_tasks", "hypertask_code_search", "hypertask_code_execute"]).map((name) => ({ name, description: TOKEN, inputSchema: { type: "object" } })) }
      : params.name === "hypertask_code_search" ? { structuredContent: { tools: [{ name: "hypertask_tasks" }] }, content: [{ type: "text", text: "{}" }] }
      : { structuredContent: { result: 2 }, content: [{ type: "text", text: JSON.stringify({ result: 2 }) }] };
    json(res, 200, { jsonrpc: "2.0", id, result }, { "mcp-protocol-version": params?.protocolVersion ?? "2025-11-25" });
  });
}

test("ht-verify-api proves every area against a loopback fixture without leaking the token", async (t) => {
  const server = fixture();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const out = mkdtempSync(path.join(os.tmpdir(), "ht-verify-api-"));
  const cli = (args, token = TOKEN) => promisify(execFile)(bin, [...args, "--base-url", `http://127.0.0.1:${server.address().port}`, "--out", out], { env: { ...process.env, HYPERTASKS_JWT_TOKEN: token } }).then((r) => ({ ...r, code: 0 }), (e) => e);
  for (const args of [["doctor"], ...AREAS.map((area) => ["drive", area])]) {
    const { stdout, code } = await cli(args);
    assert.ok(!stdout.includes(TOKEN), args.join(" "));
    const result = JSON.parse(stdout);
    assert.equal(result.ok, true, stdout);
    assert.equal(code, 0);
    assert.ok(!readFileSync(result.evidence, "utf8").includes(TOKEN), result.evidence);
    if (args[1] === "code-mode") assert.ok(result.data.checks.some((check) => check.executed === true), stdout);
  }
  assert.deepEqual(readdirSync(out).sort(), ["doctor", ...AREAS].map((name) => `${name}.json`).sort());
  const refused = await cli(["drive", "rest-tasks-boards"], "wrong-token");
  assert.equal(refused.code, 1);
  assert.equal(JSON.parse(refused.stdout).ok, false);
});
