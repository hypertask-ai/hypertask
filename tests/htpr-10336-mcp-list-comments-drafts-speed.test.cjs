const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const settle = () => new Promise((resolve) => setImmediate(resolve));
const request = (query) => ({ nextUrl: { searchParams: new URLSearchParams(query) } });
const json = (body, init = {}) => ({ body, status: init.status ?? 200 });
const base = (prisma, ctx = { user: { id: 6, email: "person@example.test" }, agentId: null, teamScope: null }) => ({
  "next/server": { NextResponse: { json } },
  "@/lib/mcp/routeWrapper": {
    wrapMcpRoute: (handler) => handler, validateMcpRouteAuth: async () => ctx, checkMcpRouteRateLimit: async () => null,
    mcpRouteUnauthorizedResponse: async () => json({ success: false }, { status: 401 }), readMcpRouteJsonBody: async () => ({}),
  },
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
  "@/lib/prisma": { default: prisma },
  "@/lib/mcp/idempotency/idempotentResponse": {},
  "@/lib/flags": stubFlags({}),
  "@/lib/mcp/tasks/resolveTask": { validateTaskIdentifier: () => ({ valid: true }), findTaskByIdentifier: async () => ({ id: 42, projectId: 15 }), taskIdentifierErrorResponse: () => null },
});

test("MCP comments GET runs count, list and all four post-reads concurrently and keeps the response shape", async () => {
  const started = [];
  const d = { count: deferred(), list: deferred(), waiting: deferred(), reactions: deferred(), agentLog: deferred(), skill: deferred() };
  const calls = {};
  const row = { id: 11, text: "hi", commentText: "hi", createdAt: new Date("2026-01-01T00:00:00.000Z"), editedAt: null, kind: null, editedByUserId: null, editedByAgentId: null, creatorId: 6, creator: { id: 6, email: "p@e", displayName: "P" }, attachments: [], reactions: [], agentDisplayName: null, agent: null, activity: null };
  const prisma = { comment: {
    count: async (args) => { calls.count = args; started.push("count"); return d.count.promise; },
    findMany: async (args) => { calls.findMany = args; started.push("findMany"); return d.list.promise; },
  } };
  const { GET } = loadModule("src/lib/mcp/operations/comments/operation.ts", {
    ...base(prisma),
    "@prisma/client": { Prisma: { DbNull: Symbol("DbNull") } },
    "@/lib/mcp/readListQuery": { readListQuery: () => ({ listQuery: null }) },
    "@/lib/mcp/listQuery": { assertKnownProjectionFields: () => {}, ListQueryParseError: class extends Error {}, parseNumericCursor: () => null, parseUpdatedSince: () => null, projectRows: (rows) => rows },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/tasks/redactWaitingActivities": { withPublicWaitingActivities: () => { started.push("waiting"); return d.waiting.promise; } },
    "@/lib/mcp/comments/visibleReactionAgents": { loadVisibleReactionAgents: () => { started.push("reactions"); return d.reactions.promise; } },
    "@/lib/agentRuns/taskAgentLog": { loadTaskAgentLog: () => { started.push("agentLog"); return d.agentLog.promise; } },
    "@/lib/mcp/skills/context": { getMcpSkillContext: () => { started.push("skill"); return d.skill.promise; } },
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
  const pending = GET(request("task_id=42&include_activity=true"));
  await settle();
  assert.deepEqual([...started].sort(), ["count", "findMany"]);
  d.count.resolve(3);
  d.list.resolve([row]);
  await settle();
  assert.deepEqual([...started.slice(2)].sort(), ["agentLog", "reactions", "skill", "waiting"]);
  d.waiting.resolve([row]);
  d.reactions.resolve(new Map());
  d.agentLog.resolve([]);
  d.skill.resolve({ summary: "s", active_skills: [], instructions: "" });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.total, 3);
  assert.equal(response.body.limit, 50);
  assert.equal(response.body.offset, 0);
  assert.equal(response.body.comments[0].id, 11);
  assert.equal(response.body.comments[0].text, "hi");
  assert.deepEqual(response.body.skill_context, { summary: "s", active_skills: [], instructions: "" });
  assert.deepEqual(response.body.agent_activity, []);
  assert.equal(calls.count.where.taskId, 42);
  assert.equal(calls.findMany.where.taskId, 42);
});

test("MCP drafts GET joins one-to-one relations and keeps the response shape", async () => {
  const calls = {};
  const prisma = { drafts: { findMany: async (args) => { calls.drafts = args; return [{ id: 5, taskId: 42, type: "Comment", content: "hello", updatedAt: new Date("2026-01-01T00:00:00.000Z"), task: { ticketNumber: "HTPR-42" }, user: { id: 6, email: "p@e", displayName: "P" } }]; } } };
  const { GET } = loadModule("src/lib/mcp/operations/drafts/operation.ts", base(prisma));
  const response = await GET(request("task_id=42&project_id=15"));
  assert.equal(response.status, 200);
  assert.equal(calls.drafts.relationLoadStrategy, "join");
  assert.deepEqual(response.body, {
    success: true,
    drafts: [{ id: 5, taskId: 42, ticketNumber: "HTPR-42", draftType: "comment", text: "hello", status: "Draft", updatedAt: "2026-01-01T00:00:00.000Z", createdBy: { id: 6, email: "p@e", displayName: "P" } }],
  });
});
