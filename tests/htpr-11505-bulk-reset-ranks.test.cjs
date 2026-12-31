const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

async function resetRanks(taskIds, boardByTask) {
  const writes = [];
  const broadcasts = [];
  const prisma = {
    task: {
      findMany: async ({ where }) => where.id.in
        .filter((id) => id in boardByTask)
        .map((id) => ({ projectId: boardByTask[id] })),
      update: async () => assert.fail("ranks must be written in one statement"),
    },
    $executeRaw: async (sql, orderedIds, orderedRanks) => {
      writes.push({ sql: sql.join("?").replace(/\s+/g, " ").trim(), orderedIds, orderedRanks });
      return orderedIds.length;
    },
  };
  const handler = callAppRoute(loadModule("src/app/api/section/resetRanks/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/realtime/server": { broadcastBoardChange: async (projectId) => { broadcasts.push(projectId); } },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({ userId: 6, source: "legacy", needsBridge: true }),
    },
    "@/lib/auth/sessionUserRecord": { loadSessionUserRecord: async (id) => ({ id }) },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
  }));
  const result = {};
  await handler({ method: "POST", body: { taskIds }, headers: {} }, {
    setHeader() {},
    status(status) {
      result.status = status;
      return this;
    },
    json(body) {
      result.body = body;
      return this;
    },
  });
  return { ...result, writes, broadcasts };
}

test("resetRanks writes every rank in one statement and broadcasts once per board", async () => {
  const result = await resetRanks([42, 43, 44], { 42: 15, 43: 16, 44: 15 });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { message: "success" });
  assert.deepEqual(result.writes, [{
    sql: 'UPDATE "Task" AS t SET "ranking" = v."ranking" FROM unnest(?::int[], ?::text[]) AS v("id", "ranking") WHERE t."id" = v."id"',
    orderedIds: [42, 43, 44],
    orderedRanks: ["A0100", "A0130", "A0160"],
  }]);
  assert.deepEqual(result.broadcasts, [15, 16]);
});

test("resetRanks keeps the last rank of a duplicated task", async () => {
  const result = await resetRanks([42, 43, 42], { 42: 15, 43: 15 });
  assert.equal(result.status, 200);
  assert.equal(result.writes.length, 1);
  assert.deepEqual(result.writes[0].orderedIds, [42, 43]);
  assert.deepEqual(result.writes[0].orderedRanks, ["A0160", "A0130"]);
  assert.deepEqual(result.broadcasts, [15]);
});

test("resetRanks skips the write for an empty list", async () => {
  const result = await resetRanks([], {});
  assert.equal(result.status, 200);
  assert.deepEqual(result.writes, []);
  assert.deepEqual(result.broadcasts, []);
});

test("resetRanks refuses the whole batch when one task is denied", async () => {
  const result = await resetRanks([42, 99], { 42: 15 });
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { message: "Task not found or access denied" });
  assert.deepEqual(result.writes, []);
  assert.deepEqual(result.broadcasts, []);
});
