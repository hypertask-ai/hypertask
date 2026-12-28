const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

function createReads(outcomes = {}, held = []) {
  const started = [];
  const gates = new Map(held.map((name) => [name, Promise.withResolvers()]));
  return {
    started,
    release: (name) => gates.get(name).resolve(),
    read: (name, fallback) => async () => {
      started.push(name);
      await gates.get(name)?.promise;
      const outcome = name in outcomes ? outcomes[name] : fallback;
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
}

class InviteScopeError extends Error {
  status = 403;
}

const AGENT_TARGET = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const allowed = { error: null };
const refused = (status, message) => ({ error: { status, message } });
const emailUser = { id: 7, displayName: "Person", email: "person@example.test" };
const refusal = (error) => Response.json({ success: false, error }, { status: 403 });

function operationStubs(reads, prisma, agentId, crashes) {
  return {
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => crashes.push(error) },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId, teamScope: null }),
      readMcpRouteJsonBody: async (request) => {
        try {
          return { ok: true, body: await request.json() };
        } catch {
          return { ok: false, response: Response.json({ success: false, error: "Invalid JSON" }, { status: 400 }) };
        }
      },
    },
    "@/lib/mcp/tasks/services": { validateProjectAccess: reads.read("access", allowed) },
  };
}

function caller(handlers, resource) {
  return async (method, body) => {
    const request = new NextRequest(`https://app.hypertask.ai/api/mcp/projects/15/${resource}`, {
      method,
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const response = await handlers[method](request, { params: Promise.resolve({ projectId: "15" }) });
    return { status: response.status, body: await response.json() };
  };
}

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
    "@/utils/controllers/projects/getProjectMembers": {
      getProjectMembers: reads.read("members", { members: [{ id: 1 }], error: null }),
    },
    "@/utils/controllers/projects/isProjectAdmin": { default: reads.read("admin", true) },
    "@/pages/api/invite/createInviteLink": { addMemberController: reads.read("add", { status: 200, json: {} }) },
    "@/utils/controllers/agents/boardMembers": {
      addAgentToBoard: reads.read("add-agent", {
        ok: true,
        member: { agent: { id: AGENT_TARGET, displayName: "Helper" } },
      }),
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
      findFirst: async (query) => { queries.push(query); return findExisting(); },
      create: reads.read("create", { id: "label-2", value: "Docs" }),
    },
  };
  const stubs = operationStubs(reads, prisma, null, crashes);
  stubs["@/lib/mcp/routeWrapper"].readMcpRouteJsonBody = async (request) => {
    await readBodyGate();
    try {
      return { ok: true, body: await request.json() };
    } catch {
      return { ok: false, response: Response.json({ success: false, error: "Invalid JSON" }, { status: 400 }) };
    }
  };
  const handlers = loadModule("src/lib/mcp/operations/projects/[projectId]/labels/operation.ts", {
    ...stubs,
    "@/lib/api/problemDetails": {
      internalServerProblem: () => Response.json({ success: false, error: "Internal server error" }, { status: 500 }),
    },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_write, producer) => producer(() => {}) },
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

test("members GET overlaps access and member reads", async () => {
  const held = ["access", "members"];
  const response = await assertOverlap(membersHarness({ held }), held, ["GET"]);

  assert.deepEqual(response, { status: 200, body: { success: true, members: [{ id: 1 }], projectId: 15 } });
});

for (const [status, message, expected] of [
  [403, "No access", "User does not have permission to view members of this project"],
  [404, "Project not found", "Project not found"],
]) {
  for (const [name, members] of [
    ["loaded members", { members: [{ id: 1 }], error: null }],
    ["a failed member read", new Error("members failed")],
  ]) {
    test(`members GET returns ${status} ahead of ${name}`, async () => {
      const harness = membersHarness({ outcomes: { access: refused(status, message), members } });

      assert.deepEqual(await harness.call("GET"), { status, body: { success: false, error: expected } });
      assert.deepEqual(harness.crashes, []);
    });
  }
}

test("members GET reports an access failure ahead of an earlier member failure", async () => {
  const accessError = new Error("access failed");
  const harness = membersHarness({
    outcomes: { access: accessError, members: new Error("members failed") },
    held: ["access"],
  });

  assert.equal((await assertOverlap(harness, ["access"], ["GET"])).status, 500);
  assert.deepEqual(harness.crashes, [accessError]);
});

test("members POST overlaps access and admin reads", async () => {
  const held = ["access", "admin"];
  const response = await assertOverlap(membersHarness({ held }), held, ["POST", { userToAdd: emailUser.email }]);

  assert.equal(response.status, 200);
});

for (const [name, admin] of [["a non-admin result", false], ["an admin read failure", new Error("admin failed")]]) {
  test(`members POST returns the access refusal ahead of ${name}`, async () => {
    const harness = membersHarness({ outcomes: { access: refused(404, "Project not found"), admin } });

    assert.deepEqual(await harness.call("POST", { userToAdd: emailUser.email }), {
      status: 404,
      body: { success: false, error: "Project not found" },
    });
    assert.deepEqual(harness.crashes, []);
    assert.equal(harness.started.includes("add"), false);
  });
}

for (const [name, check, userToAdd, write] of [
  ["agent", "delegation", AGENT_TARGET, "add-agent"],
  ["person", "role", emailUser.email, "add"],
]) {
  test(`members POST overlaps the ${check} and invite-scope checks for a new ${name}`, async () => {
    const held = [check, "scope"];
    const harness = membersHarness({ held, agentId: "acting-agent" });
    const response = await assertOverlap(harness, held, ["POST", { userToAdd }]);

    assert.equal(response.status, 200);
    assert.ok(harness.started.includes(write));
  });

  test(`members POST returns the ${check} refusal ahead of an invite-scope refusal`, async () => {
    const harness = membersHarness({
      outcomes: { [check]: refusal("Admin role required"), scope: new InviteScopeError("Outside board scope") },
      agentId: "acting-agent",
    });

    assert.deepEqual(await harness.call("POST", { userToAdd }), {
      status: 403,
      body: { success: false, error: "Admin role required" },
    });
    assert.equal(harness.started.includes(write), false);
  });

  test(`members POST refuses an out-of-scope invite after ${check} passes`, async () => {
    const harness = membersHarness({
      outcomes: { scope: new InviteScopeError("Outside board scope") },
      agentId: "acting-agent",
    });

    assert.deepEqual(await harness.call("POST", { userToAdd }), {
      status: 403,
      body: { success: false, error: "Outside board scope" },
    });
    assert.equal(harness.started.includes(write), false);
  });
}

test("members POST overlaps post-invite reads for an existing user without membership", async () => {
  const held = ["invite", "member"];
  const harness = membersHarness({ held });
  const response = await assertOverlap(harness, held, ["POST", { userToAdd: emailUser.email }]);

  assert.deepEqual([response.status, response.body.status, response.body.member.id], [200, "added", 70]);
  assert.ok(harness.started.indexOf("add") < harness.started.indexOf("invite"));
  assert.ok(harness.started.indexOf("add") < harness.started.indexOf("member"));
});

test("members POST returns a pending invite ahead of a failed member read", async () => {
  const harness = membersHarness({ outcomes: { invite: { id: "invite-1" }, member: new Error("member failed") } });
  const response = await harness.call("POST", { userToAdd: emailUser.email });

  assert.deepEqual([response.status, response.body.status], [200, "pending_invite"]);
  assert.deepEqual(harness.crashes, []);
});

test("labels POST overlaps access and JSON body parsing without touching labels on refusal", async () => {
  const held = ["access", "body"];
  const harness = labelsHarness({ held });
  const response = await assertOverlap(harness, held, ["POST", { name: "  Docs  " }]);

  assert.equal(response.status, 201);
  assert.deepEqual(harness.queries, [{ where: { projectId: 15, value: "Docs" } }]);
});

for (const [name, body, error] of [
  ["malformed JSON", "{", "Invalid JSON"],
  ["a missing name", {}, "name is required and must be a non-empty string"],
  ["a blank name", { name: "  " }, "name must not be empty"],
  ["a long name", { name: "x".repeat(101) }, "name must not exceed 100 characters"],
]) {
  test(`labels POST checks access before rejecting ${name}`, async () => {
    const denied = labelsHarness({ outcomes: { access: refused(403, "No access") } });
    assert.deepEqual(await denied.call("POST", body), { status: 403, body: { success: false, error: "No access" } });
    assert.deepEqual(denied.queries, []);

    const permitted = labelsHarness();
    const response = await permitted.call("POST", body);
    assert.deepEqual([response.status, response.body.error], [400, error]);
    assert.deepEqual(permitted.queries, []);
    assert.equal(permitted.started.includes("create"), false);
  });
}

for (const method of ["GET", "PUT"]) {
  test(`github ${method} overlaps feature flag and board scope checks`, async () => {
    const held = ["flag", "access"];
    const harness = githubHarness({ held });
    const args = method === "PUT" ? ["PUT", { repositoryIds: [] }] : ["GET"];
    const response = await assertOverlap(harness, held, args);

    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
  });

  test(`github ${method} returns 404 when flag is off ahead of scope errors`, async () => {
    const harness = githubHarness({
      outcomes: { flag: false, access: new Error("scope failed") },
    });
    const args = method === "PUT" ? ["PUT", { repositoryIds: [] }] : ["GET"];
    const response = await harness.call(...args);

    assert.deepEqual(response, { status: 404, body: { success: false, error: "not_found" } });
    assert.deepEqual(harness.crashes, []);
  });

  test(`github ${method} returns scope refusal when flag is on`, async () => {
    const harness = githubHarness({
      outcomes: { flag: true, access: refused(403, "Out of scope") },
    });
    const args = method === "PUT" ? ["PUT", { repositoryIds: [] }] : ["GET"];
    const response = await harness.call(...args);

    assert.deepEqual(response, { status: 403, body: { success: false, error: "Out of scope" } });
    assert.equal(harness.started.includes(method === "PUT" ? "save-settings" : "get-settings"), false);
  });
}
