const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const post = (body) => new Request("https://app.invalid/", { method: "POST", body: JSON.stringify(body) });

test("a summary scheduling job keeps its fields and refuses bad input", async () => {
  const scheduled = [];
  const { POST } = loadModule("src/app/api/queues/FAST/generateSummary/route.ts", {
    "@/lib/qstash": { withQstashSignatureAppRouter: (handler) => handler },
    "@/utils/controllers/queues/generateSummary": { __esModule: true, default: async (job) => scheduled.push({ ...job }) },
  });
  const run = async (body) => {
    const response = await POST(post(body));
    return [response.status, await response.json()];
  };
  assert.deepEqual(await run({}), [400, { ok: false }]);
  assert.deepEqual(await run({ taskId: "nine" }), [400, { ok: false }]);
  assert.deepEqual(scheduled, []);
  assert.deepEqual(await run({ taskId: 9, agentId: null, activityOnlyOwnerId: 4 }), [200, { ok: true }]);
  assert.deepEqual(scheduled, [{ taskId: 9, agentId: null, activityOnlyOwnerId: 4 }]);
});
