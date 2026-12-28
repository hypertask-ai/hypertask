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
  assert.deepEqual(await (await route.POST(post({ teamId: "team-1" }))).json(), { ok: true, done: 1, failed: 0, skipped: 0 });
  assert.deepEqual(queries, [{ teamId: "team-1" }]);
  failure = new SummaryRetryableError("busy");
  const retry = await route.POST(post({ teamId: "team-1" }));
  assert.equal(retry.status, 503);
  assert.deepEqual(await retry.json(), { ok: false, retry: true, done: 0, failed: 1, skipped: 0 });
});

async function runSummaryJob(taskIds, outcomes) {
  class SummaryRetryableError extends Error {}
  const attempted = [];
  const route = loadModule("src/app/api/queues/AiSummary/generateSummaryAfterUpsertionQueue/route.ts", {
    ...qstash,
    "@/lib/prisma": { default: { task: { findMany: async () => taskIds.map((id) => ({ id })) } } },
    "@/app/api/ai/_lib/taskSummaries": {
      SummaryRetryableError,
      generateAndStoreTaskSummary: async (id) => {
        attempted.push(id);
        if (outcomes[id] === "broken") throw new Error("broken task");
        if (outcomes[id] === "busy") throw new SummaryRetryableError("busy");
        return outcomes[id] === "empty" ? null : "summary";
      },
    },
  });
  const response = await route.POST(post({ teamId: "team-1" }));
  return { attempted, status: response.status, body: await response.json() };
}

test("HTPR-11157: one broken task never stops the other summaries and the job reports it", async () => {
  const taskIds = Array.from({ length: 41 }, (_, index) => index + 1);
  const result = await runSummaryJob(taskIds, { 1: "broken", 2: "empty" });
  assert.deepEqual(result, { attempted: taskIds, status: 200, body: { ok: false, done: 39, failed: 1, skipped: 1 } });
});

test("HTPR-11157: a retryable task lets the rest finish before the job asks for a retry", async () => {
  const result = await runSummaryJob([1, 2, 3], { 1: "busy", 2: "broken" });
  assert.deepEqual(result, { attempted: [1, 2, 3], status: 503, body: { ok: false, retry: true, done: 1, failed: 2, skipped: 0 } });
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
