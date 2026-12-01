const assert = require("node:assert/strict");
const test = require("node:test");

const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const plan = (actions) => ({ ...binding, actions, expect: [], authorFamilies: ["grok"], verifierModel: "deepseek/deepseek-v4.1-flash" });
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
const action = (path) => ({ op: "api", method: "POST", path, body: listTools, expectStatus: 200, expectText: "tools" });

test("a plan may call POST /mcp and nothing else outside /api/", async () => {
  const { parsePlan } = await load();
  assert.deepEqual(parsePlan(JSON.stringify({ actions: [action("/mcp")], expect: [], reason: "" })).actions[0], action("/mcp"));
  for (const path of ["/evil", "/mcp/extra", "/sse", "/mcpx"]) {
    assert.throws(() => parsePlan(JSON.stringify({ actions: [action(path)], expect: [], reason: "" })), /path is not on this app/, path);
  }
});

test("POST /mcp carries the bearer and the Streamable HTTP headers", async () => {
  const { runPlan } = await load();
  const calls = [];
  const page = { request: { async fetch(url, options) { calls.push({ url, options }); return { status: () => 200, async text() { return '{"result":{"tools":[]}}'; } }; } } };
  const run = await runPlan({ page, plan: plan([action("/mcp")]), base: "http://127.0.0.1:3100", projectId: "4", taskId: "7", bearer: "smoke-token", shotsDir: "/tmp", navigations: [] });
  assert.equal(run.steps[0].ok, true);
  assert.deepEqual(calls, [{
    url: "http://127.0.0.1:3100/mcp",
    options: {
      method: "POST",
      headers: { Authorization: "Bearer smoke-token", Accept: "application/json, text/event-stream", "Content-Type": "application/json" },
      maxRedirects: 0,
      failOnStatusCode: false,
      data: listTools,
    },
  }]);
});

test("a run refuses to call /mcp/extra even when the plan skipped parsing", async () => {
  const { runPlan } = await load();
  const page = { request: { async fetch() { throw new Error("fetched"); } } };
  const run = await runPlan({ page, plan: plan([action("/mcp/extra")]), base: "http://127.0.0.1:3100", projectId: "4", taskId: "7", bearer: "smoke-token", shotsDir: "/tmp", navigations: [] });
  assert.equal(run.steps[0].ok, false);
  assert.match(run.steps[0].error, /path is not on this app/);
});

test("/mcp grounds only against the App Router route handler", () => {
  const { routeIn } = require("../scripts/lib/pstack-ground.cjs");
  const paths = ["src/app/mcp/route.ts", "src/app/project/page.tsx", "src/app/api/mcp/tasks/[id]/route.ts"];
  assert.equal(routeIn(paths, "/mcp"), true);
  assert.equal(routeIn(paths.slice(1), "/mcp"), false);
  assert.equal(routeIn(paths, "/unknown"), false);
  assert.equal(routeIn(paths, "/project"), true);
  assert.equal(routeIn(["src/app/api/mcp/route.ts"], "/mcp"), false);
});

test("POST /mcp covers the MCP route and the server files it reaches", async () => {
  const { coverageRoots } = await load();
  const journeyLib = require("../scripts/lib/pstack-journeys.cjs");
  const texts = {
    "src/app/mcp/route.ts": "import { mcpHandler } from '@/lib/mcp-server/handler'\nexport { mcpHandler as GET, mcpHandler as POST, mcpHandler as DELETE }",
    "src/lib/mcp-server/handler.ts": "import { tools } from './tools'\nexport const mcpHandler = tools",
    "src/lib/mcp-server/tools.ts": "export const tools = []",
    "src/app/feed/route.ts": "export async function GET() {}",
  };
  const options = { sources: Object.keys(texts), readSource: (file) => texts[file] ?? "" };
  const files = ["src/lib/mcp-server/tools.ts"];
  const covered = (actions) => coverageRoots({ ...options, journeys: [{ actions }] });
  assert.deepEqual(journeyLib.journeyRoots(options).map((entry) => entry.file), ["src/app/mcp/route.ts"]);
  const roots = covered([action("/mcp")]);
  assert.deepEqual(roots.map((entry) => entry.file), ["src/app/mcp/route.ts"]);
  const unmapped = journeyLib.uncoveredFiles({ files, surfaces: roots, readSource: options.readSource });
  assert.deepEqual(unmapped, []);
  assert.equal(journeyLib.uncoveredPassGate("PASS", { unmapped }).verdict, "PASS");
  for (const miss of [[{ op: "goto", path: "/mcp" }], [{ ...action("/mcp"), method: "GET" }], [action("/api/mcp")]]) {
    assert.deepEqual(journeyLib.uncoveredFiles({ files, surfaces: covered(miss), readSource: options.readSource }), files);
  }
});
