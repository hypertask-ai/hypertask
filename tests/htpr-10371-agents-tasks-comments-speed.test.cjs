const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { load } = require("./task-route-loader.cjs");
const { loadRoute, commentFixture } = require("./helpers/comment-list-route.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(check, count) {
  for (let i = 0; i < 20 && check() < count; i += 1) await settle();
}

async function runAgentsGet({ access, created, initialIds = [] }) {
  const calls = { ensure: 0, agentReads: 0 };
  const prisma = {
    team: { findFirst: async () => ({ id: "team" }) },
    agent: {
      findMany: async () => {
        calls.agentReads += 1;
        return initialIds.map((id) => ({
          id,
          createdAt: new Date("2026-01-01"),
          revokedAt: null,
          heartbeatAt: null,
          mcpTokenJti: null,
          mcpTokenExpiresAt: null,
          permissions: null,
          byokApiKeys: [],
          members: [],
          userId: 6,
          displayName: "Agent",
          visibility: "TEAM",
          photoURL: null,
          runtimeType: "EXTERNAL",
          prompt: null,
        }));
      },
    },
    comment: { groupBy: async () => [] },
    oAuthAuthorizationCode: { findMany: async () => [] },
  };
  const route = loadModule("src/app/api/agents/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/flags": {
      ...stubFlags({}),
      isOwnerOrQaUserId: async () => true,
    },
    "@/lib/agents/crossTeam": {
      crossTeamAgentsEnabled: async () => false,
      ownerTeamWhere: (id) => ({ OR: [{ googleAccount: { userId: id } }] }),
    },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null },
    "@/lib/mcp/auth": {},
    "@/utils/controllers/agents/boardMembers": {},
    "@/utils/controllers/agents/teamScope": { getAgentTeamId: () => "team" },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => access },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": {
      ensureDefaultTeamAgent: async () => {
        calls.ensure += 1;
        return { id: created ? "seeded" : "existing", created };
      },
    },
  });
  const response = await route.GET({ headers: {}, url: "https://example.test/api/agents?teamId=team" });
  return { response, calls };
}

test("agents GET re-fetches agents only after seeding and skips ensure and agents on 403", async () => {
  const seeded = await runAgentsGet({ access: true, created: true, initialIds: [] });
  assert.equal(seeded.response.status, 200);
  assert.equal(seeded.calls.ensure, 1);
  assert.equal(seeded.calls.agentReads, 2);

  const existing = await runAgentsGet({ access: true, created: false, initialIds: ["existing"] });
  assert.equal(existing.response.status, 200);
  assert.equal(existing.calls.ensure, 1);
  assert.equal(existing.calls.agentReads, 1);

  const race = await runAgentsGet({ access: true, created: false, initialIds: [] });
  assert.equal(race.response.status, 200);
  assert.equal(race.calls.ensure, 1);
  assert.equal(race.calls.agentReads, 2);

  const denied = await runAgentsGet({ access: false, created: false, initialIds: [] });
  assert.equal(denied.response.status, 403);
  assert.equal(denied.calls.ensure, 0);
  assert.equal(denied.calls.agentReads, 0);
});

test("MCP comments GET joins relations on the comment list query", async () => {
  const route = loadRoute([commentFixture({ id: 11 })]);
  const response = await route.get({ task_id: "100", project_id: "15" });
  assert.equal(response.status, 200);
  assert.equal(route.getQuery().relationLoadStrategy, "join");
});

test("MCP single task GET runs post-reads in one wave and overlaps skill context with summary scrub", async () => {
  const started = [];
  const d = {
    previous: deferred(),
    counts: deferred(),
    collisions: deferred(),
    prs: deferred(),
    skill: deferred(),
    scrub: deferred(),
  };
  const task = {
    id: 42,
    projectId: 15,
    ticketNumber: "HTPR-10368",
    uniqueIndex: 10368,
    title: "Speed task",
    description: "Body",
    pullRequests: [{ id: 1 }],
    Task_Summary: [{ content: "Stored summary", updatedAt: null, createdAt: new Date("2026-01-01T00:00:00.000Z") }],
  };
  const prisma = {
    task: { findMany: async () => [task] },
  };
  const operation = load("src/lib/mcp/operations/tasks/operation.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@prisma/client": { Prisma: { DbNull: Symbol("DbNull") } },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6, email: "person@example.test" }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
      mcpRouteUnauthorizedResponse: async () => ({ status: 401 }),
    },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/prisma": { default: prisma },
    "@/lib/identity": { userIdSchema: { parse: (value) => value } },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { ["getProject" + "Where"]: () => ({}) },
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}), mapVisibleMcpAgent: () => undefined },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/mcp/tasks/mappers": {
      mcpTaskLabelSelect: {},
      mapTaskAssignee: (assignee) => assignee,
      mapTaskDescriptionContent: () => "",
      mapMcpTaskLabel: ({ label }) => ({ id: label.id, name: label.value || "" }),
      taskMcpGetInclude: () => ({}),
      mapTaskToMcpGetResponse: (row) => ({ id: row.id, title: row.title, description: row.description }),
    },
    "@/lib/mcp/tasks/resolveTask": {
      taskIdentifierErrorResponse: () => null,
      findTaskByIdentifier: async () => null,
      findReusedKeyCollisions: () => {
        started.push("collisions");
        return d.collisions.promise;
      },
    },
    "@/lib/mcp/tasks/previousTicketNumbers": {
      previousTicketNumbersFor: () => {
        started.push("previous");
        return d.previous.promise;
      },
      withPreviousTicketNumbers: (row) => row,
    },
    "@/utils/controllers/tasks/userCommentCounts": {
      userCommentCountsByTaskId: () => {
        started.push("comments");
        return d.counts.promise;
      },
    },
    "@/lib/pullRequests/taskPullRequests": {
      refreshTaskPullRequests: () => {
        started.push("prs");
        return d.prs.promise;
      },
    },
    "@/lib/tasks/redactWaitingActivities": {
      scrubStoredTaskSummary: () => {
        started.push("scrub");
        return d.scrub.promise;
      },
    },
    "@/lib/mcp/skills/context": {
      getMcpSkillContext: () => {
        started.push("skill");
        return d.skill.promise;
      },
    },
    "@/lib/mcp/pagination/cursor": { encodeCursor: () => null, decodeCursor: () => null },
    "@/lib/mcp/priorityFilter": { parsePriorityFilter: () => [] },
    "@/lib/mcp/listQuery": {
      ASSIGNED_TO_FILTER_MESSAGE: "",
      hasPrWhere: () => null,
      normalizeTaskStatus: (value) => value,
      parseTaskStatusParam: () => "Normal",
      parseAssigneeFilter: () => ({ ok: false }),
      parseFields: () => [],
      parseNumericCursor: () => null,
      parseSectionNot: () => [],
      parseUpdatedSince: () => null,
      projectRows: (rows) => rows,
      resolveListLimit: (_listQuery, limit) => limit,
      withTaskPresentation: (row) => row,
    },
    "@/lib/mcp/readListQuery": { readListQuery: () => ({ listQuery: null }) },
    "@/lib/mcp/listParams": {
      findIdParamOutOfRange: () => null,
      findParamWithNulByte: () => null,
      idOutOfRangeMessage: () => "",
      parseSectionFilter: () => ({ section: null, sectionId: undefined }),
      parseSortOrderParam: () => "desc",
    },
    "@/lib/doneColumns": { isDoneColumn: () => false },
    "@/lib/mcp/boards/columnRole": { columnRole: () => "" },
    "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: async () => new Map() },
  });

  const pending = operation.GET({
    nextUrl: { searchParams: new URLSearchParams("ticket_number=HTPR-10368&include_ai_summary=true") },
  });
  await waitFor(() => started.length, 4);
  assert.deepEqual([...started].sort(), ["collisions", "comments", "previous", "prs"]);
  d.previous.resolve(undefined);
  d.counts.resolve(new Map());
  d.collisions.resolve([]);
  d.prs.resolve([{ id: 1 }]);
  await waitFor(() => started.length, 6);
  assert.deepEqual([...started].slice(4).sort(), ["scrub", "skill"]);
  d.skill.resolve({ summary: "none", active_skills: [], instructions: "" });
  d.scrub.resolve("Redacted summary");
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.deepEqual(response.body.tasks[0].skill_context, { summary: "none", active_skills: [], instructions: "" });
  assert.deepEqual(response.body.tasks[0].ai_summary, {
    content: "Redacted summary",
    updated_at: "2026-01-01T00:00:00.000Z",
  });
});
