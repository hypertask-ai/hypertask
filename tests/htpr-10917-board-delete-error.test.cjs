const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("a failed board delete says so", async (context) => {
  context.mock.method(console, "error", () => {});
  const { POST } = loadModule("src/lib/api/project-writes/delete.ts", {
    "@/lib/api/task-writes/route": { taskWriteRoute: ({ operation }) => operation },
    "@/utils/controllers/projects/delete": { default: async () => { throw new Error("database unavailable"); } },
  });
  const response = await POST({ projectId: 15 }, { userId: 6 });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Failed to delete board" });
});
