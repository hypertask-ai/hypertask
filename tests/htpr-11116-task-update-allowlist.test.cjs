const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const SESSION_USER = 985;
const OTHER_USER = 7;
const AGENT = "agent-owned";
const FORGED_DATE = "2020-01-01T00:00:00.000Z";
const forgedIdentity = {
  uniqueIndex: 2147483647,
  ticketNumber: "HTPR-2147483647",
  userId: OTHER_USER,
  permanentlyDeleteAt: FORGED_DATE,
  hardDeleteProcessingAt: FORGED_DATE,
  createdAt: FORGED_DATE,
  updatedAt: FORGED_DATE,
  archivedAt: FORGED_DATE,
  deletedAt: FORGED_DATE,
  agentId: "agent-forged",
  totalComments: 99,
  inventedColumn: true,
};
const storedTask = {
  id: 101,
  projectId: 15,
  uniqueIndex: 1,
  ticketNumber: "HTPR-1",
  userId: SESSION_USER,
  title: "Before",
  description: "",
  description_: { content: "" },
  section: "Todo",
  sectionId: 1,
  status: "Normal",
  ranking: "a",
  parentTaskId: null,
  cycleId: null,
  dueDate: null,
  recurrence: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  archivedAt: null,
  deletedAt: null,
};
const noop = async () => undefined;
const helpers = load("src/utils/controllers/tasks/singleTaskFieldHelpers.ts");

function putHarness({ agentId = null, initial = {} } = {}) {
  let task = { ...storedTask, ...initial };
  const writes = [];
  const aliases = [];
  const leaseCancellations = [];
  const tx = {
    $executeRaw: noop,
    project: { findUnique: async () => ({ uniqueIdentifier: "HTPR" }) },
    task: {
      findUnique: async () => ({ ...task }),
      update: async ({ data }) => {
        writes.push(data);
        task = { ...task, ...data, dueDate: data.dueDate ? new Date(data.dueDate) : null };
        return { ...task };
      },
    },
    taskNumberAlias: { upsert: async (query) => { aliases.push(query); } },
  };
  const prisma = {
    task: { findUnique: async () => ({ ...task }) },
    project: { findFirst: async () => ({ id: task.projectId }) },
    user: { findUnique: async () => ({ displayName: "Member", photoURL: null, email: "member@example.com" }) },
    agent: { findFirst: async () => ({ id: AGENT }) },
    $transaction: async (callback) => callback(tx),
  };
  const { PUT } = load("src/lib/api/task-writes/update.ts", {
    "@/lib/prisma": { default: prisma },
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError: class extends Error {} }, Status: { Archive: "Archive" } },
    "@/models/model": {},
    "@/models/ActivityModels": {},
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: SESSION_USER, agentId, teamScope: null }) },
    "@/lib/auth/session": {},
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: noop, recordAgentBoardScopeMiss: () => {} },
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: ({ sessionAgentId }) => ({ ok: true, agentId: sessionAgentId ?? null }) },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/realtime/server": { broadcastBoardChange: noop, broadcastTaskChange: noop },
    "@/lib/ai/humanBoardActivity": { recordHumanBoardActivity: noop },
    "@/lib/ai/labelClassifier": { scheduleClassifyTaskAiLabels: () => {} },
    "@/lib/tasks/sameBoardRelations": {},
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {} },
    "@/lib/telemetry/activationOccurrences": { enqueueAgentTaskCompletion: noop },
    "@/lib/cycleService": { assertCycleAssignable: noop, CycleAssignmentError: class extends Error {} },
    "@/lib/mcp/tasks/agentMutationFence": {
      AgentMutationLeaseConflictError: class extends Error {},
      TaskTeamScopeError: class extends Error {},
      assertAgentAssignmentChangeAllowed: noop,
      cancelAgentMutationLeaseForHumanOverride: async () => { leaseCancellations.push(task.id); },
    },
    "@/lib/mcp/tasks/agentDoneLifecycle": { assertAgentMayLeaveDone: noop, AgentDoneLifecycleDeniedError: class extends Error {} },
    "@/lib/mcp/webhooks/outbox": { persistBoardWebhookEvent: async () => [], publishBoardWebhookDeliveries: noop },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskUpdatedWebhook: async () => [], publishAgentWebhookDeliveries: noop },
    "@/utils/controllers/queues/generateSummary": { default: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/comments/extractTaskReferences": { extractTaskReferencesFromCommentText: () => [] },
    "@/utils/controllers/tasks/addRelatedTasks": { addRelatedTasks: noop },
    "@/utils/controllers/tasks/parentTaskAccess": { assertParentTaskOnBoard: noop, ParentTaskCycleError: class extends Error {}, ParentTaskNotFoundError: class extends Error {} },
    "../activities/createActivity": { default: noop },
    "../activities/createTaskMovedActivity": { createTaskMovedActivityInTransaction: noop },
    "../activities/sendTaskMoveNotification": { sendTaskMoveNotificationIfNeeded: noop },
    "../notifications/creation-service/createAndSendNotificationTaskMove": { default: noop },
    "../notifications/agentFirstTaskEmail": { scheduleAgentFirstTaskEmail: () => {} },
    "../description/common-description-create": { default: noop },
    "../turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: noop, upsertAllCommentsToTurbopuffer: noop },
    "../assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "./spawnRecurrence": { sectionIsDone: async () => false, spawnNextRecurrence: noop },
    "./invokeTaskDelete": { permanentlyDeleteTask: noop },
  });
  return {
    writes, aliases, leaseCancellations, stored: () => task,
    put: (fields) => PUT({
      headers: new Headers(),
      json: async () => ({ newTask: { id: task.id, ...fields }, ...(agentId ? { agentId } : {}) }),
    }),
  };
}

function assertServerOwnedFieldsKept(row) {
  for (const field of ["uniqueIndex", "ticketNumber", "userId", "projectId", "createdAt", "archivedAt", "deletedAt"]) {
    assert.deepEqual(row[field], storedTask[field], field);
  }
  for (const field of ["permanentlyDeleteAt", "hardDeleteProcessingAt", "agentId", "totalComments", "inventedColumn"]) {
    assert.equal(field in row, false, field);
  }
}

for (const [caller, agentId] of [["person", null], ["agent", AGENT]]) {
  test(`PUT by a ${caller} saves the title and strips every server-owned column`, async () => {
    const h = putHarness({ agentId });
    const response = await h.put({ title: "After", ...forgedIdentity });
    assert.equal(response.status, 200);
    assert.equal(h.writes.length, 1);
    assert.equal(h.stored().title, "After");
    assertServerOwnedFieldsKept(h.stored());
    assert.notEqual(new Date(h.stored().updatedAt).toISOString(), FORGED_DATE);
    assert.deepEqual(h.aliases, []);
  });

  test(`PUT by a ${caller} cannot trash a task or change its board`, async () => {
    for (const fields of [{ status: "Deleted" }, { projectId: 16 }]) {
      const h = putHarness({ agentId });
      const response = await h.put({ title: "After", ...fields });
      assert.equal(response.status, 400);
      assert.deepEqual(h.writes, []);
    }
  });

  test(`PUT by a ${caller} still saves every editable field`, async () => {
    const h = putHarness({ agentId });
    const edits = {
      title: "After", ranking: "b", parentTaskId: 55, cycleId: 3,
      dueDate: "2026-12-31T00:00:00.000Z", startDate: "2026-12-30T00:00:00.000Z", recurrence: "Weekly",
    };
    const response = await h.put(edits);
    assert.equal(response.status, 200);
    for (const [field, value] of Object.entries(edits)) assert.equal(h.writes[0][field], value, field);
  });
}

test("a person sending only server-owned columns does not cancel an agent's lease", async () => {
  const h = putHarness();
  assert.equal((await h.put({ uniqueIndex: 9, ticketNumber: "HTPR-9", userId: OTHER_USER })).status, 200);
  assert.deepEqual(h.leaseCancellations, []);
});

test("archiving and restoring still set the lifecycle dates on the server", async () => {
  const h = putHarness();
  assert.equal((await h.put({ status: "Archive", archivedAt: FORGED_DATE })).status, 200);
  assert.equal(h.stored().status, "Archive");
  assert.ok(h.stored().archivedAt > new Date(FORGED_DATE));
  assert.equal((await h.put({ status: "Normal" })).status, 200);
  assert.equal(h.stored().archivedAt, null);
});

test("taskUpdateData writes only listed fields unless the caller is the board mover", () => {
  assertServerOwnedFieldsKept({ ...storedTask, ...helpers.taskUpdateData(storedTask, { ...forgedIdentity, projectId: 16 }) });
  assert.equal(helpers.taskUpdateData(storedTask, { status: "Deleted" }).status, "Normal");
  assert.equal(helpers.taskUpdateData(storedTask, { status: "Deleted" }, { allowTrash: true }).status, "Deleted");
  const moved = helpers.taskUpdateData(storedTask, { ...forgedIdentity, projectId: 16 }, { allowProjectChange: true });
  assert.equal(moved.projectId, 16);
  assert.equal(moved.uniqueIndex, forgedIdentity.uniqueIndex);
  assert.equal(moved.ticketNumber, forgedIdentity.ticketNumber);
  assert.equal(moved.userId, SESSION_USER);
  assert.equal("permanentlyDeleteAt" in moved, false);
});

for (const branch of ["explicit rank", "fullscreen", "after the last task", "empty section"]) {
  test(`create (${branch}) records the signed-in user, not body.userId`, async () => {
    const created = [];
    const { POST } = load("src/lib/api/task-writes/create.ts", {
      "./route": { taskWriteRoute: (options) => (body) => options.operation(body, { user: { id: SESSION_USER }, session: { userId: SESSION_USER } }) },
      "@/lib/auth/sessionUserRecord": {},
      "@/lib/auth/resolveActingAgent": { resolveActingAgent: () => ({ ok: true, agentId: null }) },
      "@/lib/media/inlineAgentImages.server": {},
      "@/lib/ai/humanBoardActivity": { recordHumanBoardActivity: noop },
      "@/lib/realtime/server": { broadcastBoardChange: noop },
      "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
      "@/utils/controllers/projects/archivedBoardTickets": { ArchivedBoardTicketError: class extends Error {}, assertBoardTakesNewTickets: noop },
      "@/utils/controllers/tasks/create": { default: async (input) => { created.push(input); return { status: 200, json: { id: 91 } }; } },
      "@/utils/generateRank": { default: () => "b" },
      "@/lib/prisma": { default: {
        section: { findFirst: async () => ({ id: 7, section_title: "Todo" }) },
        task: { findFirst: async () => branch === "empty section" ? null : { id: 90, ranking: "a" }, findUnique: async () => ({ id: 91 }) },
      } },
    });
    const response = await POST({
      title: "New", projectId: 15, sectionId: 7, userId: OTHER_USER,
      ...(branch === "explicit rank" ? { ranking: "c" } : {}),
      ...(branch === "fullscreen" ? { fullScreenTask: true } : {}),
    });
    assert.equal(response.status, 200);
    assert.equal(created.length, 1);
    assert.equal(created[0].userId, SESSION_USER);
  });
}
