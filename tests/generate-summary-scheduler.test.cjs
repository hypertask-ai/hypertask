const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("summary scheduling preserves omitted versus human agent attribution", async () => {
  const jobs = [];
  const loaded = loadModule("src/utils/controllers/queues/generateSummary.ts", {
    "@/lib/qstash": {
      scheduleJobById: async (job) => {
        jobs.push(job);
        return { messageId: `summary-${jobs.length}` };
      },
    },
  });
  const scheduleTaskSummaryGeneration = loaded.default ?? loaded;

  await scheduleTaskSummaryGeneration({ taskId: 42 });
  await scheduleTaskSummaryGeneration({ taskId: 43, agentId: null });

  assert.deepEqual(jobs[0].body, { taskId: 42 });
  assert.deepEqual(jobs[1].body, { taskId: 43, agentId: null });
});
