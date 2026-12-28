const assert = require("node:assert/strict");
const test = require("node:test");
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

const activeSections = [
  { id: 41, section_title: "Todo" },
  { id: 42, section_title: "Doing" },
];

function defaultsHarness({ project = { id: 15, section: activeSections }, projectGate, taskGate } = {}) {
  const calls = { project: [], task: [], section: [] };
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.project.push(args);
        await projectGate?.promise;
        return project;
      },
    },
    task: {
      findFirst: async (args) => {
        calls.task.push(args);
        await taskGate?.promise;
        return { id: args.where.sectionId * 10, ranking: `rank-${args.where.sectionId}` };
      },
    },
    section: {
      findFirst: async (args) => {
        calls.section.push(args);
        return null;
      },
    },
  };
  const { GET } = loadModule("src/app/api/tasks/createGlobally/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({ userId: 6, agentId: "agent-1", teamScope: null }),
    },
    "@/lib/auth/desktopCliTokenUser": {
      getDesktopCliTokenUser: async () => null,
      logDesktopCliAuthorization: () => {},
    },
    "@/utils/controllers/projects/getAllIncludes": {
      taskWriteAccessWhere: (userId, agentId) => ({ scope: `${userId}:${agentId}` }),
    },
    "@/utils/generateRank": { default: (before, after) => `${before ?? ""}|${after ?? ""}` },
    "@/lib/api/task-writes/appRoute": { appTaskWriteHandlers: () => ({}) },
    "@/lib/api/task-writes/read-query": {
      taskReadQuery: (request) => Object.fromEntries(new URL(request.url).searchParams),
    },
  });
  const get = (query) =>
    GET(new Request(`https://app.hypertask.ai/api/tasks/createGlobally?${new URLSearchParams(query)}`));
  return { calls, get };
}

test("task defaults overlap the project and requested section task reads", async () => {
  const projectGate = deferred();
  const taskGate = deferred();
  const { calls, get } = defaultsHarness({ projectGate, taskGate });
  const pending = get({ projectId: "15", sectionId: "42", position: "bottom" });
  await waitFor(() => [...calls.project, ...calls.task], 2);
  assert.deepEqual([calls.project.length, calls.task.length], [1, 1]);
  projectGate.resolve();
  taskGate.resolve();

  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { section: "Doing", ranking: "rank-42|", sectionId: 42 });
  assert.equal(calls.project[0].relationLoadStrategy, "join");
  assert.deepEqual(calls.project[0].select.section, {
    where: { visibility: true, deleted: false },
    orderBy: { ranking: "asc" },
    select: { id: true, section_title: true },
  });
  assert.deepEqual(calls.task, [
    {
      where: { sectionId: 42, projectId: 15, status: "Normal", project: { scope: "6:agent-1" } },
      orderBy: { ranking: "desc" },
      select: { id: true, ranking: true },
    },
  ]);
  assert.equal(calls.section.length, 0);
});

test("task defaults stay forbidden even when the overlapped task read finds a row", async () => {
  const { calls, get } = defaultsHarness({ project: null });
  const response = await get({ projectId: "15", sectionId: "42", position: "top" });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { message: "Forbidden" });
  assert.equal(calls.section.length, 0);
});

test("task defaults use the first active section when none is requested", async () => {
  const { calls, get } = defaultsHarness();
  const response = await get({ projectId: "15", position: "top" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { section: "Todo", ranking: "|rank-41", sectionId: 41 });
  assert.deepEqual(calls.task.map(({ where }) => where.sectionId), [41]);
  assert.equal(calls.section.length, 0);
});

test("task defaults discard the overlapped task when the requested section is not active", async () => {
  const { calls, get } = defaultsHarness();
  const response = await get({ projectId: "15", sectionId: "99", position: "top" });
  assert.deepEqual(await response.json(), { section: "Todo", ranking: "|rank-41", sectionId: 41 });
  assert.deepEqual(calls.task.map(({ where }) => where.sectionId), [99, 41]);
});

test("task defaults return 404 when the project has no active section", async () => {
  const { get } = defaultsHarness({ project: { id: 15, section: [] } });
  assert.equal((await get({ projectId: "15", sectionId: "42" })).status, 404);
});

const emailUser = { id: 7, displayName: "Person", email: "person@example.test" };

function membersHarness({
  access = { error: null },
  admin = true,
  accessGate,
  adminGate,
  postAddGate,
  user = { ...emailUser, members: [] },
  pendingInvite = null,
  addedMember = { id: 70 },
} = {}) {
  const started = [];
  const userCalls = [];
  const memberCalls = [];
  const prisma = {
    user: {
      findFirst: async (args) => {
        started.push("user");
        userCalls.push(args);
        return user;
      },
    },
    member: {
      findFirst: async (args) => {
        started.push("member");
        memberCalls.push(args);
        await postAddGate?.promise;
        return addedMember;
      },
    },
    invite: {
      findFirst: async () => {
        started.push("invite");
        await postAddGate?.promise;
        return pendingInvite;
      },
    },
  };
  const { POST } = loadModule("src/lib/mcp/operations/projects/[projectId]/members/operation.ts", {
    "next/server": {
      NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) },
    },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async () => ({ ok: true, body: { userToAdd: emailUser.email } }),
    },
    "@/lib/mcp/operationCrashReport": {
      reportMcpOperationCrash: (_request, error) => {
        throw error;
      },
    },
    "@/lib/flags": stubFlags({ "htpr-10265-agent-self-join": false }),
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => {
        started.push("access");
        await accessGate?.promise;
        return access;
      },
    },
    "@/utils/controllers/projects/isProjectAdmin": {
      default: async () => {
        started.push("admin");
        await adminGate?.promise;
        return admin;
      },
    },
    "@/utils/controllers/projects/getProjectMembers": { getProjectMembers: async () => ({}) },
    "@/lib/prisma": { default: prisma },
    "@/pages/api/invite/createInviteLink": {
      addMemberController: async () => {
        started.push("add");
        return { status: 200, json: {} };
      },
    },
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
  });
  const post = () => POST({}, { params: Promise.resolve({ projectId: "15" }) });
  return { started, userCalls, memberCalls, post };
}

test("MCP add member overlaps the access and admin checks", async () => {
  const accessGate = deferred();
  const adminGate = deferred();
  const { started, post } = membersHarness({ accessGate, adminGate });
  const pending = post();
  await waitFor(() => started, 2);
  assert.deepEqual([...started].sort(), ["access", "admin"]);
  accessGate.resolve();
  adminGate.resolve();
  assert.equal((await pending).status, 200);
});

test("MCP add member reports access errors before the admin refusal", async () => {
  for (const [status, message, expected] of [
    [403, "No access", "User does not have permission to add members to this project"],
    [404, "Project not found", "Project not found"],
  ]) {
    const { started, post } = membersHarness({ access: { error: { status, message } }, admin: false });
    const response = await post();
    assert.deepEqual([response.status, response.body.error], [status, expected]);
    assert.equal(started.includes("add"), false);
  }
  const { started, post } = membersHarness({ admin: false });
  const response = await post();
  assert.deepEqual(
    [response.status, response.body.error],
    [403, "Only the board owner or a project admin can add members"],
  );
  assert.equal(started.includes("add"), false);
});

test("MCP add member reads existing membership with the user and skips member lookups", async () => {
  const { userCalls, memberCalls, post } = membersHarness({ user: { ...emailUser, members: [{ id: 55 }] } });
  const response = await post();
  assert.deepEqual([response.status, response.body.status, response.body.member.id], [200, "already_member", 55]);
  assert.equal(userCalls[0].relationLoadStrategy, "join");
  assert.deepEqual(userCalls[0].select.members, {
    where: { projectId: 15, agentId: null },
    select: { id: true },
    take: 1,
  });
  assert.equal(memberCalls.length, 0);
});

test("MCP add member overlaps the invite and member lookups only after the add", async () => {
  const postAddGate = deferred();
  const { started, memberCalls, post } = membersHarness({ postAddGate });
  const pending = post();
  await waitFor(() => started, 6);
  assert.deepEqual(started.slice(2, 4), ["user", "add"]);
  assert.deepEqual(started.slice(4).sort(), ["invite", "member"]);
  postAddGate.resolve();
  const response = await pending;
  assert.deepEqual([response.status, response.body.status, response.body.member.id], [200, "added", 70]);
  assert.deepEqual(memberCalls, [
    { where: { projectId: 15, userId: 7, agentId: null }, select: { id: true } },
  ]);
});

test("MCP add member prefers a pending invite over the member row", async () => {
  const { post } = membersHarness({ pendingInvite: { id: "invite-1" } });
  const response = await post();
  assert.deepEqual([response.status, response.body.status, response.body.inviteId], [200, "pending_invite", "invite-1"]);
});

test("MCP add member skips the member lookup when the email has no user", async () => {
  const { memberCalls, post } = membersHarness({ user: null });
  assert.equal((await post()).status, 500);
  assert.equal(memberCalls.length, 0);
});
