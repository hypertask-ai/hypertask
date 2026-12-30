const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const storedTask = {
  id: 42,
  userId: 6,
  agentId: null,
  projectId: 15,
  title: "Useful ticket",
  ticketNumber: "HTPR-11414",
  project: { teamId: "team-fixture", team: { aiProviderSettings: {} } },
  description_: { content: "Original description" },
  Task_Summary: [],
  comments: [],
};

function harness() {
  const events = [];
  const queries = [];
  const writes = [];
  const descriptions = [];
  const cleared = [];
  const marker = Promise.withResolvers();
  const task = Promise.withResolvers();
  const prisma = {
    task: {
      findUnique: (query) => {
        events.push("task");
        queries.push(query);
        return task.promise;
      },
    },
    task_Summary: { upsert: async (args) => { events.push("write"); writes.push(args); } },
    description: { updateMany: async (args) => { descriptions.push(args); } },
    $transaction: (operations) => Promise.all(operations),
  };
  const { generateAndStoreTaskSummary } = loadModule("src/app/api/ai/_lib/taskSummaries.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/qstash": {},
    "@/lib/redis": {
      getRedis: async () => ({
        set: async () => "OK",
        eval: async () => { events.push("release"); return 1; },
      }),
    },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/lib/ai/prompts/registry": { renderPrompt: (id) => id },
    "@/lib/tasks/redactWaitingActivities": { redactSharedPrivateWaitingActivities: async (rows) => rows },
    "@/app/api/ai/_lib/taskSummaryFreshness": {
      readTaskSummaryStaleMarker: () => { events.push("marker"); return marker.promise; },
      clearTaskSummaryStaleMarker: async (...args) => { events.push("clear"); cleared.push(args); },
    },
    "@/app/api/ai/_lib/modelProvider": {
      resolveAiModel: () => "fixture-model",
      configureAiModelUsage: () => {},
      providerOptionsForAiModel: () => ({}),
    },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayApiKey: async () => "fixture-key" },
    "@/app/api/ai/_lib/systemModelLadder": {
      resolveSystemModel: () => ({ provider: "google", model: "google/gemini-fixture" }),
    },
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (value) => value, isSessionNoise: () => false },
    ai: {
      Output: { object: (value) => value },
      NoObjectGeneratedError: { isInstance: () => false },
      generateText: async () => {
        events.push("generate");
        return { output: { summary: "Fixture summary", descriptionGoodEnough: true } };
      },
    },
  });
  return { generateAndStoreTaskSummary, events, queries, writes, descriptions, cleared, marker, task };
}

test("the stale marker finishes before the single task lookup and the summary is stored", async () => {
  const h = harness();
  const pending = h.generateAndStoreTaskSummary(42);
  await new Promise(setImmediate);
  assert.deepEqual(h.events, ["marker"]);

  h.marker.resolve("7");
  await new Promise(setImmediate);
  assert.deepEqual(h.events, ["marker", "task"]);

  h.task.resolve(storedTask);
  assert.equal(await pending, "Fixture summary");

  assert.equal(h.queries.length, 1);
  assert.deepEqual(h.queries[0].where, { id: 42 });
  assert.equal(h.queries[0].relationLoadStrategy, "join");
  assert.deepEqual(h.events, ["marker", "task", "generate", "write", "clear", "release"]);
  assert.equal(h.writes.length, 1);
  assert.deepEqual(h.writes[0].where, { taskId: 42 });
  assert.match(h.writes[0].create.content, /^Fixture summary\n\n\[hypertask-summary-fingerprint\]: # \([a-f0-9]{64}\)$/);
  assert.equal(h.writes[0].update.content, h.writes[0].create.content);
  assert.deepEqual(h.descriptions, [{ where: { taskId: 42 }, data: { flaggedIncomplete: true } }]);
  assert.deepEqual(h.cleared, [[42, "7"]]);
});

test("a missing task returns null without generating, writing or clearing the marker", async () => {
  const h = harness();
  h.marker.resolve("7");
  h.task.resolve(null);

  assert.equal(await h.generateAndStoreTaskSummary(42), null);
  assert.equal(h.queries.length, 1);
  assert.deepEqual(h.events, ["marker", "task", "release"]);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.cleared, []);
});
