const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

function adoptHarness() {
  const reads = [];
  const checks = [];
  const guest = deferred();
  const target = deferred();
  const { adoptGuestBoards } = loadModule("src/utils/controllers/demo/adoptGuestBoards.ts", {
    "@prisma/client": { Status: { Normal: "Normal" } },
    "@/lib/auth/session": { verifySession: () => ({ id: 50 }) },
    "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
    "@/lib/demo/guest": { GUEST_UID_PREFIX: "guest_" },
    "@/lib/telemetry/savedWork": {
      enqueueBoardCreated: async () => "board-key",
      processAnalyticsIntentSoon: () => {},
    },
    "@/lib/prisma": {
      default: {
        user: {
          findUnique: ({ where }) => {
            reads.push(where.id);
            return where.id === 50 ? guest.promise : target.promise;
          },
        },
        project: {
          findFirst: async () => { checks.push("ownedBoards"); return null; },
          findMany: async () => { checks.push("guestBoards"); return []; },
        },
        member: { findFirst: async () => { checks.push("memberships"); return null; } },
      },
    },
  });
  return { adoptGuestBoards, reads, checks, guest, target };
}

test("guest adoption reads the guest and target account concurrently", async () => {
  const h = adoptHarness();
  const pending = h.adoptGuestBoards("guest-session", 123);
  await settle();
  const startedBeforeRelease = [...h.reads];
  h.guest.resolve({ id: 50, uid: "guest_local" });
  h.target.resolve({ accountId: "account" });
  assert.equal(await pending, 0);
  assert.deepEqual(startedBeforeRelease, [50, 123]);
  assert.deepEqual(h.checks, ["ownedBoards", "memberships", "guestBoards"]);
});

for (const [label, guest, target] of [
  ["a non-guest session", { id: 50, uid: "email_real" }, { accountId: "account" }],
  ["a missing guest", null, { accountId: "account" }],
  ["a target without an account", { id: 50, uid: "guest_local" }, null],
]) {
  test(`guest adoption stops before board checks for ${label}`, async () => {
    const h = adoptHarness();
    h.guest.resolve(guest);
    h.target.resolve(target);
    assert.equal(await h.adoptGuestBoards("previous-session", 123), 0);
    assert.deepEqual(h.checks, []);
  });
}

function roleHarness() {
  const reads = [];
  const writes = [];
  const team = deferred();
  const agent = deferred();
  const tx = {
    team: { findFirst: () => { reads.push("team"); return team.promise; } },
    agent: { findFirst: () => { reads.push("agent"); return agent.promise; } },
    $executeRaw: async (_strings, ...values) => { writes.push(values); return 1; },
  };
  const { changeTeamAgentRole } = loadModule("src/utils/controllers/agents/changeTeamAgentRole.ts", {
    "@/lib/prisma": { default: { $transaction: (run) => run(tx) } },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
  });
  return { changeTeamAgentRole, reads, writes, team, agent };
}

test("agent role change reads the team and agent concurrently before writing", async () => {
  const h = roleHarness();
  const pending = h.changeTeamAgentRole(6, "team", "agent", "read");
  await settle();
  const startedBeforeRelease = [...h.reads];
  const writesBeforeRelease = h.writes.length;
  h.team.resolve({ id: "team" });
  h.agent.resolve({ id: "agent", runtimeType: "EXTERNAL" });
  assert.deepEqual(await pending, { ok: true, agent: { id: "agent", role: "read" } });
  assert.deepEqual(startedBeforeRelease, ["team", "agent"]);
  assert.equal(writesBeforeRelease, 0);
  assert.deepEqual(h.writes, [["read", "agent"]]);
});

for (const [label, team, agent, status] of [
  ["a non-owner with a visible agent", null, { id: "agent", runtimeType: "EXTERNAL" }, 403],
  ["a non-owner with a missing agent", null, null, 403],
  ["an owner with a missing agent", { id: "team" }, null, 404],
]) {
  test(`agent role change returns ${status} without writing for ${label}`, async () => {
    const h = roleHarness();
    h.team.resolve(team);
    h.agent.resolve(agent);
    const result = await h.changeTeamAgentRole(6, "team", "agent", "read");
    assert.equal(result.ok, false);
    assert.equal(result.status, status);
    assert.deepEqual(h.writes, []);
  });
}
