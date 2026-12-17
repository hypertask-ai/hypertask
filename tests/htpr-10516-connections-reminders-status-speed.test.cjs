const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const makeResponse = () => ({ statusCode: 0, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test("connections list uses DISTINCT ON raw query and keeps fallback", async () => {
  const raw = [];
  let findManyCalls = 0;
  const row = { client_id: "c1", client_name: "Client", createdAt: new Date("2026-01-01T00:00:00Z"), lastAuthorized: new Date("2026-01-02T00:00:00Z"), owner_id: 6, agent_id: "a1", agent_display_name: "Agent" };
  const prisma = { $queryRaw: async (strings, ...values) => { raw.push({ text: strings.join(""), values }); return [row]; }, oAuthAuthorizationCode: { findMany: async () => { findManyCalls += 1; return []; } } };
  const GET = loadModule("src/app/api/connections/list/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 6 } }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/lib/prisma": { default: prisma },
  }).GET;
  const res = await GET({ headers: new Headers() });
  assert.equal(findManyCalls, 0);
  assert.equal(raw.length, 1);
  assert.match(raw[0].text, /SELECT DISTINCT ON \(ac\."client_id"\)/);
  assert.match(raw[0].text, /ORDER BY latest\."lastAuthorized" DESC/);
  assert.deepEqual(raw[0].values, [6]);
  assert.deepEqual(res.body.connections, [{ client_id: "c1", client_name: "Client", createdAt: row.createdAt, lastAuthorized: row.lastAuthorized, enabled: true, is_owner: true, connected_via_agent: true, agent_display_name: "Agent" }]);

  const fallbackCalls = [];
  const fallbackPrisma = { oAuthAuthorizationCode: { findMany: async (args) => { fallbackCalls.push(args); return [{ client_id: "c2", client: { client_name: "Fallback", createdAt: row.createdAt, owner_id: 7 }, agent_id: null, agent: null, createdAt: row.lastAuthorized }]; } } };
  const FallbackGET = loadModule("src/app/api/connections/list/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 6 } }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/lib/prisma": { default: fallbackPrisma },
  }).GET;
  const fallbackRes = await FallbackGET({ headers: new Headers() });
  assert.equal(fallbackCalls.length, 1);
  assert.equal(fallbackCalls[0].distinct[0], "client_id");
  assert.equal(fallbackRes.body.connections[0].client_id, "c2");
  assert.equal(fallbackRes.body.connections[0].is_owner, false);
});

test("reminders getAll joins relations", async () => {
  let query;
  const handler = loadModule("src/pages/api/reminders/getAll.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({ ownerId: 6 }) },
    "@/lib/flags": stubFlags({ "htpr-10381-reminders-trash-filter": false }),
    "@/lib/flags/definitions/htpr-10381-reminders-trash-filter": { HTPR_10381_REMINDERS_TRASH_FILTER_FLAG: "htpr-10381-reminders-trash-filter" },
    "@/lib/prisma": { default: { reminder: { findMany: async (args) => { query = args; return []; } } } },
  }).default;
  const res = makeResponse();
  await handler({ headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(query.relationLoadStrategy, "join");
});

test("statusUpdate runs one joined task scan and derives capped recently moved in memory", async () => {
  const windowStart = new Date("2026-01-10T00:00:00Z");
  const priorStart = new Date("2026-01-01T00:00:00Z");
  const tasks = Array.from({ length: 65 }, (_, index) => ({
    id: index + 1,
    ticketNumber: `HTPR-${1000 + index}`,
    title: `Task ${index}`,
    createdAt: priorStart,
    updatedAt: priorStart,
    sectionChangedAt: new Date(windowStart.getTime() + index * 60000),
    lastCommentAt: null,
    section: "Todo",
    status: "Normal",
    assignees: [],
  }));
  tasks.push({ ...tasks[0], id: 999, ticketNumber: "HTPR-OLD", sectionChangedAt: new Date("2025-12-01T00:00:00Z") });
  const taskQueries = [];
  let prompt = "";
  const mod = loadModule("src/utils/controllers/reports/statusUpdate.ts", {
    "@/lib/net/downloadWithoutBrotli": { downloadWithoutBrotli: async () => [] },
    "@/app/api/ai/_lib/modelProvider": {
      resolveAiModel: () => ({}),
      configureAiModelUsage: () => {},
      providerOptionsForAiModel: () => ({}),
      aiUsageProviderForCredential: () => "gateway",
    },
    "@/app/api/ai/_lib/byokKeys": {
      getAiDefaultModelContext: async () => ({ haiku55Enabled: false }),
      resolveAutomaticAiModel: () => ({}),
      getTeamGatewayApiKey: async () => "key",
    },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15, title: "Board", name: "Board", staleWarnDays: 7, staleHotDays: 14, team: { id: "t", aiProviderSettings: {} }, section: [], owner: { id: 6, displayName: "Owner", email: "o@test" }, members: [] }) },
      task: { findMany: async (args) => { taskQueries.push(args); return tasks; } },
      comment: { groupBy: async () => [] },
    } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/velocity": {
      buildVelocityReport: () => ({}),
      resolveVelocityRange: () => ({ key: "7d", label: "7d" }),
      velocityVerdict: () => "steady",
      velocityWindow: () => ({ priorStart, windowStart }),
    },
    "@/lib/doneColumns": { doneColumnTitles: () => new Set(), isDoneByName: () => false },
    "@/utils/controllers/reports/reportService": {
      createReport: async () => {},
      getReport: async () => null,
      getReportUrl: () => "/report",
      updateReport: async () => {},
      ReportValidationError: class extends Error {},
    },
    "@/lib/systemModelLadder": { resolveSystemModel: () => ({ model: "m", provider: "gateway" }) },
    "@/utils/helperFunctions/escapeHtml": { escapeHtml: (value) => value },
    ai: { Output: { object: () => ({}) }, generateText: async (args) => { prompt = args.prompt; return { output: { headline: "Head", shipped: [], inFlight: [], risks: [] } }; } },
  });
  const result = await mod.generateStatusUpdateReport({ projectId: 15, userId: 6, actingAgentId: null, teamScope: null, range: "7d" });
  assert.equal(result.headline, "Head");
  assert.equal(taskQueries.length, 1);
  assert.equal(taskQueries[0].relationLoadStrategy, "join");
  assert.equal(taskQueries[0].select.ticketNumber, true);
  assert.equal(taskQueries[0].select.title, true);
  const lines = prompt.split("<tickets>")[1].split("</tickets>")[0].trim().split("\n");
  assert.equal(lines.length, 60);
  assert.match(lines[0], /HTPR-1064/);
  assert.match(lines[59], /HTPR-1005/);
  assert.ok(!lines.some((line) => line.includes("HTPR-OLD")));
});
