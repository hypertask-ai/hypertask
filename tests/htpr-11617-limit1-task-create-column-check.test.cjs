const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function createHarness(existingTask) {
  const lookups = [];
  const tx = {
    $executeRaw: async () => undefined,
    project: { findUnique: async () => ({ uniqueIdentifier: "TEST", firstTaskPointerTaskId: null }) },
    task: {
      create: async ({ data }) => ({
        ...data,
        id: 101,
        status: "Normal",
        dueDate: null,
        startDate: null,
        project: { teamId: null },
        priority: data.priority ? { id: "priority", ...data.priority.create } : null,
        taskLabels: [],
      }),
    },
  };
  const prisma = {
    project: { findFirst: async () => ({ id: 15, name: "Board", title: "Board", status: "Normal" }) },
    section: { findFirst: async () => ({ id: 9, section_title: "Backlog" }) },
    task: {
      findFirst: async (args) => {
        lookups.push(args);
        return existingTask;
      },
    },
    drafts: { create: async () => undefined },
  };
  const create = loadModule("src/utils/controllers/tasks/create.ts", {
    "@vercel/functions": { waitUntil: () => undefined },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 400, body: {} }) },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => undefined },
    "@/utils/controllers/projects/archivedBoardTickets": {
      ArchivedBoardTicketError: class extends Error {},
      assertBoardTakesNewTickets: async () => undefined,
    },
    "../description/common-description-create": { default: async () => undefined },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => undefined },
    "@/lib/ai/labelClassifier": { scheduleClassifyNewTaskAiLabels: () => undefined },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 42 },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/lib/mcp/webhooks/taskEvents": {
      createTaskWithBoardWebhookOutbox: async (_db, _actor, run) => ({
        result: (await run(tx)).result,
        boardWebhookDeliveryIds: [],
      }),
    },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => undefined },
    "@/lib/agentWebhooks/outbox": {
      persistAgentTaskCreatedPending: async () => undefined,
      markAgentTaskCreatedReady: async () => undefined,
      emitAgentTaskCreatedWebhook: async () => undefined,
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: async () => undefined },
  }).default;
  const run = (index) => create({
    title: "Task",
    description: "",
    section: "Backlog",
    userId: 7,
    ranking: "rank",
    projectId: 15,
    sectionId: 9,
    index,
    currentUser: { id: 7 },
  });
  return { run, lookups };
}

for (const [label, existingTask, priority] of [
  ["an occupied column makes the top task urgent", { id: 1 }, "Urgent"],
  ["an empty column leaves the top task without a priority", null, null],
]) {
  test(`HTPR-11617: ${label} using one id-only lookup`, async () => {
    const { run, lookups } = createHarness(existingTask);
    const result = await run(0);
    assert.equal(result.status, 200);
    assert.equal(result.json.priority?.Priority_Value ?? null, priority);
    assert.deepEqual(lookups, [{ where: { sectionId: 9, status: "Normal" }, select: { id: true } }]);
  });
}

for (const index of [undefined, 1]) {
  test(`HTPR-11617: index ${index} skips the column lookup`, async () => {
    const { run, lookups } = createHarness({ id: 1 });
    const result = await run(index);
    assert.equal(result.status, 200);
    assert.equal(result.json.priority, null);
    assert.deepEqual(lookups, []);
  });
}
