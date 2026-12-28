const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
};

function createReads(outcomes = {}, held = []) {
  const started = [];
  const gates = new Map(held.map((n) => [n, Promise.withResolvers()]));
  return {
    started,
    release: (n) => gates.get(n).resolve(),
    read: (n, fallback) => async () => {
      started.push(n);
      await gates.get(n)?.promise;
      const out = n in outcomes ? outcomes[n] : fallback;
      if (out instanceof Error) throw out;
      return out;
    },
  };
}

class InviteScopeError extends Error { status = 403; }
const AGENT_TARGET = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const allowed = { error: null };
const refused = (status, message) => ({ error: { status, message } });
const emailUser = { id: 7, displayName: "Person", email: "person@example.test" };
const refusal = (error) => Response.json({ success: false, error }, { status: 403 });

function operationStubs(reads, prisma, agentId, crashes) {
  return {
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_r, e) => crashes.push(e) },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (h) => h,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId, teamScope: null }),
      readMcpRouteJsonBody: async (req) => {
        try { return { ok: true, body: await req.json() }; }
        catch { return { ok: false, response: Response.json({ success: false, error: "Invalid JSON" }, { status: 400 }) }; }
      },
    },
    "@/lib/mcp/tasks/services": { validateProjectAccess: reads.read("access", allowed) },
  };
}

const caller = (handlers, resource) => async (method, body) => {
  const req = new NextRequest(`https://app.hypertask.ai/api/mcp/projects/15/${resource}`, {
    method,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const res = await handlers[method](req, { params: Promise.resolve({ projectId: "15" }) });
  return { status: res.status, body: await res.json() };
};

function membersHarness({ outcomes, held, agentId = null } = {}) {
  const reads = createReads(outcomes, held);
  const crashes = [];
  const prisma = {
    user: { findFirst: reads.read("user", { ...emailUser, members: [] }) },
    invite: { findFirst: reads.read("invite", null) },
    member: { findFirst: reads.read("member", { id: 70 }) },
  };
  const handlers = loadModule("src/lib/mcp/operations/projects/[projectId]/members/operation.ts", {
    ...operationStubs(reads, prisma, agentId, crashes),
    "@/lib/flags": stubFlags({ "htpr-10265-agent-self-join": false }),
    "@/utils/controllers/projects/getProjectMembers": { getProjectMembers: reads.read("members", { members: [{ id: 1 }], error: null }) },
    "@/utils/controllers/projects/isProjectAdmin": { default: reads.read("admin", true) },
    "@/pages/api/invite/createInviteLink": { addMemberController: reads.read("add", { status: 200, json: {} }) },
    "@/utils/controllers/agents/boardMembers": {
      addAgentToBoard: reads.read("add-agent", { ok: true, member: { agent: { id: AGENT_TARGET, displayName: "Helper" } } }),
    },
    "@/utils/controllers/members/addExistingUserToProject": {},
    "@/lib/mcp/agents/delegatedAccess": {
      AgentBoardInviteScopeError: InviteScopeError,
      assertAgentBoardInviteScope: reads.read("scope"),
      checkAgentBoardDelegation: reads.read("delegation", null),
    },
    "@/lib/mcp/agents/scopes": { requireRole: reads.read("role", null) },
  });
  return { ...reads, crashes, call: caller(handlers, "members") };
}

function labelsHarness({ outcomes, held } = {}) {
  const reads = createReads(outcomes, held);
  const crashes = [];
  const queries = [];
  const findExisting = reads.read("existing", null);
  const readBodyGate = reads.read("body", null);
  const prisma = {
    label: {
      findMany: reads.read("labels", [{ id: "label-1", value: "Bug" }]),
      findFirst: async (q) => { queries.push(q); return findExisting(); },
      create: reads.read("create", { id: "label-2", value: "Docs" }),
    },
  };
  const stubs = operationStubs(reads, prisma, null, crashes);
  stubs["@/lib/mcp/routeWrapper"].readMcpRouteJsonBody = async (req) => {
    await readBodyGate();
    try { return { ok: true, body: await req.json() }; }
    catch { return { ok: false, response: Response.json({ success: false, error: "Invalid JSON" }, { status: 400 }) }; }
  };
  const handlers = loadModule("src/lib/mcp/operations/projects/[projectId]/labels/operation.ts", {
    ...stubs,
    "@/lib/api/problemDetails": { internalServerProblem: () => Response.json({ success: false, error: "Internal server error" }, { status: 500 }) },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_w, producer) => producer(() => {}) },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
  });
  return { ...reads, crashes, queries, call: caller(handlers, "labels") };
}

function githubHarness({ outcomes, held, agentId = "acting-agent", flagEnabled = true } = {}) {
  const reads = createReads(outcomes, held);
  const crashes = [];
  const flagRead = reads.read("flag", flagEnabled);
  const handlers = loadModule("src/lib/mcp/operations/projects/[projectId]/github/operation.ts", {
    ...operationStubs(reads, {}, agentId, crashes),
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: reads.read("write-role", null) },
    "@/lib/flags": stubFlags({ "htpr-7515-connect-github-per-board": () => flagRead() }),
    "@/lib/github/boardRepositories": {
      BoardGithubSettingsError: class extends Error {},
      getBoardGithubSettings: reads.read("get-settings", { repositories: [] }),
      saveBoardGithubRepositories: reads.read("save-settings", { repositories: [] }),
    },
  });
  return { ...reads, crashes, call: caller(handlers, "github") };
}

async function assertOverlap(harness, names, request) {
  const pending = harness.call(...request);
  await settle();
  const startedWhileHeld = [...harness.started];
  for (const name of names) harness.release(name);
  const response = await pending;
  for (const name of names) assert.ok(startedWhileHeld.includes(name), `${name} started before release`);
  return response;
}

test("members GET overlaps access and member reads and prioritizes access errors", async () => {
  const res = await assertOverlap(membersHarness({ held: ["access", "members"] }), ["access", "members"], ["GET"]);
  assert.deepEqual(res, { status: 200, body: { success: true, members: [{ id: 1 }], projectId: 15 } });

  const denied = membersHarness({ outcomes: { access: refused(403, "No access"), members: new Error("members failed") } });
  assert.deepEqual(await denied.call("GET"), { status: 403, body: { success: false, error: "User does not have permission to view members of this project" } });
  assert.deepEqual(denied.crashes, []);

  const accessErr = new Error("access failed");
  const bothFail = membersHarness({ outcomes: { access: accessErr, members: new Error("members failed") }, held: ["access"] });
  assert.equal((await assertOverlap(bothFail, ["access"], ["GET"])).status, 500);
  assert.deepEqual(bothFail.crashes, [accessErr]);
});

test("members POST overlaps access/admin, delegation/scope, and post-invite reads with exact precedence", async () => {
  assert.equal((await assertOverlap(membersHarness({ held: ["access", "admin"] }), ["access", "admin"], ["POST", { userToAdd: emailUser.email }])).status, 200);

  const denied = membersHarness({ outcomes: { access: refused(404, "Project not found"), admin: new Error("admin failed") } });
  assert.deepEqual(await denied.call("POST", { userToAdd: emailUser.email }), { status: 404, body: { success: false, error: "Project not found" } });
  assert.deepEqual(denied.crashes, []);

  for (const [check, userToAdd, write] of [["delegation", AGENT_TARGET, "add-agent"], ["role", emailUser.email, "add"]]) {
    const h = membersHarness({ held: [check, "scope"], agentId: "acting-agent" });
    assert.equal((await assertOverlap(h, [check, "scope"], ["POST", { userToAdd }])).status, 200);
    assert.ok(h.started.includes(write));

    const refusedDel = membersHarness({ outcomes: { [check]: refusal("Admin role required"), scope: new InviteScopeError("Outside board scope") }, agentId: "acting-agent" });
    assert.deepEqual(await refusedDel.call("POST", { userToAdd }), { status: 403, body: { success: false, error: "Admin role required" } });
    assert.equal(refusedDel.started.includes(write), false);

    const refusedScope = membersHarness({ outcomes: { scope: new InviteScopeError("Outside board scope") }, agentId: "acting-agent" });
    assert.deepEqual(await refusedScope.call("POST", { userToAdd }), { status: 403, body: { success: false, error: "Outside board scope" } });
    assert.equal(refusedScope.started.includes(write), false);
  }

  const postInvite = membersHarness({ held: ["invite", "member"] });
  const added = await assertOverlap(postInvite, ["invite", "member"], ["POST", { userToAdd: emailUser.email }]);
  assert.deepEqual([added.status, added.body.status, added.body.member.id], [200, "added", 70]);

  const pending = membersHarness({ outcomes: { invite: { id: "invite-1" }, member: new Error("member failed") } });
  assert.deepEqual((await pending.call("POST", { userToAdd: emailUser.email })).body.status, "pending_invite");
  assert.deepEqual(pending.crashes, []);
});

test("labels POST overlaps access and body parsing without touching labels on refusal", async () => {
  const h = labelsHarness({ held: ["access", "body"] });
  assert.equal((await assertOverlap(h, ["access", "body"], ["POST", { name: "  Docs  " }])).status, 201);
  assert.deepEqual(h.queries, [{ where: { projectId: 15, value: "Docs" } }]);

  for (const body of ["{", {}, { name: "  " }]) {
    const denied = labelsHarness({ outcomes: { access: refused(403, "No access") } });
    assert.deepEqual(await denied.call("POST", body), { status: 403, body: { success: false, error: "No access" } });
    assert.deepEqual(denied.queries, []);
  }
});

for (const method of ["GET", "PUT"]) {
  test(`github ${method} overlaps feature flag and board scope checks with exact precedence`, async () => {
    const args = method === "PUT" ? ["PUT", { repositoryIds: [] }] : ["GET"];
    const h = githubHarness({ held: ["flag", "access"] });
    assert.equal((await assertOverlap(h, ["flag", "access"], args)).status, 200);

    const flagOff = githubHarness({ outcomes: { flag: false, access: new Error("scope failed") } });
    assert.deepEqual(await flagOff.call(...args), { status: 404, body: { success: false, error: "not_found" } });
    assert.deepEqual(flagOff.crashes, []);

    const outOfScope = githubHarness({ outcomes: { flag: true, access: refused(403, "Out of scope") } });
    assert.deepEqual(await outOfScope.call(...args), { status: 403, body: { success: false, error: "Out of scope" } });
    assert.equal(outOfScope.started.includes(method === "PUT" ? "save-settings" : "get-settings"), false);
  });
}
