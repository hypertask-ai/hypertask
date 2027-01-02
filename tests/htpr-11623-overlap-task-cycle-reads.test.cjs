const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER = { id: 6, uid: "user-6" };
const CURRENT = { id: 11, number: 1 };
const NEXT = { id: 12, number: 2 };
const INVALID_CYCLE = [400, { error: "Only the current or next cycle can be assigned" }];
const UNAUTHORIZED = [401, { error: "Unauthorized" }];
const DISABLED = [409, { error: "Cycles are disabled for this board" }];
const FAILED = [500, { error: "Unable to update cycle" }];
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const fail = (message) => async () => { throw new Error(message); };

function fixture({
  enabled = true,
  overview = async () => ({ enabled: true, current: CURRENT, next: NEXT }),
  user = async () => USER,
} = {}) {
  const reads = [];
  const writes = [];
  const { POST } = loadModule("src/app/api/tasks/cycle/route.ts", {
    "@/lib/prisma": { default: {
      task: { findFirst: async () => ({
        id: 50, cycleId: null, projectId: 15, project: { cyclesEnabled: enabled }, cycle: null,
      }) },
      user: { findUnique: (args) => { reads.push(["user", args.where.id]); return user(); } },
    } },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: USER.id }) },
    "@/lib/cycleService": {
      getProjectCycleOverview: (projectId) => { reads.push(["overview", projectId]); return overview(); },
    },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {}, broadcastTaskChange: async () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/tasks/assertTaskAccess": { taskAccessWhere: (_userId, id) => ({ id }) },
    "@/utils/controllers/tasks/single": {
      updateTaskSingle: async (...args) => { writes.push(args); return { status: 200, json: { id: 50 } }; },
    },
  });
  const assign = async (cycleId) => {
    const response = await POST(new NextRequest("https://app.hypertask.ai/api/tasks/cycle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskId: 50, cycleId }),
    }));
    return [response.status, await response.json()];
  };
  return { assign, reads, writes };
}

function captureErrors(t) {
  const messages = [];
  t.mock.method(console, "error", (_label, details) => messages.push(details.error.message));
  return messages;
}

test("assigning a cycle starts the overview and user reads together", async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { assign, reads, writes } = fixture({
    overview: async () => { await held; return { enabled: true, current: CURRENT, next: NEXT }; },
    user: async () => { await held; return USER; },
  });
  const pending = assign(NEXT.id);
  for (let turn = 0; turn < 20 && reads.length < 2; turn += 1) await nextTurn();
  const startedWhileHeld = [...reads];
  const writesWhileHeld = writes.length;
  release();
  const response = await pending;
  assert.deepEqual(startedWhileHeld.sort(), [["overview", 15], ["user", 6]]);
  assert.equal(writesWhileHeld, 0);
  assert.deepEqual(response, [200, { cycle: NEXT, cycleId: NEXT.id }]);
  assert.deepEqual(writes, [[{ id: 50, cycleId: NEXT.id }, USER]]);
});

test("clearing a cycle skips the overview, even with cycles disabled", async () => {
  const { assign, reads, writes } = fixture({ enabled: false, overview: fail("overview down") });
  assert.deepEqual(await assign(null), [200, { cycle: null, cycleId: null }]);
  assert.deepEqual(reads, [["user", 6]]);
  assert.deepEqual(writes, [[{ id: 50, cycleId: null }, USER]]);
});

test("disabled cycles return 409 before either read", async () => {
  const { assign, reads, writes } = fixture({
    enabled: false, overview: fail("overview down"), user: fail("user down"),
  });
  assert.deepEqual(await assign(CURRENT.id), DISABLED);
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
});

test("an unassignable cycle returns 400 over a missing or failed user read", async (t) => {
  const errors = captureErrors(t);
  for (const user of [async () => null, fail("user down")]) {
    for (const overview of [undefined, async () => null]) {
      const { assign, writes } = fixture({ user, overview });
      assert.deepEqual(await assign(99), INVALID_CYCLE);
      assert.deepEqual(writes, []);
    }
  }
  assert.deepEqual(errors, []);
});

test("a missing user returns 401 for valid and cleared cycles", async () => {
  for (const cycleId of [CURRENT.id, null]) {
    const { assign, writes } = fixture({ user: async () => null });
    assert.deepEqual(await assign(cycleId), UNAUTHORIZED);
    assert.deepEqual(writes, []);
  }
});

test("read failures surface in overview, user order", async (t) => {
  const errors = captureErrors(t);
  for (const reads of [
    { overview: fail("overview down"), user: fail("user down") },
    { overview: fail("overview down"), user: async () => null },
    { user: fail("user down") },
  ]) {
    const { assign, writes } = fixture(reads);
    assert.deepEqual(await assign(CURRENT.id), FAILED);
    assert.deepEqual(writes, []);
  }
  assert.deepEqual(errors, ["overview down", "overview down", "user down"]);
});
