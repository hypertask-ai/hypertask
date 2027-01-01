const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 2547;
const PROJECT_ID = 15;
const TASK_ID = 42;
const ID_ONLY = { id: true };

function pickSelected(row, select) {
  if (!row) return null;
  if (!select) return { ...row };
  return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

function fixture({ projectStatus = "Archive", taskStatus = "Archive", leftover = null } = {}) {
  const calls = [];
  const state = {
    project: { id: PROJECT_ID, ownerId: USER_ID, status: projectStatus, title: "board" },
    task: { id: TASK_ID, userId: USER_ID, projectId: PROJECT_ID, status: taskStatus, description: "wide" },
    saved: null,
  };
  const record = (name, args) => calls.push({ name, args });
  const named = (name) => calls.filter((call) => call.name === name).map((call) => call.args);
  const tx = {
    project: {
      upsert: async ({ select }) => pickSelected(state.project, select),
      update: async (args) => {
        record("project.update", args);
        Object.assign(state.project, args.data);
        return pickSelected(state.project, args.select);
      },
    },
    task: {
      findFirst: async ({ select }) => pickSelected(state.task, select),
      update: async (args) => {
        record("task.update", args);
        Object.assign(state.task, args.data);
        return pickSelected(state.task, args.select);
      },
      updateMany: async () => ({ count: 1 }),
    },
    savedContent: {
      create: async (args) => {
        record("tx.savedContent.create", args);
        state.saved = { ...args.data };
        return pickSelected(state.saved, args.select);
      },
      findUnique: async (args) => {
        record("tx.savedContent.findUnique", args);
        return state.saved?.id === args.where.id ? pickSelected(state.saved, args.select) : null;
      },
    },
  };
  const prisma = {
    $transaction: async (run) => run(tx),
    task: tx.task,
    savedContent: {
      findUnique: async (args) => {
        record("savedContent.findUnique", args);
        return pickSelected(leftover && { ...leftover, id: args.where.id }, args.select);
      },
      deleteMany: async (args) => {
        record("savedContent.deleteMany", args);
        return { count: 1 };
      },
    },
  };
  const probe = loadModule("src/lib/taskCardActions/writeProbe.ts", {
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "./writeLocks": { withTaskStarWriteLock: async (_taskId, run) => run(tx) },
  });
  return { probe, state, named };
}

test("restoring a trashed fixture returns only ids from both updates", async () => {
  const { probe, state, named } = fixture({ projectStatus: "Deleted", taskStatus: "Deleted" });
  assert.deepEqual(await probe.ensureTaskWriteProbeFixture(USER_ID), { id: TASK_ID });

  const [projectUpdate, ...otherProjectUpdates] = named("project.update");
  assert.deepEqual(otherProjectUpdates, []);
  assert.deepEqual(projectUpdate, {
    where: { id: PROJECT_ID },
    data: { status: "Archive" },
    select: ID_ONLY,
  });

  const [taskUpdate, ...otherTaskUpdates] = named("task.update");
  assert.deepEqual(otherTaskUpdates, []);
  assert.deepEqual(taskUpdate.where, { id: TASK_ID });
  assert.deepEqual(taskUpdate.select, ID_ONLY);
  assert.equal(taskUpdate.data.deletedAt, null);
  assert.equal(taskUpdate.data.permanentlyDeleteAt, null);

  assert.equal(state.project.status, "Archive");
  assert.equal(state.task.status, "Archive");
});

test("an archived fixture is reused without updates", async () => {
  const { probe, named } = fixture();
  assert.deepEqual(await probe.ensureTaskWriteProbeFixture(USER_ID), { id: TASK_ID });
  assert.deepEqual(named("project.update"), []);
  assert.deepEqual(named("task.update"), []);
});

test("a healthy probe reads back only ids", async () => {
  const { probe, named } = fixture();
  const result = await probe.runTaskWriteProbe(USER_ID);
  assert.equal(result.status, "healthy");
  assert.equal(result.rolledBack, true);
  assert.equal(result.lockedTaskId, TASK_ID);

  const byProbeRow = { where: { id: result.probeRowId }, select: ID_ONLY };
  const [created] = named("tx.savedContent.create");
  assert.deepEqual(created.select, ID_ONLY);
  assert.deepEqual(created.data, {
    id: result.probeRowId,
    userId: USER_ID,
    taskId: TASK_ID,
    projectId: PROJECT_ID,
    commentId: null,
    type: "Private",
  });
  assert.deepEqual(named("tx.savedContent.findUnique"), [byProbeRow]);
  assert.deepEqual(named("savedContent.findUnique"), [byProbeRow]);
  assert.deepEqual(named("savedContent.deleteMany"), []);
});

test("a persisted probe row is still reported and removed", async () => {
  const { probe, named } = fixture({ leftover: { type: "Private" } });
  const result = await probe.runTaskWriteProbe(USER_ID);
  assert.deepEqual(result, {
    status: "broken",
    error: "probe rollback failed: throwaway row persisted",
  });
  const [verified] = named("savedContent.findUnique");
  assert.deepEqual(named("savedContent.deleteMany"), [{ where: verified.where }]);
});
