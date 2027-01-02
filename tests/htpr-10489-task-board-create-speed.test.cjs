const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function barrier(expected, label) {
  let arrived = 0;
  let resolveAll;
  let rejectAll;
  const promise = new Promise((resolve, reject) => {
    resolveAll = resolve;
    rejectAll = reject;
  });
  const timer = setTimeout(() => rejectAll(new Error(`${label} calls did not overlap; saw ${arrived} of ${expected}`)), 2000);
  return () => {
    arrived += 1;
    if (arrived === expected) {
      clearTimeout(timer);
      resolveAll();
    }
    return promise;
  };
}

function taskHarness({ index, existingTask = { id: 1 }, overlapSection = false } = {}) {
  const events = [];
  let existingTaskCalls = 0;
  const arriveSectionLookups = overlapSection ? barrier(2, "section and existing task") : null;
  const arriveCreateWave = barrier(5, "post-create");
  const tx = {
    $executeRaw: async () => {
      events.push("lock");
    },
    project: {
      findUnique: async () => {
        events.push("findUnique");
        return { uniqueIdentifier: "TEST", firstTaskPointerTaskId: null };
      },
    },
    task: {
      create: async ({ data }) => {
        events.push("create");
        return {
          ...data,
          id: 101,
          projectId: 15,
          status: "Normal",
          dueDate: null,
          startDate: null,
          project: { teamId: 2 },
          priority: data.priority ? { id: "priority", ...data.priority.create } : null,
          taskLabels: [],
        };
      },
    },
  };
  const prisma = {
    project: {
      findFirst: async () => ({ id: 15, name: "Board", title: "Board", status: "Normal" }),
    },
    section: {
      findFirst: async () => {
        events.push("section");
        if (arriveSectionLookups) await arriveSectionLookups();
        return { id: 9, section_title: "Backlog" };
      },
    },
    task: {
      findFirst: async () => {
        existingTaskCalls += 1;
        events.push("existingTask");
        if (arriveSectionLookups) await arriveSectionLookups();
        return existingTask;
      },
    },
    team_Activity: {
      updateMany: async () => {
        events.push("teamActivity");
        await arriveCreateWave();
        return { count: 1 };
      },
      create: async () => undefined,
    },
    drafts: {
      create: async ({ data }) => {
        events.push(`draft:${data.type}`);
        await arriveCreateWave();
        return data;
      },
    },
  };
  const create = loadModule("src/utils/controllers/tasks/create.ts", {
    "@vercel/functions": { waitUntil: () => undefined },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 400, body: {} }) },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => undefined },
    "@/utils/controllers/projects/archivedBoardTickets": { ArchivedBoardTicketError: class extends Error {}, assertBoardTakesNewTickets: async () => undefined },
    "../description/common-description-create": { default: async () => undefined },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/logs/quietPersonalLog": {
      logPersonal: async (_userId, _action, meta) => {
        if (meta?.outcome === "started") {
          events.push("logStarted");
          return;
        }
        events.push("logCreated");
        await arriveCreateWave();
      },
    },
    "@/lib/ai/labelClassifier": { scheduleClassifyNewTaskAiLabels: () => undefined },
    "./getNextUniqueTaskIndex": {
      getNextUniqueTaskIndex: async () => {
        events.push("allocate");
        return 42;
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/lib/mcp/webhooks/taskEvents": {
      createTaskWithBoardWebhookOutbox: async (_db, _actor, callback) => {
        const outcome = await callback(tx);
        return { result: outcome.result, boardWebhookDeliveryIds: ["delivery-1"] };
      },
    },
    "@/lib/mcp/webhooks/outbox": {
      publishBoardWebhookDeliveries: async () => {
        events.push("publish");
        await arriveCreateWave();
      },
    },
    "@/lib/agentWebhooks/outbox": {
      persistAgentTaskCreatedPending: async () => undefined,
      markAgentTaskCreatedReady: async () => undefined,
      emitAgentTaskCreatedWebhook: async () => undefined,
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      upsertTaskToTurbopuffer: async () => {
        events.push("index");
      },
    },
  }).default;
  return { create, events, existingTaskCalls: () => existingTaskCalls };
}

test("task create skips the existing task lookup for non-first index and overlaps the post-create wave", async () => {
  const h = taskHarness({ index: 1 });
  const result = await h.create({
    title: "Speed task",
    description: "",
    section: "Backlog",
    userId: 7,
    ranking: "rank-1",
    projectId: 15,
    sectionId: 9,
    index: 1,
    currentUser: { id: 7 },
  });

  assert.equal(result.status, 200);
  assert.equal(h.existingTaskCalls(), 0);
  assert.ok(h.events.indexOf("lock") < h.events.indexOf("findUnique"));
  assert.ok(h.events.indexOf("findUnique") < h.events.indexOf("allocate"));
  for (const event of ["teamActivity", "logCreated", "publish", "draft:Description", "draft:Comment"]) {
    assert.ok(h.events.includes(event), `missing ${event}`);
  }
});

test("task create with index zero overlaps section and existing task lookups", async () => {
  const h = taskHarness({ index: 0, existingTask: { id: 1 }, overlapSection: true });
  const result = await h.create({
    title: "Urgent task",
    description: "",
    section: "Backlog",
    userId: 7,
    ranking: "rank-0",
    projectId: 15,
    sectionId: 9,
    index: 0,
    currentUser: { id: 7 },
  });

  assert.equal(result.status, 200);
  assert.equal(h.existingTaskCalls(), 1);
  assert.ok(h.events.includes("section"));
  assert.ok(h.events.includes("existingTask"));
});
