const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

const response = () => {
  const result = { statusCode: 200, body: undefined };
  return {
    result,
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

test("concurrent first autosaves use the atomic draft upsert key", async () => {
  const calls = [];
  const prisma = {
    task: {
      findFirst: async () => ({ id: 123, projectId: 15, status: "Normal", updatedAt: null, createdAt: new Date(0) }),
    },
    drafts: {
      upsert: async (args) => {
        calls.push(args);
        await new Promise((resolve) => setImmediate(resolve));
        return { id: calls.length, ...args.create };
      },
    },
  };

  const handler = callAppRoute(loadModule("src/app/api/drafts/updateDraft/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({ userId: 6, source: "legacy", needsBridge: true }),
    },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
  }));

  const request = (content) => ({
    method: "POST",
    headers: {},
    body: {
      content,
      taskId: 123,
      type: "Description",
      projectId: 15,
    },
  });
  const first = response();
  const second = response();

  await Promise.all([
    handler(request("first"), first),
    handler(request("second"), second),
  ]);

  assert.equal(first.result.statusCode, 200);
  assert.equal(second.result.statusCode, 200);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.deepEqual(call.where, {
      taskId_type_userId: {
        taskId: 123,
        type: "Description",
        userId: 6,
      },
    });
    assert.equal(call.create.projectId, 15);
    assert.equal(call.update.projectId, 15);
  }
});
