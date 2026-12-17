const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");

function createModule(prisma) {
  return load("src/utils/controllers/projects/create.ts", {
    "@/lib/planLimits": { assertBoardRoom: async () => {}, isPlanLimitReachedError: () => false },
    "@/lib/telemetry/savedWork": { enqueueBoardCreated: async () => "board-key", processAnalyticsIntentSoon: () => {} },
    "@prisma/client": { LogType: { Board: "Board" }, Status: { Normal: "Normal" } },
    "../logs/createLog": { default: () => {} },
    "@/models/model": {},
    "@/lib/prisma": { default: prisma },
    "@/lib/projectPrefix": { normalizeProjectPrefix: v => v, suggestProjectPrefix: () => "BRD" },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { buildDefaultTitle: () => "Default" },
    "@/utils/helperFunctions/Views/FilterHelperFunctions": { defaultFilterSettings: { matchFilters: [] } },
    "./boardQuota": { isBoardLimitReached: async () => false, FREE_BOARD_LIMIT_MESSAGE: "limit" },
  });
}

test("projects/create narrows user lookup, joins board update/upsert, overlaps default view writes and narrows prefix checks", async () => {
  const calls = { user: [], update: [], upsert: [], lastUsed: [], viewUpdate: [], findFirst: [] };
  const events = [];
  const delay = () => new Promise(resolve => setTimeout(resolve, 5));
  const prisma = {
    user: { findUnique: async args => { calls.user.push(args); return { id: 6, accountId: "acc" }; } },
    team: { findFirst: async () => ({ googleAccountId: "acc" }) },
    project: {
      findFirst: async args => { calls.findFirst.push(args); return null; },
      create: async ({ data }) => ({ ...data, id: 15 }),
      update: async args => { calls.update.push(args); return { id: 15, uniqueIdentifier: "BRD", owner: { displayName: "User" }, team: { title: "Team" } }; },
    },
    project_View: {
      upsert: async args => {
        calls.upsert.push(args);
        return { id: 1, default_view_id: null, project: { section: [] } };
      },
      update: async args => {
        events.push("viewUpdate:start");
        await delay();
        calls.viewUpdate.push(args);
        events.push("viewUpdate:end");
      },
    },
    view: { create: async () => ({ id: 7, title: "Default" }) },
    view_Last_Used: {
      upsert: async args => {
        events.push("lastUsed:start");
        await delay();
        calls.lastUsed.push(args);
        events.push("lastUsed:end");
      },
    },
    $executeRaw: async () => {},
    $transaction: async callback => callback(prisma),
  };
  const mod = createModule(prisma);
  const result = await mod.default(6, "Board", "team-1", "acc", "BRD");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(result.status, 200);
  assert.deepEqual(calls.user[0].select, { id: true, accountId: true });
  assert.equal(calls.update[0].relationLoadStrategy, "join");
  assert.equal(calls.upsert[0].relationLoadStrategy, "join");
  const starts = ["lastUsed:start", "viewUpdate:start"].map(e => events.indexOf(e));
  const ends = ["lastUsed:end", "viewUpdate:end"].map(e => events.indexOf(e));
  assert.ok(starts.every(i => i !== -1) && Math.max(...starts) < Math.min(...ends));

  const txCalls = [];
  const tx = {
    $executeRaw: async () => {},
    project: {
      findFirst: async args => { txCalls.push(args); return null; },
      update: async () => {},
    },
  };
  assert.equal(await mod.updateUniqueIdentifier("team-1", "Board", 15, tx), "BRD");
  assert.deepEqual(txCalls[0].select, { id: true });
});

function draftFixtures(prisma) {
  return load("src/lib/mcp/operations/drafts/[draft_id]/operation.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: fn => fn,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/auth/session": {}, "@/lib/auth/slimUserCookie": {},
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/comments/createCommentService": {},
    "@/utils/controllers/urls/extractUrlsFromContent": { persistUrlsForComment: async () => {}, persistUrlsForDescription: async () => {} },
  });
}

test("draft update joins its lookup and update", async () => {
  const calls = { findUnique: [], update: [] };
  const draft = {
    id: 1, taskId: 42, userId: 6, type: "Description", content: "Old", updatedAt: new Date(),
    user: { id: 6, email: "a@b.test", displayName: "User" },
    task: { projectId: 15, project: { ownerId: 6, members: [] } },
  };
  const prisma = {
    drafts: {
      findUnique: async args => { calls.findUnique.push(args); return draft; },
      update: async args => { calls.update.push(args); return { ...draft, ...args.data, task: { ticketNumber: "B-1" } }; },
    },
  };
  const { PATCH } = draftFixtures(prisma);
  const request = new NextRequest("http://localhost/api/mcp/drafts/1", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "New" }) });
  assert.equal((await PATCH(request, { params: Promise.resolve({ draft_id: "1" }) })).status, 200);
  assert.equal(calls.findUnique[0].relationLoadStrategy, "join");
  assert.equal(calls.update[0].relationLoadStrategy, "join");
});

test("draft publish joins its lookup", async () => {
  const calls = [];
  const draft = {
    id: 1, taskId: 42, userId: 6, type: "Comment", content: "Body", updatedAt: new Date(),
    user: { id: 6, email: "a@b.test", displayName: "User" },
    task: { projectId: 15, project: { ownerId: 6, members: [] } },
  };
  const prisma = {
    drafts: { findUnique: async args => { calls.push(args); return draft; }, delete: async () => ({}) },
    task: { findUnique: async () => ({ userId: 6 }) }, user: { findUnique: async () => ({ id: 6, email: "a@b.test", displayName: "User", photoURL: null }) },
  };
  const { POST } = load("src/lib/mcp/operations/drafts/[draft_id]/publish/operation.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/agents/writing": { AgentWritingError: class extends Error {}, agentWritingDetails: () => ({}) },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: fn => fn,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} }, "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/auth/session": { signSession: () => "", SESSION_COOKIE: "ht_session" },
    "@/lib/auth/slimUserCookie": { slimUserForCookie: v => v },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => ({ id: 9 }) },
    "@/utils/controllers/urls/extractUrlsFromContent": { persistUrlsForComment: async () => {}, persistUrlsForDescription: async () => {} },
  });
  const request = new NextRequest("http://localhost/api/mcp/drafts/1/publish", { method: "POST" });
  assert.equal((await POST(request, { params: Promise.resolve({ draft_id: "1" }) })).status, 200);
  assert.equal(calls[0].relationLoadStrategy, "join");
});
