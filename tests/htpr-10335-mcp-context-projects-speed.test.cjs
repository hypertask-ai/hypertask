const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const settle = () => new Promise((resolve) => setImmediate(resolve));
const jsonResponse = { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } };
const request = (query = "") => ({ nextUrl: { searchParams: new URLSearchParams(query) } });
const wrapper = (ctx) => ({ wrapMcpRoute: (handler) => handler, validateMcpRouteAuth: async () => ctx, checkMcpRouteRateLimit: async () => null });
const base = (prisma, ctx) => ({
  "next/server": jsonResponse,
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
  "@/lib/mcp/routeWrapper": wrapper(ctx),
  "@/lib/prisma": { default: prisma },
});
test("user context launches queries concurrently and joins relations", async () => {
  const started = [];
  const calls = {};
  const d = { user: deferred(), member: deferred(), project: deferred(), agent: deferred() };
  const prisma = {
    user: { findUnique: async (args) => { started.push("user"); calls.user = args; return d.user.promise; } },
    team: { findMany: async () => [{ id: "team-1", title: "Team" }] },
    member_Team: { findMany: async (args) => { started.push("member"); calls.member = args; return d.member.promise; } },
    project: { findMany: async (args) => { started.push("project"); calls.project = args; return d.project.promise; } },
    agent: { findMany: async (args) => { started.push("agent"); calls.agent = args; return d.agent.promise; } },
  };
  const { GET } = loadModule("src/lib/mcp/operations/user/context/operation.ts", {
    ...base(prisma, { user: { id: 6, email: "owner@example.test" }, agentId: null }),
    "@/lib/api/refusal": { refusalOf: () => null, refusalResponse: () => null }, "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}) },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => ({ status: 401 }) }, "@/hooks/useResendVerificationEmail": { useResendVerificationEmail: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectListingWhere: () => ({}) },
  });
  const pending = GET({});
  await settle();
  assert.deepEqual([...started].sort(), ["agent", "member", "project", "user"]);
  d.user.resolve({ accountId: "acct" });
  d.member.resolve([{ team: { id: "team-1", title: "Team" } }]);
  d.project.resolve([{ id: 15, title: "Board", description: null, name: "board", ownerId: 6, owner: null, status: "Normal", sections: [], section: [], labels: [], createdAt: new Date("2026-01-01"), _count: { members: 1, tasks: 2 } }]);
  d.agent.resolve([{ id: "agent-1", displayName: "Agent" }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(calls.member.relationLoadStrategy, "join");
  assert.equal(calls.project.relationLoadStrategy, "join");
  assert.equal(response.body.success, true);
  assert.deepEqual(response.body.teams, [{ id: "team-1", title: "Team" }]);
  assert.equal(response.body.projects[0].id, 15);
  assert.deepEqual(response.body.all_agents, [{ id: "agent-1", displayName: "Agent" }]);
  assert.equal(response.body.connected_agent, null);
});

test("project list joins relations and overlaps count with findMany", async () => {
  const started = [];
  const calls = {};
  const count = deferred();
  const list = deferred();
  const prisma = { project: {
    count: async (args) => { started.push("count"); calls.count = args; return count.promise; },
    findMany: async (args) => { started.push("findMany"); calls.list = args; return list.promise; },
  } };
  const { GET } = loadModule("src/lib/mcp/operations/projects/operation.ts", {
    ...base(prisma, { user: { id: 6 }, agentId: null }),
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectListingWhere: () => ({}) },
    "@/lib/mcp/listQuery": { normalizeTaskStatus: () => null, parseNumericCursor: () => null, projectRows: (rows) => rows },
    "@/lib/mcp/listParams": { parseSortOrderParam: () => "asc" },
    "@/lib/mcp/readListQuery": { readListQuery: () => ({ listQuery: null }) },
  });
  const pending = GET(request("limit=50"));
  await settle();
  assert.deepEqual([...started].sort(), ["count", "findMany"]);
  count.resolve(1);
  list.resolve([{ id: 15, title: "Board", description: null, name: "board", uniqueIdentifier: null, ownerId: 6, owner: null, status: "Normal", sections: [], section: [], labels: [], createdAt: new Date("2026-01-01"), teamId: "team-1", _count: { members: 1, tasks: 2 } }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(calls.list.relationLoadStrategy, "join");
  assert.equal(response.body.total, 1);
  assert.equal(response.body.projects[0].id, 15);
});

test("task context joins reads and launches post reads concurrently", async () => {
  const started = [];
  const calls = {};
  const d = { name: deferred(), related: deferred(), prs: deferred(), activities: deferred(), reused: deferred(), skill: deferred() };
  const mappedTask = { id: 42, ticketNumber: "HTPR-1", title: "Main", description: "", section: "Todo", labels: [], assignees: [], priority: null, dueDate: null, savedContent: [], parent_task: null, sub_tasks: [] };
  const prisma = {
    task: { findFirst: async (args) => { calls.task = args; return { id: 42, ticketNumber: "HTPR-1", title: "Main", description: "", pullRequests: [] }; } },
    comment: { count: async () => 1, findMany: async (args) => { if (!args.select.id) return []; calls.comments = args; return [{ id: 1, text: "hello", createdAt: new Date("2026-01-01"), agentDisplayName: null, agent: null, creator: { displayName: "Owner", email: "o@example.test" } }]; } },
    taskRelations: { findMany: async (args) => { calls.relations = args; return [{ sourceTaskId: 42, targetTaskId: 43, relationType: "RELATED", sourceTask: { id: 42 }, targetTask: { id: 43 } }]; } },
  };
  const { GET } = loadModule("src/lib/mcp/operations/tasks/context/operation.ts", {
    ...base(prisma, { user: { id: 6 }, agentId: null, teamScope: null }),
    "@prisma/client": { Prisma: { DbNull: Symbol("DbNull") } },
    "@/lib/mcp/skills/context": { getMcpSkillContext: () => { started.push("getMcpSkillContext"); return d.skill.promise; } },
    "@/lib/mcp/tasks/relatedTaskContext": { loadTaskAgentActivities: () => { started.push("loadTaskAgentActivities"); return d.activities.promise; }, mapRelatedTaskContext: () => { started.push("mapRelatedTaskContext"); return d.related.promise; }, relatedTaskContextSelect: () => ({}) },
    "@/lib/mcp/tasks/extractPrLinks": { extractPrLinks: () => [] },
    "@/lib/pullRequests/githubPullRequests": { derivePullRequestDisplayState: () => "open", parseGithubPullRequestUrl: () => null },
    "@/lib/pullRequests/taskPullRequests": { refreshTaskPullRequests: () => { started.push("refreshTaskPullRequests"); return d.prs.promise; } },
    "@/lib/mcp/tasks/mappers": { mapTaskToMcpGetResponse: () => mappedTask, taskMcpGetInclude: () => ({}) },
    "@/lib/mcp/tasks/resolveTask": { findReusedKeyCollisions: () => { started.push("findReusedKeyCollisions"); return d.reused.promise; }, findTaskByIdentifier: async () => ({ id: 42, projectId: 15 }), taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: () => { started.push("nameMovedTicketKeys"); return d.name.promise; } },
    "@/lib/mcp/agents": { mapVisibleMcpAgent: () => null, mcpVisibleAgentSelect: () => ({}) },
    "@/lib/agents/publicAgent": { resolvePublicAgentDisplayName: () => undefined },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  const pending = GET(request("ticket_number=HTPR-1"));
  await settle();
  assert.deepEqual([...started].sort(), ["findReusedKeyCollisions", "getMcpSkillContext", "loadTaskAgentActivities", "mapRelatedTaskContext", "nameMovedTicketKeys", "refreshTaskPullRequests"]);
  d.name.resolve([mappedTask]);
  d.related.resolve({ id: 43, title: "Related", section: "Todo", labels: [], assignees: [], sub_tasks: [] });
  d.prs.resolve([{ id: 1, repositoryOwner: "o", repositoryName: "r", number: 2, url: "https://github.com/o/r/pull/2", title: "PR", lifecycle: "open", checkState: "success", headSha: "abc", updatedAt: new Date("2026-01-01") }]);
  d.activities.resolve([]);
  d.reused.resolve([]);
  d.skill.resolve({ summary: "none", active_skills: [], instructions: "" });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(calls.task.relationLoadStrategy, "join");
  assert.equal(calls.comments.relationLoadStrategy, "join");
  assert.equal(calls.relations.relationLoadStrategy, "join");
  assert.equal(response.body.success, true);
  assert.equal(response.body.task.id, 42);
  assert.equal(response.body.relatedTasks[0].id, 43);
  assert.equal(response.body.relatedTasks[0].direction, "outgoing");
  assert.equal(response.body.skill_context.summary, "none");
  assert.equal(response.body.comments[0].author, "Owner");
});
