const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const stubs = {};
const agentId = "85b985ac-afe8-41a3-a1ac-d9549a9310c7";
let calls;
let autoAssignResult = "ready";
let teamActivityError = null;

function lazyWrite(run) {
  return { then: (resolve, reject) => Promise.resolve().then(run).then(resolve, reject) };
}

function stubModule(relativePath, exports) {
  stubs[`@/${relativePath.replace(/^src\//, "").replace(/\.ts$/, "")}`] = exports;
}

const prisma = {
  project: { findUnique: async () => ({ name: "project-15", title: "Hypertask Product", status: "Normal" }) },
  task: {
    create: async ({ data, include }) => {
      calls.taskData = data;
      assert.equal(include.project.select.firstTaskPointerTaskId, true);
      return { id: 99, ...data, project: { teamId: 1, firstTaskPointerTaskId: 71 }, priority: null };
    },
  },
  team_Activity: {
    update: (options) => lazyWrite(() => {
      if (teamActivityError) throw teamActivityError;
      calls.teamActivity = options;
    }),
  },
  drafts: { create: (options) => lazyWrite(() => { calls.drafts.push(options); }) },
};
stubModule("src/lib/prisma.ts", { __esModule: true, default: prisma });
stubModule("src/lib/flags.ts", { isFeatureEnabled: async () => false });
stubs["./create"] = { getUniqueTaskCount: async () => 10 };
stubModule("src/utils/generateRank.ts", { __esModule: true, default: () => "a" });
stubModule("src/utils/controllers/description/common-description-create.ts", {
  __esModule: true,
  default: async (options) => { calls.description = options; return options; },
});
stubModule("src/lib/mcp/webhooks/taskEvents.ts", {
  createTaskWithBoardWebhookOutbox: async (db, actor, callback) => {
    calls.boardActor = actor;
    const result = await callback(db);
    calls.firstTaskPointerTaskId = result.firstTaskPointerTaskId;
    return { ...result, boardWebhookDeliveryIds: ["delivery-1"] };
  },
});
stubModule("src/lib/mcp/webhooks/outbox.ts", {
  publishBoardWebhookDeliveries: async (ids) => { calls.deliveries = ids; },
});
stubModule("src/lib/agentWebhooks/outbox.ts", {
  persistAgentTaskCreatedPending: async (_tx, taskId) => { calls.pending = taskId; },
  markAgentTaskCreatedReady: async (taskId) => { calls.ready = taskId; },
  emitAgentTaskCreatedWebhook: async (options) => { calls.agentWebhook = options; },
});
stubModule("src/utils/controllers/assignees/autoAssignForSection.ts", {
  autoAssignForSection: async (options) => {
    calls.autoAssign = options;
    return autoAssignResult;
  },
});
stubModule("src/lib/agentWebhooks/taskCreatedRecovery.ts", {
  recoverPendingAgentTaskCreatedWebhook: async (taskId, actor) => {
    calls.recovery = { taskId, actor };
    return "recovered";
  },
});
const { createTaskCore } = loadModule("src/utils/controllers/tasks/createTaskCore.ts", stubs, { cache: new Map() });

for (const [name, options, expectedAgentId, assignmentResult] of [
  ["agent creation", { agentId }, agentId, "ready"],
  ["legacy creation without an agent", {}, null, "ready"],
  ["explicit null agent", { agentId: null }, null, "ready"],
  ["agent creation with pending assignment recovery", { agentId }, agentId, "pending"],
]) {
  test(`${name} preserves creator and attribution without assigning the creator`, async () => {
    calls = { drafts: [] };
    autoAssignResult = assignmentResult;
    const result = await createTaskCore({
      title: "Remove feature flag htpr-test",
      description: "<p>Remove the released flag.</p>",
      userId: 6,
      projectId: 15,
      sectionId: 1,
      sectionTitle: "Bugs",
      projectIdentifier: "HTPR",
      ranking: "a",
      ...options,
    });
    const actor = { userId: 6, agentId: expectedAgentId };
    assert.equal(calls.taskData.userId, 6);
    assert.equal(calls.taskData.agentId, expectedAgentId);
    assert.equal(result.task.agentId, expectedAgentId);
    assert.equal(result.task.ticketNumber, "HTPR-11");
    assert.equal(calls.firstTaskPointerTaskId, 71);
    assert.deepEqual(result.task.project, { teamId: 1 });
    assert.equal(calls.taskData.assignees, undefined);
    assert.equal(calls.taskData.assigneeId, undefined);
    assert.deepEqual(calls.boardActor, actor);
    assert.equal(calls.description.agentId, options.agentId);
    assert.equal(calls.description.creatorId, 6);
    assert.deepEqual(calls.autoAssign, {
      taskId: 99, projectId: 15, sectionId: 1,
      currentUserId: 6, agentAssignerId: options.agentId,
    });
    assert.equal(calls.pending, 99);
    assert.deepEqual(calls.deliveries, ["delivery-1"]);
    assert.deepEqual(calls.drafts.map(({ data }) => data), [
      { taskId: 99, userId: 6, type: "Comment", projectId: 15, saved: false },
      { taskId: 99, userId: 6, type: "Description", projectId: 15, saved: false, content: "" },
    ]);
    assert.deepEqual(calls.teamActivity.data, { total_tasks: { increment: 1 } });
    if (assignmentResult === "pending") {
      assert.deepEqual(calls.recovery, { taskId: 99, actor });
      assert.equal(calls.agentWebhook, undefined);
    } else {
      assert.equal(calls.ready, 99);
      assert.deepEqual(calls.agentWebhook, { taskId: 99, actor });
    }
  });
}

test("a failed task counter keeps the ticket, its drafts and its webhook", async (t) => {
  calls = { drafts: [] };
  autoAssignResult = "ready";
  teamActivityError = new Error("No team activity row");
  t.after(() => { teamActivityError = null; });
  const logged = t.mock.method(console, "error", () => {});
  const result = await createTaskCore({
    title: "Ticket on a team without an activity row",
    description: "<p>Body</p>",
    userId: 6,
    projectId: 15,
    sectionId: 1,
    sectionTitle: "Bugs",
    projectIdentifier: "HTPR",
    ranking: "a",
  });
  assert.equal(result.task.id, 99);
  assert.equal(calls.drafts.length, 2);
  assert.deepEqual(calls.agentWebhook, { taskId: 99, actor: { userId: 6, agentId: null } });
  assert.deepEqual(
    logged.mock.calls.map((call) => call.arguments).filter(([message]) => message === "[task-create-core] follow-up write failed"),
    [["[task-create-core] follow-up write failed", { taskId: 99, error: teamActivityError }]],
  );
});

test("callers that opt out write no drafts and no task counter", async () => {
  calls = { drafts: [] };
  autoAssignResult = "ready";
  await createTaskCore({
    title: "Starter ticket",
    description: "<p>Body</p>",
    userId: 6,
    projectId: 15,
    sectionId: 1,
    sectionTitle: "Bugs",
    projectIdentifier: "HTPR",
    ranking: "a",
    createDrafts: false,
    updateTeamActivity: false,
  });
  assert.deepEqual(calls.drafts, []);
  assert.equal(calls.teamActivity, undefined);
});
