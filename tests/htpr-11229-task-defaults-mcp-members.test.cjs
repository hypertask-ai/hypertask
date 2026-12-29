const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const deferred = () => Promise.withResolvers();
const waitFor = async (list, count) => {
  for (let i = 0; i < 20 && list().length < count; i += 1) await new Promise((r) => setImmediate(r));
};
const activeSections = [{ id: 41, section_title: "Todo" }, { id: 42, section_title: "Doing" }];

function defaultsHarness({ project = { id: 15, section: activeSections }, projectGate, taskGate } = {}) {
  const calls = { project: [], task: [], section: [] };
  const prisma = {
    project: { findFirst: async (args) => { calls.project.push(args); await projectGate?.promise; return project; } },
    task: { findFirst: async (args) => { calls.task.push(args); await taskGate?.promise; return { id: args.where.sectionId * 10, ranking: `rank-${args.where.sectionId}` }; } },
    section: { findFirst: async (args) => { calls.section.push(args); return null; } },
  };
  const { GET } = loadModule("src/app/api/tasks/createGlobally/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_r, run) => run() },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6, agentId: "agent-1", teamScope: null }) },
    "@/lib/auth/desktopCliTokenUser": { getDesktopCliTokenUser: async () => null, logDesktopCliAuthorization: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: (u, a) => ({ scope: `${u}:${a}` }) },
    "@/utils/generateRank": { default: (b, a) => `${b ?? ""}|${a ?? ""}` },
    "@/lib/api/task-writes/appRoute": { appTaskWriteHandlers: () => ({}) },
    "@/lib/api/task-writes/read-query": { taskReadQuery: (r) => Object.fromEntries(new URL(r.url).searchParams) },
  });
  return { calls, get: (q) => GET(new Request(`https://app.hypertask.ai/api/tasks/createGlobally?${new URLSearchParams(q)}`)) };
}

test("task defaults overlap project and requested section task reads with zero section queries", async () => {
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
  assert.deepEqual(calls.project[0].select.section, { where: { visibility: true, deleted: false }, orderBy: { ranking: "asc" }, select: { id: true, section_title: true } });
  assert.deepEqual(calls.task, [{ where: { sectionId: 42, projectId: 15, status: "Normal", project: { scope: "6:agent-1" } }, orderBy: { ranking: "desc" }, select: { id: true, ranking: true } }]);
  assert.equal(calls.section.length, 0);
});

test("task defaults preserve 403, 404, default-first, and inactive-section fallback behavior", async () => {
  assert.equal((await defaultsHarness({ project: null }).get({ projectId: "15", sectionId: "42", position: "top" })).status, 403);
  assert.equal((await defaultsHarness({ project: { id: 15, section: [] } }).get({ projectId: "15", sectionId: "42" })).status, 404);
  const first = defaultsHarness();
  assert.deepEqual(await (await first.get({ projectId: "15", position: "top" })).json(), { section: "Todo", ranking: "|rank-41", sectionId: 41 });
  assert.deepEqual(first.calls.task.map(({ where }) => where.sectionId), [41]);
  const fallback = defaultsHarness();
  assert.deepEqual(await (await fallback.get({ projectId: "15", sectionId: "99", position: "top" })).json(), { section: "Todo", ranking: "|rank-41", sectionId: 41 });
  assert.deepEqual(fallback.calls.task.map(({ where }) => where.sectionId), [99, 41]);
});

const emailUser = { id: 7, displayName: "Person", email: "person@example.test" };

function membersHarness({ access = { error: null }, admin = true, accessGate, adminGate, postAddGate, user = { ...emailUser, members: [] }, pendingInvite = null, addedMember = { id: 70 } } = {}) {
  const started = [];
  const userCalls = [];
  const memberCalls = [];
  const prisma = {
    user: { findFirst: async (args) => { started.push("user"); userCalls.push(args); return user; } },
    member: { findFirst: async (args) => { started.push("member"); memberCalls.push(args); await postAddGate?.promise; return addedMember; } },
    invite: { findFirst: async () => { started.push("invite"); await postAddGate?.promise; return pendingInvite; } },
  };
  const { POST } = loadModule("src/lib/mcp/operations/projects/[projectId]/members/operation.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (h) => h, validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }), checkMcpRouteRateLimit: async () => null, readMcpRouteJsonBody: async () => ({ ok: true, body: { userToAdd: emailUser.email } }) },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_r, e) => { throw e; } },
    "@/lib/flags": stubFlags({ "htpr-10265-agent-self-join": false }),
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => { started.push("access"); await accessGate?.promise; return access; } },
    "@/utils/controllers/projects/isProjectAdmin": { default: async () => { started.push("admin"); await adminGate?.promise; return admin; } },
    "@/utils/controllers/projects/getProjectMembers": { getProjectMembers: async () => ({}) },
    "@/lib/prisma": { default: prisma },
    "@/pages/api/invite/createInviteLink": { addMemberController: async () => { started.push("add"); return { status: 200, json: {} }; } },
    "@/utils/controllers/agents/boardMembers": { addAgentToBoard: async () => ({ ok: true }), addAgentToBoardAsSelf: async () => ({ ok: true }) },
    "@/utils/controllers/members/addExistingUserToProject": { addExistingUserToProject: async () => ({ ok: true }) },
    "@/lib/mcp/agents/delegatedAccess": { AgentBoardInviteScopeError: class extends Error {}, assertAgentBoardInviteScope: async () => {}, checkAgentBoardDelegation: async () => null },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
  });
  return { started, userCalls, memberCalls, post: () => POST({}, { params: Promise.resolve({ projectId: "15" }) }) };
}

test("MCP add member overlaps access and admin checks and keeps access error precedence", async () => {
  const accessGate = deferred();
  const adminGate = deferred();
  const h = membersHarness({ accessGate, adminGate });
  const pending = h.post();
  await waitFor(() => h.started, 2);
  assert.deepEqual([...h.started].sort(), ["access", "admin"]);
  accessGate.resolve();
  adminGate.resolve();
  assert.equal((await pending).status, 200);
  for (const [status, message, expected] of [
    [403, "No access", "User does not have permission to add members to this project"],
    [404, "Project not found", "Project not found"],
  ]) {
    const denied = membersHarness({ access: { error: { status, message } }, admin: false });
    const res = await denied.post();
    assert.deepEqual([res.status, res.body.error, denied.started.includes("add")], [status, expected, false]);
  }
  const nonAdmin = membersHarness({ admin: false });
  const res = await nonAdmin.post();
  assert.deepEqual([res.status, res.body.error, nonAdmin.started.includes("add")], [403, "Only the board owner or a project admin can add members", false]);
});

test("MCP add member joins existing membership and overlaps post-add invite and member reads", async () => {
  const existing = membersHarness({ user: { ...emailUser, members: [{ id: 55 }] } });
  const res1 = await existing.post();
  assert.deepEqual([res1.status, res1.body.status, res1.body.member.id, existing.memberCalls.length], [200, "already_member", 55, 0]);
  assert.equal(existing.userCalls[0].relationLoadStrategy, "join");
  const postAddGate = deferred();
  const added = membersHarness({ postAddGate });
  const pending = added.post();
  await waitFor(() => added.started, 6);
  assert.deepEqual(added.started.slice(2, 4), ["user", "add"]);
  assert.deepEqual(added.started.slice(4).sort(), ["invite", "member"]);
  postAddGate.resolve();
  const res2 = await pending;
  assert.deepEqual([res2.status, res2.body.status, res2.body.member.id], [200, "added", 70]);
  const invited = membersHarness({ pendingInvite: { id: "invite-1" } });
  assert.deepEqual((await invited.post()).body.status, "pending_invite");
  const missing = membersHarness({ user: null });
  assert.deepEqual([(await missing.post()).status, missing.memberCalls.length], [500, 0]);
});
