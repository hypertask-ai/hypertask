const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

function harness() {
  const started = [];
  const pending = {};
  const processed = [];
  const errors = [];
  const query = (name) => (args) => {
    const key = typeof name === "function" ? name(args) : name;
    started.push(key);
    pending[key] = Promise.withResolvers();
    return pending[key].promise;
  };
  const tx = {
    team: { updateMany: query("team") },
    project: { updateMany: query("project") },
    member: { deleteMany: query("memberCleanup"), updateMany: query("memberMove") },
    member_Team: { updateMany: query("memberTeam") },
    assignees: { updateMany: query(({ data }) => Object.keys(data)[0]) },
    user: { update: query("guestUid") },
  };
  const { adoptGuestBoards } = loadModule("src/utils/controllers/demo/adoptGuestBoards.ts", {
    "@prisma/client": { Status: { Normal: "Normal" } },
    "@/lib/auth/session": { verifySession: () => ({ id: 50 }) },
    "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
    "@/lib/demo/guest": { GUEST_UID_PREFIX: "guest_" },
    "@/lib/telemetry/savedWork": {
      enqueueBoardCreated: (_tx, id) => query(`board${id}`)(),
      processAnalyticsIntentSoon: (key) => processed.push(key),
    },
    "@/lib/prisma": { default: {
      user: { findUnique: async ({ where }) => where.id === 50 ? { id: 50, uid: "guest_local" } : { accountId: "account" } },
      project: { findFirst: query("ownedBoards"), findMany: query("guestBoards") },
      member: { findFirst: query("memberships") },
      $transaction: async (run) => { started.push("transaction"); return run(tx); },
    } },
  }, { globals: { console: { error: (...args) => errors.push(args) } } });
  const nextStarted = async () => {
    await nextTurn();
    return started.splice(0);
  };
  return { adopt: () => adoptGuestBoards("guest-session", 123), pending, processed, errors, nextStarted };
}

for (const [ownedBoards, memberships] of [[{ id: 1 }, null], [null, { id: 1 }]]) {
  test(`adoption stops cleanly for ${ownedBoards ? "an owned board" : "no owned board"} and ${memberships ? "a membership" : "no membership"}`, async () => {
    const h = harness();
    const done = h.adopt();
    assert.deepEqual(await h.nextStarted(), ["ownedBoards", "memberships", "guestBoards"]);
    h.pending.guestBoards.reject(new Error("guest boards"));
    h.pending.ownedBoards.resolve(ownedBoards);
    h.pending.memberships.resolve(memberships);
    assert.equal(await done, 0);
    assert.deepEqual([await h.nextStarted(), h.errors, h.processed], [[], [], []]);
  });
}

test("adoption overlaps disjoint transfers and keeps member, assignee and analytics order", async () => {
  const h = harness();
  const done = h.adopt();
  await h.nextStarted();
  h.pending.ownedBoards.resolve(null);
  h.pending.memberships.resolve(null);
  h.pending.guestBoards.resolve([{ id: 7 }, { id: 3 }]);
  assert.deepEqual(await h.nextStarted(), ["transaction", "team", "project"]);
  h.pending.project.resolve();
  assert.deepEqual(await h.nextStarted(), []);
  h.pending.team.resolve();
  assert.deepEqual(await h.nextStarted(), ["memberCleanup"]);
  h.pending.memberCleanup.resolve();
  assert.deepEqual(await h.nextStarted(), ["memberMove"]);
  h.pending.memberMove.resolve();
  assert.deepEqual(await h.nextStarted(), ["memberTeam", "userId", "guestUid", "board7", "board3"]);
  h.pending.userId.resolve();
  assert.deepEqual(await h.nextStarted(), ["assignerId"]);
  h.pending.board3.resolve("key3");
  await nextTurn();
  h.pending.board7.resolve("key7");
  h.pending.memberTeam.resolve();
  h.pending.guestUid.resolve();
  await nextTurn();
  assert.deepEqual(h.processed, []);
  h.pending.assignerId.resolve();
  assert.equal(await done, 2);
  assert.deepEqual([h.processed, h.errors], [["key7", "key3"], []]);
});
