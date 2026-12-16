const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(check, count) {
  for (let i = 0; i < 20 && check().length < count; i += 1) await settle();
}

function nextResponse() {
  return {
    json: (body, init = {}) => ({ body, status: init.status ?? 200 }),
  };
}

test("getProjectMembers uses slim select on owner and members with joined loading", async () => {
  const calls = [];
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.push(args);
        return {
          owner: { id: 6, displayName: "Owner", email: "owner@example.test" },
          members: [
            { user: { id: 7, displayName: "Member", email: "member@example.test" } },
          ],
        };
      },
    },
  };
  const { getProjectMembers } = loadModule(
    "src/utils/controllers/projects/getProjectMembers.ts",
    {
      "@/lib/prisma": { default: prisma },
      "@/utils/controllers/agents/boardMembers": {
        getBoardAgentMembers: async () => [],
      },
    },
  );
  const result = await getProjectMembers(15, undefined, 6);
  const args = calls[0];
  assert.equal(Object.hasOwn(args, "include"), false);
  assert.equal(args.relationLoadStrategy, "join");
  assert.deepEqual(args.select.owner.select, {
    id: true,
    displayName: true,
    email: true,
  });
  assert.deepEqual(args.select.members.where, { agentId: null });
  assert.equal(Object.hasOwn(args.select.members, "include"), false);
  assert.deepEqual(args.select.members.select.user.select, {
    id: true,
    displayName: true,
    email: true,
  });
  assert.equal(Object.hasOwn(args.select.members.select.user, "include"), false);
  assert.equal(result.error, null);
  assert.deepEqual(result.members, [
    { id: 6, displayName: "Owner", email: "owner@example.test" },
    { id: 7, displayName: "Member", email: "member@example.test" },
  ]);
});

test("labels GET overlaps access validation with label read and hides labels on denial", async () => {
  const started = [];
  const accessGate = deferred();
  const labelsGate = deferred();
  const prisma = {
    label: {
      findMany: (args) => {
        started.push("labels");
        assert.deepEqual(args, {
          where: { projectId: 15 },
          select: { id: true, value: true },
          orderBy: { value: "asc" },
        });
        return labelsGate.promise;
      },
    },
  };
  const { GET } = loadModule(
    "src/lib/mcp/operations/projects/[projectId]/labels/operation.ts",
    {
      "next/server": { NextResponse: nextResponse() },
      "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
      "@/lib/mcp/operationCrashReport": {
        reportMcpOperationCrash: (_request, error) => {
          throw error;
        },
      },
      "@/lib/mcp/routeWrapper": {
        wrapMcpRoute: (handler) => handler,
        validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
        checkMcpRouteRateLimit: async () => null,
        readMcpRouteJsonBody: async () => ({ ok: true, body: {} }),
      },
      "@/lib/mcp/auth": { createUnauthorizedResponse: () => null },
      "@/lib/prisma": { default: prisma },
      "@/lib/mcp/tasks/services": {
        validateProjectAccess: () => {
          started.push("access");
          return accessGate.promise;
        },
      },
      "@/lib/realtime/server": { broadcastBoardChange: () => {} },
      "@/lib/mcp/readListQuery": {
        readListQuery: () => ({ listQuery: null }),
        tryApplyCollectionQuery: () => null,
      },
      "@/lib/flags": stubFlags({}),
    },
  );
  const pending = GET(
    { nextUrl: { searchParams: new URLSearchParams("") } },
    { params: Promise.resolve({ projectId: "15" }) },
  );
  await waitFor(() => started, 2);
  assert.deepEqual([...started].sort(), ["access", "labels"]);
  accessGate.resolve({ error: { status: 403, message: "Forbidden" } });
  labelsGate.resolve([{ id: 1, value: "Secret" }]);
  const response = await pending;
  assert.equal(response.status, 403);
  assert.equal(response.body.success, false);
  assert.equal(response.body.error, "Forbidden");
  assert.equal(Object.hasOwn(response.body, "labels"), false);
});

test("members GET overlaps access validation with member read and hides members on denial", async () => {
  const started = [];
  const accessGate = deferred();
  const membersGate = deferred();
  const prisma = {};
  const { GET } = loadModule(
    "src/lib/mcp/operations/projects/[projectId]/members/operation.ts",
    {
      "next/server": { NextResponse: nextResponse() },
      "@/lib/mcp/routeWrapper": {
        wrapMcpRoute: (handler) => handler,
        validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
        checkMcpRouteRateLimit: async () => null,
        readMcpRouteJsonBody: async () => ({ ok: true, body: {} }),
      },
      "@/lib/mcp/operationCrashReport": {
        reportMcpOperationCrash: (_request, error) => {
          throw error;
        },
      },
      "@/lib/flags": stubFlags({ "htpr-10265-agent-self-join": false }),
      "@/lib/mcp/tasks/services": {
        validateProjectAccess: () => {
          started.push("access");
          return accessGate.promise;
        },
      },
      "@/utils/controllers/projects/getProjectMembers": {
        getProjectMembers: (projectId, excludeUserId, requestingUserId) => {
          started.push(`members:${projectId}:${excludeUserId}:${requestingUserId}`);
          return membersGate.promise;
        },
      },
      "@/lib/prisma": { default: prisma },
      "@/pages/api/invite/createInviteLink": { addMemberController: async () => ({}) },
      "@/utils/controllers/agents/boardMembers": {
        addAgentToBoard: async () => ({ ok: true }),
        addAgentToBoardAsSelf: async () => ({ ok: true }),
      },
      "@/utils/controllers/members/addExistingUserToProject": {
        addExistingUserToProject: async () => ({ ok: true }),
      },
      "@/lib/mcp/agents/delegatedAccess": {
        AgentBoardInviteScopeError: class extends Error {},
        assertAgentBoardInviteScope: async () => {},
        checkAgentBoardDelegation: async () => null,
      },
      "@/lib/mcp/agents/scopes": { requireRole: async () => null },
      "@/utils/controllers/projects/isProjectAdmin": { default: async () => false },
      "@/lib/mcp/projects/addMemberTarget": {
        mcpAddedMemberResponse: () => ({}),
        mcpPendingInviteResponse: () => ({}),
        resolveMcpAddMemberTarget: () => ({ kind: "invalid", reason: "invalid" }),
      },
    },
  );
  const pending = GET(
    {},
    { params: Promise.resolve({ projectId: "15" }) },
  );
  await waitFor(() => started, 2);
  assert.deepEqual([...started].sort(), ["access", "members:15:undefined:6"]);
  accessGate.resolve({ error: { status: 403, message: "Forbidden" } });
  membersGate.resolve({
    members: [{ id: 7, displayName: "Secret", email: "secret@example.test" }],
    error: null,
  });
  const response = await pending;
  assert.equal(response.status, 403);
  assert.equal(response.body.success, false);
  assert.equal(Object.hasOwn(response.body, "members"), false);
});

test("getBoardHygiene joins project reads, overlaps flag with counts, and skips all reads on denial", async () => {
  const started = [];
  const projectCalls = [];
  const flagGate = deferred();
  const countGate = deferred();
  const openGate = deferred();
  const staleGate = deferred();
  let projectFound = true;
  const prisma = {
    project: {
      findFirst: (args) => {
        projectCalls.push(args);
        started.push("project");
        if (!projectFound) return Promise.resolve(null);
        return Promise.resolve({
          id: 15,
          section: [
            { id: 1, section_title: "Todo", isDone: null, wipLimit: 4 },
            { id: 2, section_title: "Done", isDone: true, wipLimit: null },
          ],
          labels: [],
          project_view: { allViews: [] },
        });
      },
    },
    task: {
      count: () => {
        started.push("count");
        return countGate.promise;
      },
      groupBy: (args) => {
        if (args.where.updatedAt) {
          started.push("stale");
          return staleGate.promise;
        }
        started.push("open");
        return openGate.promise;
      },
    },
  };
  const { getBoardHygiene } = loadModule(
    "src/utils/controllers/projects/hygiene.ts",
    {
      "@/lib/flags": stubFlags({
        "htpr-7975-column-work-limits": () => {
          started.push("flag");
          return flagGate.promise;
        },
      }),
      "@/lib/prisma": { default: prisma },
      "./getAllIncludes": {
        getProjectWhere: () => ({ ownerId: 6 }),
      },
    },
  );
  const pending = getBoardHygiene(15, 6, null, null);
  await waitFor(() => started, 5);
  assert.deepEqual([...started].sort(), ["count", "flag", "open", "project", "stale"]);
  assert.equal(projectCalls[0].relationLoadStrategy, "join");
  flagGate.resolve(true);
  countGate.resolve(10);
  openGate.resolve([{ sectionId: 1, _count: { _all: 9 } }]);
  staleGate.resolve([{ sectionId: 1, _count: { _all: 2 } }]);
  const report = await pending;
  assert.equal(report.untaggedOpenTickets, 10);
  assert.equal(report.columns[0].wipLimit, 4);
  started.length = 0;
  projectFound = false;
  assert.equal(await getBoardHygiene(15, 6, null, null), null);
  assert.deepEqual(started, ["project"]);
});
