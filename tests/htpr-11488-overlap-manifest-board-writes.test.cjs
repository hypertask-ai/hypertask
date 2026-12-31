const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const manifest = {
  title: "Board", description: "",
  labels: [{ name: "Bug", color: "red" }, { name: "Idea", color: "blue" }],
  sections: [{ title: "Todo" }],
  tasks: ["A", "B"].map((title) => ({ title, sectionIndex: 0, labelNames: ["Idea"], priority: 0, estimate: 0 })),
};
const sectionRows = [{ id: 101, section_title: "Todo", ranking: "a" }];
const flush = () => new Promise(setImmediate);

function harness({ atomic, failures = [] }) {
  const waves = [];
  const queries = [];
  const analytics = [];
  const deliveries = [];
  let pending = [];
  const step = (name, value) => async (...args) => {
    queries.push([name, args]);
    await new Promise((resolve) => pending.push({ name, resolve }));
    if (failures.includes(name)) throw new Error(name);
    return typeof value === "function" ? value(...args) : value;
  };
  const createLabel = (query) => step(`label:${query.data.value}`, { id: `id-${query.data.value}` })(query);
  const project = { id: 15, title: "Board", name: "project-15", uniqueIdentifier: "TST", createdAt: new Date(0) };
  const db = {
    project: { update: step("project"), updateMany: step("issued"), findUniqueOrThrow: async () => project },
    section: { findMany: step("sections", sectionRows) },
    label: { create: createLabel },
    task: {
      create: step("task", ({ data }) => ({ id: 40 + data.uniqueIndex, projectId: 15, title: data.title, ticketNumber: data.ticketNumber })),
      updateMany: step("tasks"),
    },
    team: { findUnique: async () => ({ title: "Team" }) },
    user: { findUniqueOrThrow: async () => ({ id: 6 }) },
    $transaction: async (run) => run(db),
  };
  const { createBoardFromManifest } = loadModule("src/lib/mcp/boards/createBoardFromManifest.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/api/refusalError": { ServerError: class extends Error {} },
    "@prisma/client": { LogType: { Board: "Board" }, Status: { Normal: "Normal", Deleted: "Deleted" } },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 1 } },
    "@/utils/generateRank": { default: () => "rank" },
    "@/lib/planLimits": { assertBoardRoom: async () => {}, isPlanLimitsEnabled: async () => atomic },
    "@/lib/constants/constants": { PriorityConstants: [], EstimateConstants: [] },
    "@/lib/mcp/webhooks/taskEvents": { persistTaskCreatedWebhook: step("webhook", (_, task) => [`delivery-${task.id}`]) },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async (ids) => { deliveries.push(...ids); } },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskCreatedPending: step("pending") },
    "@/lib/api/task-writes/create-global-effects": { schedulePostCreateWork() {}, createPriorityActivity() {} },
    "@/lib/telemetry/savedWork": {
      enqueueTaskCreated: step("task-analytics", (_, id) => `task-${id}`),
      enqueueBoardCreated: step("board-analytics", "board"),
      processAnalyticsIntentSoon: (key) => analytics.push(key),
    },
    "@vercel/functions": { waitUntil() {} },
    "@/utils/controllers/logs/createLog": { default() {} },
    "@/models/model": {},
    "@/utils/controllers/activities/createEstimateActivity": { default() {} },
    "@/utils/controllers/projects/createProjectWithStableName": { createProjectWithStableName: async () => project },
    "@/utils/controllers/projects/create": { createProjectViewAndCreateDefault: step("view"), updateUniqueIdentifier: step("identifier", "TST") },
    "@/lib/mcp/tasks/services": { createTask: step("task", ({ title }) => ({ id: 41, projectId: 15, title, uniqueIndex: 1 })) },
    "./links": { buildMcpBoardUrl: String, buildMcpTaskUrl: (id, index) => `${id}/${index}` },
  });
  const run = async (creation = {}) => {
    let done = false;
    const outcome = createBoardFromManifest({
      teamId: "team-1", googleAccountId: "google-1", manifest, userId: 6, userEmail: "u@example.test",
      creation: { method: "api", channel: "web", ...creation },
    }).then((result) => ({ result }), (error) => ({ error })).finally(() => { done = true; });
    for (await flush(); !done; await flush()) {
      const wave = pending;
      pending = [];
      if (wave.length) waves.push(wave.map(({ name }) => name));
      for (const { resolve } of wave.reverse()) resolve();
    }
    return outcome;
  };
  return { run, waves, queries, analytics, deliveries };
}

const setup = ["identifier", "sections", "label:Bug", "label:Idea"];
const followUps = ["pending", "webhook", "task-analytics"];
const closing = ["project", "view", "board-analytics"];

test("atomic creation overlaps each wave and keeps manifest order", async () => {
  const board = harness({ atomic: true });
  const { result, error } = await board.run({ firstTaskPointerIndex: 1 });
  assert.equal(error, undefined);
  assert.deepEqual(board.waves, [setup, ["task"], followUps, ["task"], followUps, closing]);
  assert.deepEqual(result.labels, [{ id: "id-Bug", name: "Bug", color: "red" }, { id: "id-Idea", name: "Idea", color: "blue" }]);
  assert.deepEqual(result.tasks.map((task) => [task.title, task.ticketNumber]), [["A", "TST-1"], ["B", "TST-2"]]);
  assert.deepEqual(board.analytics, ["task-41", "task-42", "board"]);
  assert.deepEqual(board.deliveries, ["delivery-41", "delivery-42"]);
  const update = board.queries.find(([name]) => name === "project")[1][0];
  assert.deepEqual(update.data, { issuedUniqueIndex: 2, firstTaskPointerTaskId: 42, firstTaskPointerSectionId: 101 });
});

test("non-atomic creation overlaps label writes and failed-board cleanup", async () => {
  const board = harness({ atomic: false, failures: ["task"] });
  assert.equal((await board.run()).error.message, "task");
  assert.deepEqual(board.waves.slice(-3), [["label:Bug", "label:Idea"], ["task"], ["tasks", "project"]]);
});

test("the first rejection in call order wins in every wave", async () => {
  const cases = [[true, setup], [true, followUps], [true, closing], [false, ["label:Bug", "label:Idea"]], [false, ["tasks", "project"], ["task"]]];
  for (const [atomic, wave, trigger = []] of cases) {
    for (let first = 0; first < wave.length; first += 1) {
      const { error } = await harness({ atomic, failures: [...trigger, ...wave.slice(first)] }).run();
      assert.equal(error.message, wave[first]);
    }
  }
});
