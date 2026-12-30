const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const blobOmit = { description: true, descriptionJson: true };
const noop = async () => {};
const params = { taskId: 20, targetProjectId: 2, targetSectionId: 3, currentProjectId: 1, currentUser: { id: 7 } };

function loadMover(prisma) {
  return loadModule("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/utils/generateRank": { default: () => "rank" },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 1 },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: noop, scheduleDueDateJob: noop },
    "@/utils/controllers/tasks/single": {
      TASK_IDENTITY_CONFLICT_CODE: "TASK_IDENTITY_CONFLICT",
      updateTaskSingle: async () => assert.fail("a refused move must not write"),
    },
    "@/lib/api/errorMessage": { toErrorMessage: (_body, fallback) => fallback },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "../turbopuffer/turbopufferHelper": { upsertPageToTurbopuffer: noop },
  });
}

function movePrisma({ project, section, access }) {
  return {
    task: { findUnique: async () => ({ id: 20, projectId: 1, subTasks: [] }) },
    project: {
      findUnique: async ({ where }) => (where.id === 2 ? project() : { teamId: "team-a" }),
      findFirst: async (query) => access(query),
    },
    section: { findUnique: async () => section() },
  };
}

test("getTaskWithNestedSubtasks omits description blobs at every nesting level", async () => {
  const queries = [];
  const { getTaskWithNestedSubtasks } = loadMover({
    task: { findUnique: async (query) => { queries.push(query); return null; } },
  });
  assert.equal(await getTaskWithNestedSubtasks(20), null);
  assert.equal(queries.length, 1);
  const [query] = queries;
  assert.equal(query.relationLoadStrategy, "join");
  assert.deepEqual(query.omit, blobOmit);
  assert.deepEqual(query.include.subTasks.omit, blobOmit);
  assert.deepEqual(query.include.subTasks.include.subTasks.omit, blobOmit);
});

test("moveTaskToDifferentBoard overlaps target lookups with the write-access check", async () => {
  const started = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const hold = (name, value) => async () => { started.push(name); await held; return value; };
  const { moveTaskToDifferentBoard } = loadMover(movePrisma({
    project: hold("project", { id: 2 }),
    section: hold("section", { id: 3, projectId: 2 }),
    access: hold("access", null),
  }));
  const pending = moveTaskToDifferentBoard(params);
  await new Promise((resolve) => setImmediate(resolve));
  const startedBeforeRelease = [...started].sort();
  release();
  assert.deepEqual(await pending, { success: false, error: "Target project not found", statusCode: 404 });
  assert.deepEqual(startedBeforeRelease, ["access", "project", "section"]);
});

test("moveTaskToDifferentBoard keeps refusal and error precedence", async () => {
  const fail = (message) => () => { throw new Error(message); };
  const target = () => ({ id: 2 });
  const section = () => ({ id: 3, projectId: 2 });
  const run = (reads) => loadMover(movePrisma(reads)).moveTaskToDifferentBoard(params);
  assert.deepEqual(
    await run({ project: () => null, section: () => null, access: fail("access failed") }),
    { success: false, error: "Target project not found", statusCode: 404 },
  );
  assert.deepEqual(
    await run({ project: target, section: () => null, access: fail("access failed") }),
    { success: false, error: "Target section not found", statusCode: 404 },
  );
  await assert.rejects(run({ project: fail("project failed"), section, access: fail("access failed") }), /project failed/);
  await assert.rejects(run({ project: target, section, access: fail("access failed") }), /access failed/);
});

test("spawnNextRecurrence omits description blobs from its joined task read", async () => {
  const queries = [];
  const { spawnNextRecurrence } = loadModule("src/utils/controllers/tasks/spawnRecurrence.ts", {
    "@/lib/prisma": { default: { task: { findUnique: async (query) => { queries.push(query); return null; } } } },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/planLimitNotifications": { notifyPlanLimitOwner: noop },
    "./createTaskCore": { createTaskCore: async () => assert.fail("a missing task must not spawn") },
    "@/lib/recurrence": { isRecurrenceRule: () => true, nextOccurrence: () => new Date() },
    "@/lib/mcp/boards/columnRole": { columnRoleFor: () => "todo" },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/tasks/duedateQueue": { scheduleDueDateJob: noop },
  });
  assert.equal(await spawnNextRecurrence(4, null, 1), null);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.deepEqual(queries[0].omit, blobOmit);
  assert.deepEqual(queries[0].include.description_, { select: { content: true } });
});
