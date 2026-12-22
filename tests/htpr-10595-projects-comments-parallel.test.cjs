const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const settle = () => new Promise((resolve) => setImmediate(resolve));
const request = (query) => ({ nextUrl: { searchParams: new URLSearchParams(query) }, headers: new Headers() });
const json = (body, init = {}) => ({ body, status: init.status ?? 200 });
const base = (prisma, ctx) => ({
  "next/server": { NextResponse: { json } },
  "@/lib/mcp/routeWrapper": {
    wrapMcpRoute: (handler) => handler, validateMcpRouteAuth: async () => ctx, checkMcpRouteRateLimit: async () => null,
    mcpRouteUnauthorizedResponse: async () => json({ success: false }, { status: 401 }), readMcpRouteJsonBody: async () => ({}),
  },
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
  "@/lib/prisma": { __esModule: true, default: prisma },
});

function projectsHarness() {
  const started = [];
  const calls = {};
  const gates = { count: deferred(), list: deferred() };
  const prisma = { project: {
    count: async (args) => { started.push("count"); calls.count = args; return gates.count.promise; },
    findMany: async (args) => { started.push("findMany"); calls.list = args; return gates.list.promise; },
  } };
  const { GET } = loadModule("src/lib/mcp/operations/projects/operation.ts", {
    ...base(prisma, { user: { id: 6 }, agentId: "agent-1", teamScope: { teamId: 3 } }),
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectListingWhere: (...args) => ({ listing: args }) },
    "@/lib/mcp/readListQuery": { readListQuery: () => ({ listQuery: null }) },
  });
  return { GET, started, calls, gates };
}

const projectRow = {
  id: 15, title: "Board", description: null, name: "board", uniqueIdentifier: "HT", ownerId: 6,
  owner: { id: 6, email: "p@e", displayName: null }, status: "Normal", sections: ["Todo"],
  section: [{ id: 1, section_title: "Todo" }], labels: [{ id: 2, value: null }],
  createdAt: new Date("2026-01-01T00:00:00.000Z"), teamId: null, _count: { members: 2, tasks: 7 },
};

test("projects GET starts findMany before count resolves and keeps the response", async () => {
  const h = projectsHarness();
  const pending = h.GET(request("limit=1&search=bo"));
  await settle();
  assert.deepEqual(h.started, ["count", "findMany"]);
  h.gates.list.resolve([projectRow]);
  await settle();
  h.gates.count.resolve(4);
  const res = await pending;
  const where = {
    status: "Normal",
    OR: [
      { title: { contains: "bo", mode: "insensitive" } },
      { name: { contains: "bo", mode: "insensitive" } },
      { description: { contains: "bo", mode: "insensitive" } },
    ],
    AND: [{ listing: [6, "agent-1", { teamId: 3 }] }],
  };
  assert.deepEqual(h.calls.count, { where });
  assert.deepEqual(h.calls.list.where, where);
  assert.equal(h.calls.list.take, 1);
  assert.equal(h.calls.list.skip, 0);
  assert.equal(h.calls.list.relationLoadStrategy, "join");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    success: true,
    projects: [{
      id: 15, title: "Board", description: undefined, name: "board", uniqueIdentifier: "HT", ownerId: 6,
      owner: { id: 6, email: "p@e", displayName: undefined }, memberCount: 2, taskCount: 7,
      defaultSections: ["Todo"], sections: [{ id: 1, section_title: "Todo" }], labels: [{ id: 2, name: "" }],
      status: "Normal", createdAt: "2026-01-01T00:00:00.000Z", teamId: null,
    }],
    total: 4,
    limit: 1,
    offset: 0,
    nextCursor: "15",
  });
});

function commentsHarness() {
  const started = [];
  const calls = { agentFindMany: [] };
  const gates = { count: deferred(), list: deferred() };
  const prisma = {
    comment: {
      count: async (args) => { started.push("count"); calls.count = args; return gates.count.promise; },
      findMany: async (args) => { started.push("findMany"); calls.list = args; return gates.list.promise; },
    },
    agent: { findMany: async (args) => { calls.agentFindMany.push(args); return []; } },
  };
  const skillContext = { summary: "s", active_skills: [], instructions: "" };
  const { GET } = loadModule("src/lib/mcp/operations/comments/operation.ts", {
    ...base(prisma, { user: { id: 6, email: "person@example.test" }, agentId: null, teamScope: null }),
    "@/lib/flags": stubFlags({}),
    "@prisma/client": { Prisma: { DbNull: Symbol("DbNull") } },
    "@/lib/mcp/tasks/resolveTask": { validateTaskIdentifier: () => ({ valid: true }), findTaskByIdentifier: async () => ({ id: 42, projectId: 15 }), taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/readListQuery": { readListQuery: () => ({ listQuery: null }) },
    "@/lib/mcp/listQuery": { assertKnownProjectionFields: () => {}, ListQueryParseError: class extends Error {}, parseNumericCursor: () => null, parseUpdatedSince: () => null, projectRows: (rows) => rows },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/skills/context": { getMcpSkillContext: async () => skillContext },
    "@/lib/mcp/comments/reactionResponse": { commentReactionInclude: {}, mapMcpCommentReaction: (reaction) => reaction, reactionAgentIds: () => [] },
    "@/lib/mcp/agents": { mapVisibleMcpAgent: () => undefined, mcpVisibleAgentSelect: () => ({}), getMcpSessionAgentSummary: () => undefined },
    "@/lib/agents/publicAgent": { overlayDurableAgentDisplayName: (mapped) => mapped },
    "@/lib/mcp/comments/activityMetadata": { withActivityMetadata: (comment) => comment },
    "@/lib/mcp/comments/contentPresence": { hasVisibleContent: () => true },
    "@/lib/agents/writing": {}, "@/lib/agents/writingEnforcement": {}, "@/lib/planLimits": {}, "@/lib/mcp/idempotency/idempotencyStore": {},
    "@/lib/media/inlineAgentImages.server": {}, "@/utils/controllers/urls/extractUrlsFromContent": {}, "@/utils/controllers/comments/processMentions": {},
    "@/utils/controllers/comments/createCommentService": {}, "@/utils/controllers/comments/agentInvocationCorrelation": {}, "@/lib/mcp/tasks/services": {},
    "@/lib/realtime/server": {}, "@/utils/helperFunctions/sanitizeRichHtml": {}, "@/utils/helperFunctions/multiPages": {}, "@/lib/mcp/normalizeBlockHtml": {},
    "@/utils/helperFunctions/markdownToHtml": {}, "@/lib/mcp/fieldError": {}, "@/lib/mcp/tasks/validators": {}, "@/lib/mcp/agents/scopes": {},
    "@/lib/mcp/boards/links": {}, "./agentChatterRouting": { COMMENT_KINDS: [], parseCommentKind: () => null, routeComment: () => null }, "./agentLog": {},
  });
  return { GET, started, calls, gates, skillContext };
}

const commentRow = (editedByAgentId) => ({
  id: 11, text: "hi", commentText: "hi", createdAt: new Date("2026-01-01T00:00:00.000Z"), editedAt: null, kind: null,
  editedByUserId: null, editedByAgentId, creatorId: 6, creator: { id: 6, email: "p@e", displayName: "P" },
  attachments: [], reactions: [], agentDisplayName: null, agent: null, activity: null,
});

test("comments GET starts findMany before count resolves and skips the agent read on an empty page", async () => {
  const h = commentsHarness();
  const pending = h.GET(request("task_id=42"));
  await settle();
  assert.deepEqual(h.started, ["count", "findMany"]);
  h.gates.list.resolve([]);
  await settle();
  h.gates.count.resolve(0);
  const res = await pending;
  assert.equal(h.calls.count.where.taskId, 42);
  assert.deepEqual(h.calls.list.where, h.calls.count.where);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { success: true, skill_context: h.skillContext, comments: [], total: 0, limit: 50, offset: 0, nextCursor: null });
  assert.equal(h.calls.agentFindMany.length, 0);
});

test("comments GET still reads agents once when a comment names an editing agent", async () => {
  const h = commentsHarness();
  const pending = h.GET(request("task_id=42"));
  await settle();
  h.gates.list.resolve([commentRow("agent-9")]);
  h.gates.count.resolve(1);
  const res = await pending;
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.deepEqual(res.body.comments.map((comment) => comment.id), [11]);
  assert.equal(h.calls.agentFindMany.length, 1);
  assert.deepEqual(h.calls.agentFindMany[0].where, { id: { in: ["agent-9"] } });
});
