const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const unexpectedCall = () => { throw new Error("unexpected call"); };
const post = (body) => new NextRequest("https://fixture.invalid/api", { method: "POST", body: JSON.stringify(body) });

function gate() {
  const started = [];
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const wait = (name, value) => async (query) => {
    started.push({ name, query });
    await opened;
    return value;
  };
  const settle = async (expected) => {
    for (let turn = 0; turn < 100 && started.length < expected; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    return started.map(({ name }) => name).sort();
  };
  return { started, open, wait, settle };
}

const team = (id, googleAccountId = "account-other") => ({ id, title: id, googleAccountId, aiProviderSettings: null });

function generateBoard({ joined = null, owned = null, membership = null }) {
  const g = gate();
  const boards = [];
  const { POST } = loadModule("src/app/api/ai/generate-board/route.ts", {
    ai: {},
    "@/lib/net/downloadWithoutBrotli": {},
    "@/lib/errors/reportError": { reportError: unexpectedCall },
    "@/lib/api/refusal": { RefusalError: class extends Error {}, refusalResponse: unexpectedCall },
    "@/lib/ai/prompts/registry": {},
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/constants/constants": { PriorityConstants: [] },
    "@/app/api/ai/_lib/editorAi": { getCurrentUserFromCookies: async () => ({ id: 7 }), errorMessage: String },
    "@/lib/systemModelLadder": {},
    "@/lib/mcp/boards/validateManifest": {},
    "@/lib/mcp/boards/createBoardFromManifest": {},
    "@/utils/controllers/projects/boardQuota": { isBoardLimitReached: async () => false },
    "@/utils/controllers/users/completeOnboardingStep": {
      createOnboardingSampleBoardProject: async (input) => { boards.push(input); return { id: 15 }; },
    },
    "@/lib/mcp/idempotency/idempotencyStore": {
      normalizeIdempotencyKey: () => null,
      withIdempotency: (_operation, _user, _key, _input, run) => run(),
    },
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ id: 7, email: "owner@example.test", displayName: "Owner", accountId: "account-own" }) },
      team: { findUnique: g.wait("joined", joined), findFirst: g.wait("owned", owned) },
      member_Team: { findFirst: g.wait("membership", membership) },
    } },
  });
  return { ...g, boards, send: (teamId) => POST(post({ skipAi: true, teamId })) };
}

for (const [name, joined, status] of [
  ["an accepted member", { ...team("team-1"), members: [{ id: "member-1" }] }, 200],
  ["the owner without a member row", { ...team("team-1", "account-own"), members: [] }, 200],
  ["an outsider", { ...team("team-1"), members: [] }, 404],
  ["a missing team", null, 404],
]) {
  test(`board generation checks a requested team in one joined read for ${name}`, async () => {
    const h = generateBoard({ joined });
    h.open();
    const response = await h.send("team-1");
    assert.equal(response.status, status);
    assert.deepEqual(await h.settle(1), ["joined"]);
    const { query } = h.started[0];
    assert.equal(query.relationLoadStrategy, "join");
    assert.deepEqual(query.where, { id: "team-1" });
    assert.deepEqual(query.select.members.where, { userId: 7, status: "Accepted" });
    const { members, ...resolved } = joined ?? {};
    assert.deepEqual(h.boards.map(({ Team }) => Team), status === 200 ? [resolved] : []);
  });
}

for (const [name, owned, membership, expected] of [
  ["prefers the owned team", team("owned"), { team: team("joined") }, "owned"],
  ["falls back to the membership team", null, { team: team("joined") }, "joined"],
  ["refuses a user without a team", null, null, null],
]) {
  test(`board generation overlaps the owned and member lookups and ${name}`, async () => {
    const h = generateBoard({ owned, membership });
    const pending = h.send();
    const started = await h.settle(2);
    h.open();
    const response = await pending;
    assert.deepEqual(started, ["membership", "owned"]);
    assert.equal(response.status, expected ? 200 : 404);
    if (expected) assert.equal((await response.json()).teamId, expected);
  });
}

const targets = [{ notificationId: 1, taskId: 11 }, { notificationId: 2, taskId: 12 }];

function learnBoard({ validated = targets } = {}) {
  const g = gate();
  const { POST } = loadModule("src/app/api/learn/board/route.ts", {
    "@/lib/auth/agentScope": { prepareAgentScope: async () => {}, withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7, agentId: null, teamScope: null }) },
    "@/lib/demo/provisionGuest": { provisionLearnBoard: unexpectedCall },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      section: { findMany: g.wait("sections", [{ section_title: "Todo" }]) },
    } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), projectContentAccessWhere: () => ({}) },
    "@/utils/controllers/tutorial/ensureLearnTutorialInbox": {
      ensureLearnTutorialInbox: g.wait("ensure", targets),
      validateLearnTutorialInboxTargets: g.wait("validate", validated),
    },
    "@/lib/tutorial/keyboardShortcutTutorial": { KEYBOARD_SHORTCUT_TUTORIAL_ENABLED: true },
  });
  return { ...g, send: (body) => POST(post(body)) };
}

for (const [name, body, validated, inboxRead, status] of [
  ["creates the inbox", {}, targets, "ensure", 200],
  ["validates sent targets", { tutorialInboxTargets: targets }, targets, "validate", 200],
  ["refuses stale targets", { tutorialInboxTargets: targets }, null, "validate", 422],
]) {
  test(`tutorial setup overlaps the column titles with the inbox lookup and ${name}`, async () => {
    const h = learnBoard({ validated });
    const pending = h.send(body);
    const started = await h.settle(2);
    h.open();
    const response = await pending;
    assert.deepEqual(started, [inboxRead, "sections"].sort());
    assert.equal(response.status, status);
    const result = await response.json();
    if (status === 422) {
      assert.deepEqual(result, { error: "Tutorial inbox context is no longer valid" });
      return;
    }
    assert.deepEqual(result.tutorialInboxTargets, targets);
    assert.match(result.tutorialColumnTitle, /^Ready to ship [0-9A-F]{6}$/);
    assert.equal(result.boardUrl, "/project?id=15&tutorial=1&tutorialInbox=1:11,2:12");
  });
}

function gatewayKeys({ rows, teams = [] }) {
  const queries = [];
  const read = (name, value) => async (query) => { queries.push([name, query.where.id?.in]); return value; };
  const { GET } = loadModule("src/app/api/mcp/admin/team-gateway-keys/route.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed" },
    "@/lib/crypto/byokCipher": {},
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      createUnauthorizedResponse: unexpectedCall,
      validateManagementOrSessionAuth: async () => ({ user: { id: 7 } }),
    },
    "@/lib/auth/platformGatewayAdmin": { isPlatformGatewayAdmin: () => true },
    "@/lib/prisma": { default: {
      teamByokApiKey: { findMany: async () => rows },
      team: { findMany: read("teams", teams) },
      user: { findMany: read("owners", [{ id: 7, email: "owner@example.test" }]) },
    } },
  });
  return { queries, list: async () => (await GET(new NextRequest("https://fixture.invalid/api"))).json() };
}

const row = (teamId) => ({ teamId, enabled: true, ciphertext: "sealed" });

test("an empty gateway key list reads no teams or owners", async () => {
  const h = gatewayKeys({ rows: [] });
  assert.deepEqual(await h.list(), { success: true, keys: [] });
  assert.deepEqual(h.queries, []);
});

test("gateway keys without a matching team skip the owner read", async () => {
  const h = gatewayKeys({ rows: [row("gone")] });
  assert.deepEqual((await h.list()).keys, [{ teamId: "gone", title: null, ownerEmail: null, enabled: true, configured: true }]);
  assert.deepEqual(h.queries, [["teams", ["gone"]]]);
});

test("gateway keys look up each team and owner once and keep every row in order", async () => {
  const teams = ["a", "b"].map((id) => ({ id, title: id, googleAccount: { userId: 7 } }));
  const h = gatewayKeys({ rows: [row("a"), row("a"), row("b")], teams });
  const { keys } = await h.list();
  assert.deepEqual(keys.map(({ teamId, ownerEmail }) => [teamId, ownerEmail]), ["a", "a", "b"].map((id) => [id, "owner@example.test"]));
  assert.deepEqual(h.queries, [["teams", ["a", "b"]], ["owners", [7]]]);
});
