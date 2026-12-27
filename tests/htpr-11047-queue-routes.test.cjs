const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const post = (body) => new Request("https://app.invalid/", { method: "POST", body: JSON.stringify(body) });
const qstash = { "@/lib/qstash": { withQstashSignatureAppRouter: (handler) => handler } };

test("a summary job without a team is refused before any task is read", async () => {
  class SummaryRetryableError extends Error {}
  const queries = [];
  let failure = null;
  const route = loadModule("src/app/api/queues/AiSummary/generateSummaryAfterUpsertionQueue/route.ts", {
    ...qstash,
    "@/lib/prisma": { default: { task: { findMany: async ({ where }) => { queries.push(where.project); return [{ id: 1 }]; } } } },
    "@/app/api/ai/_lib/taskSummaries": {
      SummaryRetryableError,
      generateAndStoreTaskSummary: async () => { if (failure) throw failure; return "summary"; },
    },
  });
  const refused = await route.POST(post({}));
  assert.equal(refused.status, 200);
  assert.deepEqual(await refused.json(), { ok: false });
  assert.deepEqual(queries, []);
  assert.deepEqual(await (await route.POST(post({ teamId: "team-1" }))).json(), { ok: true });
  assert.deepEqual(queries, [{ teamId: "team-1" }]);
  failure = new SummaryRetryableError("busy");
  const retry = await route.POST(post({ teamId: "team-1" }));
  assert.equal(retry.status, 503);
  assert.deepEqual(await retry.json(), { ok: false, retry: true });
});

test("an inbox job keeps its serialized dates and an invalid one stays retryable", async () => {
  const jobs = [];
  const route = loadModule("src/app/api/queues/inboxQueue/route.ts", {
    ...qstash,
    "@/utils/controllers/reminders/invokeReminder": { invokeDueReminder: async (job) => { jobs.push(job); return "invoked"; } },
  });
  const job = { id: 1, userId: 7, taskId: 99, projectId: 15, remindAt: "2030-01-02T00:00:00.000Z", updatedAt: null };
  const accepted = await route.POST(post(job));
  assert.deepEqual(await accepted.json(), { ok: true, result: "invoked" });
  assert.deepEqual(jobs, [job]);
  const refused = await route.POST(post({ ...job, taskId: "99" }));
  assert.equal(refused.status, 500);
  assert.equal(jobs.length, 1);
});
