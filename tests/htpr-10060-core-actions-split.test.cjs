const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { createCoreActionsReaders } = loadModule("src/lib/productionSmoke/coreActionsHelpers.ts");
test("fixture readers validate responses and classify request failures", async () => {
  let data = { id: 2, projectId: 1 }, status = 200;
  const readers = createCoreActionsReaders({
    baseUrl: "https://example.com", cookieHeader: "session=smoke",
    fixture: { taskId: 2, projectId: 1, userId: 3 }, getSignal: () => AbortSignal.timeout(1000),
    fetchImpl: async () => Response.json(data, { status }),
  });
  assert.deepEqual(await readers.getTask("task"), data);
  data = { tasks: [{ id: "2" }] };
  assert.deepEqual(await readers.getBoardTask("board"), { id: "2" });
  data = { comments: [{ id: 4 }] };
  assert.deepEqual(await readers.getComments("comments"), data.comments);
  await assert.rejects(readers.getTask("wrong task"), { kind: "application", action: "wrong task" });
  status = 403;
  await assert.rejects(readers.request("auth", "/api/tasks/single"), { kind: "unrunnable", status: 403 });
});
