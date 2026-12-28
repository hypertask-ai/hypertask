const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync, readdirSync } = require("node:fs");
const path = require("node:path");
const { journeyIds, pagesForFiles } = require("../scripts/lib/pstack-journeys.cjs");

const pages = [
  {
    name: "boards-and-views",
    text: "Board drawings live in `src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx`.\n" +
      "Board routes are `src/app/[...boardURL]/page.tsx`.\n" +
      "- `calendar-control-state` With `htpr-9101-calendar-control-state` on, the Filter button is named Filter.\n" +
      "Open `/api/invite/reSendInvite` to resend an invite.\n",
  },
  {
    name: "login",
    text: "Sign in at `/login`. Flags live in `src/lib/flags/definitions/` and never change a page the person sees.\n",
  },
  {
    name: "inbox",
    text: "Notifications land here from `src/app/api/queues/inboxReminder/route.ts`.\n",
  },
];

test("a changed flag definition selects the page whose sub-feature or flag key it names", () => {
  const chosen = pagesForFiles({ files: ["src/lib/flags/definitions/htpr-9101-calendar-control-state.ts"], pages });
  assert.deepEqual(chosen.map((item) => item.page), ["boards-and-views"]);
  assert.equal(chosen[0].score, 4);
});

test("a changed flag definition selects a page that lists only the slug", () => {
  const chosen = pagesForFiles({ files: ["src/lib/flags/definitions/htpr-9000-calendar-control-state.ts"], pages });
  assert.deepEqual(chosen.map((item) => item.page), ["boards-and-views"]);
});

test("a flag key in the diff selects the page that names it", () => {
  const chosen = pagesForFiles({ files: ["src/utils/controllers/projects/rename.ts"], diff: "+ if (flags.htpr-9101-calendar-control-state)", pages });
  assert.deepEqual(chosen.map((item) => item.page), ["boards-and-views"]);
});

test("a shared flag directory scores nothing, so an unrelated page is not selected", () => {
  assert.deepEqual(pagesForFiles({ files: ["src/lib/flags/definitions/htpr-9999-unknown-thing.ts"], pages }), []);
});

test("a shared src directory scores nothing", () => {
  assert.deepEqual(pagesForFiles({ files: ["src/utils/controllers/whatever.ts"], pages }), []);
});

test("a named source path and a named API path both select the page", () => {
  assert.deepEqual(pagesForFiles({ files: ["src/app/[...boardURL]/page.tsx"], pages }).map((item) => item.page), ["boards-and-views"]);
  assert.deepEqual(pagesForFiles({ files: ["src/app/api/queues/inboxReminder/route.ts"], pages }).map((item) => item.page), ["inbox"]);
  assert.deepEqual(pagesForFiles({ files: ["src/pages/api/invite/reSendInvite.ts"], pages }).map((item) => item.page), ["boards-and-views"]);
});

test("a specific component directory selects its page and scores two", () => {
  const chosen = pagesForFiles({ files: ["src/components/PageComponents/Kanban/KanbanSectionComponents/column.tsx"], pages });
  assert.deepEqual(chosen.map((item) => item.page), ["boards-and-views"]);
  assert.equal(chosen[0].score, 2);
});

test("a source path named verbatim scores three", () => {
  const chosen = pagesForFiles({ files: ["src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx"], pages });
  assert.deepEqual(chosen.map((item) => item.page), ["boards-and-views"]);
  assert.equal(chosen[0].score, 3);
});

test("a generic basename never selects a page", () => {
  const generic = [{ name: "themes", text: "Every page.tsx and route.ts draws this." }];
  assert.deepEqual(pagesForFiles({ files: ["src/app/settings/page.tsx"], pages: generic }), []);
  assert.deepEqual(pagesForFiles({ files: ["package.json", "README.md", "tsconfig.json"], pages: generic }), []);
});

test("a feature-named component file selects its page by name", () => {
  const named = [{ name: "calendar", text: "The card is `calendar-control-state.tsx`." }];
  assert.deepEqual(pagesForFiles({ files: ["src/components/calendar-control-state.tsx"], pages: named }).map((item) => item.page), ["calendar"]);
});

test("pages carry a score and are ordered by it, then by name", () => {
  const chosen = pagesForFiles({ files: ["src/lib/flags/definitions/htpr-9101-calendar-control-state.ts", "src/app/api/queues/inboxReminder/route.ts"], pages });
  assert.deepEqual(chosen.map((item) => item.page), ["boards-and-views", "inbox"]);
});

test("a test file alone never selects a page", () => {
  const tested = [
    { name: "agent-runs", text: "Verification: `tests/agent-runs.test.cjs` covers the run timeline.\n" },
    { name: "billing-and-plans", text: "Verification: `tests/billing-and-plans.test.cjs` covers checkout.\n" },
  ];
  assert.deepEqual(pagesForFiles({ files: ["tests/agent-runs.test.cjs", "tests/billing-and-plans.test.cjs"], pages: tested }), []);
});

test("a page that names a test keeps working when the source beside it changes", () => {
  const tested = [{ name: "inbox", text: "Notifications land here from `src/app/api/queues/inboxReminder/route.ts`.\n`tests/inbox.test.cjs` covers it.\n" }];
  assert.deepEqual(pagesForFiles({ files: ["tests/inbox.test.cjs"], pages: tested }), []);
  assert.deepEqual(pagesForFiles({ files: ["src/app/api/queues/inboxReminder/route.ts"], pages: tested }).map((item) => item.page), ["inbox"]);
});

test("a change to script paths matches no area", () => {
  const tooling = [
    { name: "activation-analytics", text: "Drive the area with `bash scripts/heavy-job.sh node scripts/pstack-verifier.mjs` and `scripts/lib/pstack-journeys.cjs`.\n" },
    { name: "agent-rooms", text: "Fixtures live in `tests/fixtures/rooms` and `tests/agent-rooms.test.cjs`.\n" },
  ];
  assert.deepEqual(pagesForFiles({ files: ["scripts/generate-radius-baseline.mjs", "scripts/prove-radius-rule.mjs"], pages: tooling }), []);
  assert.deepEqual(pagesForFiles({ files: ["scripts/generate-radius-baseline.mjs", "tests/style-guide-eslint-rules.test.cjs"], pages: tooling }), []);
  assert.deepEqual(pagesForFiles({ files: ["src/lib/api/task-writes/create-global.ts"], diff: "+  if (flags.htpr-9106-save-limit) return;\n", pages: tooling }), []);
});

test("a mixed app and scripts/verify-qa change matches no feature-map area", () => {
  const dir = path.join(__dirname, "../.claude/skills/verify-qa/reference/feature-map");
  const mapped = readdirSync(dir)
    .filter((name) => name.endsWith(".md") && name !== "INDEX.md")
    .map((name) => ({ name: name.slice(0, -3), text: readFileSync(path.join(dir, name), "utf8") }));
  assert.ok(mapped.length > 0);
  assert.deepEqual(pagesForFiles({ files: ["scripts/verify-qa", "src/lib/unrelated.ts"], pages: mapped }), []);
});

test("a mixed app and tooling change selects only the app area", () => {
  const mapped = [
    ...pages,
    { name: "tooling", text: "Run scripts/task-writer-eval.cjs and scripts/lib/pstack-journeys.cjs. Test tests/inbox.test.cjs. Also task-writer-eval.cjs and scripts/lib/." },
  ];
  const files = ["scripts/task-writer-eval.cjs", "scripts/lib/pstack-journeys.cjs", "scripts/lib/unrelated.cjs", "tests/inbox.test.cjs"];
  assert.deepEqual(pagesForFiles({ files, pages: mapped }), []);
  assert.deepEqual(pagesForFiles({ files: [...files, "src/app/api/queues/inboxReminder/route.ts"], pages: mapped }), [{ page: "inbox", score: 3 }]);
});

test("a flag-looking test filename is not a flag key, a changed flag line still is", () => {
  const flags = [{ name: "save-limits", text: "With `htpr-9106-save-limit` on, a save stops at the agent deadline.\n" }];
  const header = "diff --git a/tests/htpr-9106-save-limit.test.cjs b/tests/htpr-9106-save-limit.test.cjs\n--- a/tests/htpr-9106-save-limit.test.cjs\n+++ b/tests/htpr-9106-save-limit.test.cjs\n@@ -1 +1 @@\n-const budget = 30;\n+const budget = 60;\n";
  assert.deepEqual(pagesForFiles({ files: [], diff: header, pages: flags }), []);
  assert.deepEqual(pagesForFiles({ files: [], diff: "+  if (flags.htpr-9106-save-limit) return;\n", pages: flags }).map((item) => item.page), ["save-limits"]);
});

test("an app change that matches no page returns nothing, so the run falls back", () => {
  assert.deepEqual(pagesForFiles({ files: ["src/lib/api/task-writes/create-global.ts"], diff: "htpr-9106-save-limit", pages }), []);
});

test("journeys pair one area id per matched page with one change id", () => {
  assert.deepEqual(journeyIds({ pages: ["boards-and-views", "inbox"] }), ["area:boards-and-views", "area:inbox", "change:primary"]);
  assert.deepEqual(journeyIds({ pages: [], bugfix: true }), ["change:repro"]);
});

const loadVerifier = () => import("../scripts/pstack-verifier.mjs");
const mcpBinding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const mcpPlan = (actions) => ({ ...mcpBinding, actions, expect: [], authorFamilies: ["grok"], verifierModel: "deepseek/deepseek-v4.1-flash" });
const mcpListTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
const mcpAction = (apiPath) => ({ op: "api", method: "POST", path: apiPath, body: mcpListTools, expectStatus: 200, expectText: "tools" });

test("a plan may call POST /mcp and nothing else outside /api/", async () => {
  const { parsePlan } = await loadVerifier();
  assert.deepEqual(parsePlan(JSON.stringify({ actions: [mcpAction("/mcp")], expect: [], reason: "" })).actions[0], mcpAction("/mcp"));
  for (const apiPath of ["/evil", "/mcp/extra", "/sse", "/mcpx"]) {
    assert.throws(() => parsePlan(JSON.stringify({ actions: [mcpAction(apiPath)], expect: [], reason: "" })), /path is not on this app/, apiPath);
  }
});

test("POST /mcp carries the bearer and the Streamable HTTP headers", async () => {
  const { runPlan } = await loadVerifier();
  const calls = [];
  const page = { request: { async fetch(url, options) { calls.push({ url, options }); return { status: () => 200, async text() { return '{"result":{"tools":[]}}'; } }; } } };
  const run = await runPlan({ page, plan: mcpPlan([mcpAction("/mcp")]), base: "http://127.0.0.1:3100", projectId: "4", taskId: "7", bearer: "smoke-token", shotsDir: "/tmp", navigations: [] });
  assert.equal(run.steps[0].ok, true);
  assert.deepEqual(calls, [{
    url: "http://127.0.0.1:3100/mcp",
    options: {
      method: "POST",
      headers: { Authorization: "Bearer smoke-token", Accept: "application/json, text/event-stream", "Content-Type": "application/json" },
      maxRedirects: 0,
      failOnStatusCode: false,
      data: mcpListTools,
    },
  }]);
});

test("a run refuses to call /mcp/extra even when the plan skipped parsing", async () => {
  const { runPlan } = await loadVerifier();
  const page = { request: { async fetch() { throw new Error("fetched"); } } };
  const run = await runPlan({ page, plan: mcpPlan([mcpAction("/mcp/extra")]), base: "http://127.0.0.1:3100", projectId: "4", taskId: "7", bearer: "smoke-token", shotsDir: "/tmp", navigations: [] });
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
  const { coverageRoots } = await loadVerifier();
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
  const roots = covered([mcpAction("/mcp")]);
  assert.deepEqual(roots.map((entry) => entry.file), ["src/app/mcp/route.ts"]);
  const unmapped = journeyLib.uncoveredFiles({ files, surfaces: roots, readSource: options.readSource });
  assert.deepEqual(unmapped, []);
  assert.equal(journeyLib.uncoveredPassGate("PASS", { unmapped }).verdict, "PASS");
  for (const miss of [[{ op: "goto", path: "/mcp" }], [{ ...mcpAction("/mcp"), method: "GET" }], [mcpAction("/api/mcp")]]) {
    assert.deepEqual(journeyLib.uncoveredFiles({ files, surfaces: covered(miss), readSource: options.readSource }), files);
  }
});
