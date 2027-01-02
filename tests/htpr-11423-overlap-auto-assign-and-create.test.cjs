const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function waitUntilStarted(isStarted, label) {
  for (let turn = 0; turn < 200; turn += 1) {
    if (isStarted()) return;
    await flush();
  }
  assert.fail(`${label} did not start`);
}

const sectionRow = (agentId) => ({
  projectId: 15,
  deleted: false,
  autoAssignAgentId: agentId,
  autoAssignUserId: null,
});

function autoAssignHarness({ taskSectionId }) {
  const taskGate = deferred();
  const sectionGate = deferred();
  const taskReads = [];
  const sectionReads = [];
  const assignCalls = [];
  const prisma = {
    task: {
      findUnique: async ({ where }) => {
        taskReads.push(where.id);
        await taskGate.promise;
        return { projectId: 15, sectionId: taskSectionId, status: "Normal" };
      },
    },
    section: {
      findUnique: async ({ where }) => {
        sectionReads.push(where.id);
        await sectionGate.promise;
        return sectionRow(`agent-${where.id}`);
      },
    },
  };
  const { autoAssignForSection } = loadModule("src/utils/controllers/assignees/autoAssignForSection.ts", {
    "@/lib/prisma": { default: prisma },
    "./assign": {
      default: async (_actor, _userId, taskId, agentId, _assignerId, options) => {
        assignCalls.push({ taskId, agentId, expectedSectionId: options.expectedSectionId });
        return { status: 200, json: {} };
      },
    },
  });
  const run = (sectionId) =>
    autoAssignForSection({ taskId: 101, projectId: 15, sectionId, currentUser: { id: 7 } });
  return { run, taskGate, sectionGate, taskReads, sectionReads, assignCalls };
}

test("auto-assign overlaps the task and section reads and reuses the matching section", async () => {
  const h = autoAssignHarness({ taskSectionId: 99 });
  const work = h.run(99);
  await flush();
  assert.deepEqual(h.taskReads, [101]);
  assert.deepEqual(h.sectionReads, [99]);

  h.taskGate.resolve();
  h.sectionGate.resolve();
  assert.equal(await work, "ready");
  assert.deepEqual(h.sectionReads, [99]);
  assert.deepEqual(h.assignCalls, [{ taskId: 101, agentId: "agent-99", expectedSectionId: 99 }]);
});

test("auto-assign uses the task's current section when the hint is stale", async () => {
  const h = autoAssignHarness({ taskSectionId: 100 });
  h.taskGate.resolve();
  h.sectionGate.resolve();
  assert.equal(await h.run(99), "ready");
  assert.deepEqual(h.sectionReads, [99, 100]);
  assert.deepEqual(h.assignCalls, [{ taskId: 101, agentId: "agent-100", expectedSectionId: 100 }]);
});

test("auto-assign reads the section only after the task when there is no hint", async () => {
  const h = autoAssignHarness({ taskSectionId: 100 });
  const work = h.run(null);
  await flush();
  assert.deepEqual(h.taskReads, [101]);
  assert.deepEqual(h.sectionReads, []);

  h.taskGate.resolve();
  h.sectionGate.resolve();
  assert.equal(await work, "ready");
  assert.deepEqual(h.sectionReads, [100]);
  assert.deepEqual(h.assignCalls, [{ taskId: 101, agentId: "agent-100", expectedSectionId: 100 }]);
});

function createHarness() {
  const events = [];
  const descriptionGate = deferred();
  const autoAssignGate = deferred();
  const webhookGate = deferred();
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
        project: { teamId: 2 },
        priority: null,
        taskLabels: [],
      }),
    },
  };
  const prisma = {
    project: { findFirst: async () => ({ id: 15, name: "Board", title: "Board", status: "Normal" }) },
    section: { findFirst: async () => ({ id: 9, section_title: "Backlog" }) },
    task: { findFirst: async () => null },
    team_Activity: { updateMany: async () => ({ count: 1 }) },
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
    "../description/common-description-create": {
      default: async () => {
        events.push("description:start");
        await descriptionGate.promise;
        events.push("description:end");
      },
    },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => undefined },
    "@/lib/ai/labelClassifier": { scheduleClassifyNewTaskAiLabels: () => undefined },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 42 },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/assignees/autoAssignForSection": {
      autoAssignForSection: async () => {
        events.push("autoAssign:start");
        await autoAssignGate.promise;
        events.push("autoAssign:end");
        return "ready";
      },
    },
    "@/lib/mcp/webhooks/taskEvents": {
      createTaskWithBoardWebhookOutbox: async (_db, _actor, callback) => {
        const outcome = await callback(tx);
        return { result: outcome.result, boardWebhookDeliveryIds: [] };
      },
    },
    "@/lib/mcp/webhooks/outbox": {
      publishBoardWebhookDeliveries: async () => {
        events.push("boardWebhooks:start");
        await webhookGate.promise;
        events.push("boardWebhooks:end");
      },
    },
    "@/lib/agentWebhooks/outbox": {
      persistAgentTaskCreatedPending: async () => undefined,
      markAgentTaskCreatedReady: async () => {
        events.push("markReady");
      },
      emitAgentTaskCreatedWebhook: async () => {
        events.push("emitCreated");
      },
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: async () => undefined },
  }).default;
  return { create, events, descriptionGate, autoAssignGate, webhookGate };
}

test("task create initializes the description before auto-assign, overlaps auto-assign with board webhooks, and holds the created webhook", async () => {
  const h = createHarness();
  const work = h.create({
    title: "Task",
    description: "",
    section: "Backlog",
    userId: 7,
    ranking: "rank",
    projectId: 15,
    sectionId: 9,
    index: 1,
    currentUser: { id: 7 },
  });
  await waitUntilStarted(
    () => h.events.includes("description:start") && h.events.includes("boardWebhooks:start"),
    "the description and board webhook wave",
  );
  for (let turn = 0; turn < 10; turn += 1) await flush();
  assert.equal(h.events.includes("autoAssign:start"), false);

  h.descriptionGate.resolve();
  await waitUntilStarted(() => h.events.includes("autoAssign:start"), "auto-assign after description");
  assert.equal(h.events.indexOf("description:end") < h.events.indexOf("autoAssign:start"), true);
  assert.equal(h.events.includes("boardWebhooks:end"), false);

  h.webhookGate.resolve();
  await waitUntilStarted(() => h.events.includes("boardWebhooks:end"), "board webhook completion");
  for (let turn = 0; turn < 10; turn += 1) await flush();
  assert.equal(h.events.includes("markReady"), false);
  assert.equal(h.events.includes("emitCreated"), false);

  h.autoAssignGate.resolve();
  assert.equal((await work).status, 200);
  assert.deepEqual(h.events.slice(-3), ["autoAssign:end", "markReady", "emitCreated"]);
});
