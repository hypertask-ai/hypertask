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
  const updated = [];
  const prisma = {
    user: { findUnique: async ({ where }) => ({ id: where.id }) },
    task: {
      findMany: async () => [
        { projectId: 15 },
        { projectId: 15 },
        { projectId: 15 },
      ],
      update: async ({ where, data }) => {
        if (where.id === "missing") {
          const err = new Error("An operation failed because it depends on one or more records that were required but not found.");
          err.code = "P2025";
          throw err;
        }
        updated.push(where.id);
        return { id: where.id, ...data };
      },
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
    body: { taskIds: ["a", "missing", "b"] },
    headers: {},
  };
  const res = response();

  await handler(req, res);

  assert.equal(res.result.statusCode, 200);
  assert.deepEqual(updated, ["a", "b"]);
});
