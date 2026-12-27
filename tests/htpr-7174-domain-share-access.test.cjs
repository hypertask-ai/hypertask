const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { isShareLinkLive } = loadModule("src/utils/controllers/tasks/getSharedTask.ts", {
  ...require("./helpers/stub-map.cjs").waitingActivityStubs,
  "@/lib/prisma": {},
  "@prisma/client": { Prisma: { sql: () => ({}) } },
  "@/lib/agents/publicAgent": {},
  "@/models/model": {},
});

function share(overrides = {}) {
  return {
    id: "share-1",
    shareType: "Anyone",
    expired: false,
    expiredAt: null,
    ...overrides,
    task: { projectId: 15, uniqueIndex: 7174, status: "Normal", ...(overrides.task || {}) },
  };
}

function harness(row, { session = null, membership = 201 } = {}) {
  const memberChecks = [];
  const { POST: handler } = loadModule("src/app/api/share/getSharedTask/route.ts", {
    "@/lib/prisma": { taskSharing: { findUnique: async () => row } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
    "@/utils/controllers/tasks/getSharedTask": {
      isShareLinkLive,
      checkIfBoardMember: async (userId, projectId) => { memberChecks.push([userId, projectId]); return membership; },
    },
  });
  return { handler, memberChecks };
}

async function call(handler) {
  const response = await handler(new Request("https://example.invalid/api/share/getSharedTask?shareId=share-1", { method: "POST" }));
  return { statusCode: response.status, body: await response.json() };
}

test("an Anyone link returns only the ids needed to open the ticket, never task content", async () => {
  const { handler } = harness(share());
  const res = await call(handler);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { taskShared: { id: "share-1", shareType: "Anyone", projectId: 15, task: { uniqueIndex: 7174 } } });
});

test("a Domain link is refused without a signed-in session", async () => {
  const { handler, memberChecks } = harness(share({ shareType: "Domain" }), { session: null });
  const res = await call(handler);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, {});
  assert.deepEqual(memberChecks, []);
});

test("a Domain link is refused for a signed-in person outside the board", async () => {
  const { handler, memberChecks } = harness(share({ shareType: "Domain" }), { session: { userId: 99 }, membership: 201 });
  const res = await call(handler);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(memberChecks, [[99, 15]], "access is checked against the task's own board");
});

test("a Domain link works for a member of the task's board", async () => {
  const { handler } = harness(share({ shareType: "Domain" }), { session: { userId: 7 }, membership: 200 });
  const res = await call(handler);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.taskShared.task.uniqueIndex, 7174);
});

for (const [name, row] of [
  ["an expired link", share({ expired: true })],
  ["a link past its expiry date", share({ expiredAt: new Date(Date.now() - 1000) })],
  ["a link to a deleted task", share({ task: { status: "Deleted" } })],
  ["an unknown link", null],
]) {
  test(`${name} returns nothing`, async () => {
    const { handler } = harness(row, { session: { userId: 7 }, membership: 200 });
    const res = await call(handler);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, {});
  });
}

test("a missing, empty or repeated share id returns nothing", async () => {
  const { handler } = harness(share());
  for (const query of ["", "?shareId=", "?shareId=share-1&shareId=share-2"]) {
    const response = await handler(new Request(`https://example.invalid/api/share/getSharedTask${query}`, { method: "POST" }));
    assert.equal(response.status, 400, query);
    assert.deepEqual(await response.json(), {});
  }
});
