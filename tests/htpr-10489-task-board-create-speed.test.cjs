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

function taskHarness({ index, countValue = 1, overlapSection = false } = {}) {
  const events = [];
  let countCalls = 0;
  const arriveLockReads = barrier(2, "project and unique index");
  const arriveSectionCount = overlapSection ? barrier(2, "section and count") : null;
  const arriveCreateWave = barrier(5, "post-create");
  const tx = {
    $executeRaw: async () => {
      events.push("lock");
    },
    project: {
      findUnique: async () => {
        events.push("findUnique");
        await arriveLockReads();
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
        if (arriveSectionCount) await arriveSectionCount();
        return { id: 9, section_title: "Backlog" };
      },
    },
    task: {
      count: async () => {
        countCalls += 1;
        events.push("count");
        if (arriveSectionCount) await arriveSectionCount();
        return countValue;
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
        await arriveLockReads();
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
  return { create, events, countCalls: () => countCalls };
}

function projectHarness({ teamExists, boardLimitReached }) {
  const events = [];
  const arrive = barrier(2, "team and board limit");
  let teamCalls = 0;
  let quotaCalls = 0;
  const prisma = {
    user: { findUnique: async () => ({ id: 7, accountId: "acct-1" }) },
    team: {
      findFirst: async () => {
        teamCalls += 1;
        events.push("team");
        await arrive();
        return teamExists ? { googleAccountId: "acct-1" } : null;
      },
    },
  };
  const create = loadModule("src/utils/controllers/projects/create.ts", {
    "@/lib/telemetry/savedWork": { enqueueBoardCreated: async () => "key", processAnalyticsIntentSoon: () => undefined },
    "@prisma/client": { LogType: { Board: "Board" }, Prisma: {}, Status: { Normal: "Normal" } },
    "../logs/createLog": { default: () => undefined },
    "@/models/model": {},
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { assertBoardRoom: async () => undefined, isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 400, body: {} }) },
    "@/lib/projectPrefix": { normalizeProjectPrefix: (value) => value, suggestProjectPrefix: () => "BRD" },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { buildDefaultTitle: () => "View" },
    "@/utils/helperFunctions/Views/FilterHelperFunctions": { defaultFilterSettings: {} },
    "./boardQuota": {
      FREE_BOARD_LIMIT_MESSAGE: "Free board limit reached",
      isBoardLimitReached: async () => {
        quotaCalls += 1;
        events.push("quota");
        await arrive();
        return boardLimitReached;
      },
    },
  }).default;
  return { create, events, teamCalls: () => teamCalls, quotaCalls: () => quotaCalls };
}

test("task create skips count for non-first index and overlaps transaction reads and the post-create wave", async () => {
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
  assert.equal(h.countCalls(), 0);
  assert.ok(h.events.indexOf("lock") < h.events.indexOf("findUnique"));
  assert.ok(h.events.indexOf("lock") < h.events.indexOf("allocate"));
  for (const event of ["teamActivity", "logCreated", "publish", "draft:Description", "draft:Comment"]) {
    assert.ok(h.events.includes(event), `missing ${event}`);
  }
});

test("task create with index zero overlaps section existence and task count", async () => {
  const h = taskHarness({ index: 0, countValue: 1, overlapSection: true });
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
  assert.equal(h.countCalls(), 1);
  assert.ok(h.events.includes("section"));
  assert.ok(h.events.includes("count"));
});

test("board create overlaps team lookup and quota check while keeping team denial first", async () => {
  const denied = projectHarness({ teamExists: false, boardLimitReached: true });
  const deniedResult = await denied.create(7, "Board", "team-1", "acct-1", "BRD");
  assert.equal(deniedResult.status, 403);
  assert.deepEqual(deniedResult.json, { message: "You cannot create boards in this team" });
  assert.equal(denied.teamCalls(), 1);
  assert.equal(denied.quotaCalls(), 1);

  const quota = projectHarness({ teamExists: true, boardLimitReached: true });
  const quotaResult = await quota.create(7, "Board", "team-1", "acct-1", "BRD");
  assert.equal(quotaResult.status, 403);
  assert.deepEqual(quotaResult.json, { message: "Free board limit reached" });
  assert.equal(quota.teamCalls(), 1);
  assert.equal(quota.quotaCalls(), 1);
});
