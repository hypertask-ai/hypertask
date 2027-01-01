const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const PAGE_ID = 20;
const TASK_ID = 10;
const USER_ID = 7;

function setup({ pageTaskId = TASK_ID, nextTaskId = null, taskTeamId = "team-a" } = {}) {
  const calls = { pageUpdate: [], linkUpsert: [] };
  const tx = {
    $queryRaw: async () => [{ id: PAGE_ID }],
    page: {
      findFirst: async () => ({ id: PAGE_ID, taskId: pageTaskId, project: { teamId: "team-a" } }),
      update: async (args) => {
        calls.pageUpdate.push(args);
        return { id: PAGE_ID };
      },
    },
    pageTaskLink: {
      updateMany: async () => ({ count: 1 }),
      findFirst: async () => (nextTaskId === null ? null : { taskId: nextTaskId }),
      upsert: async (args) => {
        calls.linkUpsert.push(args);
        return { id: 1 };
      },
    },
    task: { findFirst: async () => ({ id: TASK_ID, project: { teamId: taskTeamId } }) },
  };
  const route = loadModule("src/app/api/pages/[publicId]/links/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: USER_ID }) },
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
  });
  const send = (method) => route[method](
    { headers: new Headers(), json: async () => ({ task_id: TASK_ID }) },
    { params: Promise.resolve({ publicId: "page" }) },
  );
  return { calls, send };
}

async function assertSuccess(response) {
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
}

test("linking a task upserts the link and returns only its id", async () => {
  const { calls, send } = setup();
  await assertSuccess(await send("POST"));
  assert.deepEqual(calls.linkUpsert, [{
    where: { pageId_taskId: { pageId: PAGE_ID, taskId: TASK_ID } },
    create: { pageId: PAGE_ID, taskId: TASK_ID, createdById: USER_ID },
    update: { removedAt: null },
    select: { id: true },
  }]);
  assert.deepEqual(calls.pageUpdate, []);
});

for (const nextTaskId of [11, null]) {
  test(`unlinking the primary task moves the page to ${nextTaskId} and returns only its id`, async () => {
    const { calls, send } = setup({ nextTaskId });
    await assertSuccess(await send("DELETE"));
    assert.deepEqual(calls.pageUpdate, [{
      where: { id: PAGE_ID },
      data: { taskId: nextTaskId },
      select: { id: true },
    }]);
    assert.deepEqual(calls.linkUpsert, []);
  });
}

test("unlinking a secondary task leaves the page row unwritten", async () => {
  const { calls, send } = setup({ pageTaskId: 99 });
  await assertSuccess(await send("DELETE"));
  assert.deepEqual(calls.pageUpdate, []);
});

test("linking a task from another team writes nothing", async () => {
  const { calls, send } = setup({ taskTeamId: "team-b" });
  assert.equal((await send("POST")).status, 403);
  assert.deepEqual(calls.linkUpsert, []);
});
