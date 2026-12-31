const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

const stubs = {};
const stubModule = (relativePath, exports) => {
  stubs[`@/${relativePath.replace(/^src\//, "").replace(/\.ts$/, "")}`] = exports;
};

const response = () => {
  const result = { statusCode: 200, body: undefined };
  return {
    result,
    setHeader() {},
    status(statusCode) {
      result.statusCode = statusCode;
      return this;
    },
    json(body) {
      result.body = body;
      return this;
    },
  };
};

test("resetRanks skips a task deleted concurrently instead of 500ing (HTPR-5310)", async () => {
  const stored = new Map([[1, "A0900"], [3, "A0800"]]);
  const prisma = {
    user: { findUnique: async ({ where }) => ({ id: where.id }) },
    task: {
      findMany: async () => [
        { projectId: 15 },
        { projectId: 15 },
        { projectId: 15 },
      ],
    },
    $executeRaw: async (_sql, ids, ranks) => {
      const matched = ids.filter((id) => stored.has(id));
      ids.forEach((id, index) => stored.has(id) && stored.set(id, ranks[index]));
      return matched.length;
    },
  };

  stubModule("src/lib/prisma.ts", { default: prisma });
  stubModule("src/lib/realtime/server.ts", { broadcastBoardChange: async () => {} });
  stubModule("src/lib/auth/getSessionUser.ts", {
    getSessionUser: async () => ({ userId: 6, source: "legacy", needsBridge: true }),
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    taskWriteAccessWhere: () => ({}),
  });
  const handler = callAppRoute(loadModule("src/app/api/section/resetRanks/route.ts", stubs));

  const req = {
    method: "POST",
    body: { taskIds: [1, 2, 3] },
    headers: {},
  };
  const res = response();

  await handler(req, res);

  assert.equal(res.result.statusCode, 200);
  assert.deepEqual([...stored], [[1, "A0100"], [3, "A0160"]]);
});
