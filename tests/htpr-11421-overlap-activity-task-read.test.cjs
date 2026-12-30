const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const TASK_ID = 91;
const settle = () => new Promise(setImmediate);

function setup({ task = { updatedByUserIds: [], userId: 123 }, commentGate, taskGate } = {}) {
  const calls = { started: [], creates: [], reads: [], updates: [], summaries: [] };
  const client = {
    comment: {
      create: async ({ data }) => {
        calls.started.push("comment.create");
        calls.creates.push(data);
        await commentGate;
        return { id: 44, ...data };
      },
    },
    task: {
      findUnique: async (query) => {
        calls.started.push("task.findUnique");
        calls.reads.push(query);
        await taskGate;
        return task;
      },
      update: async (query) => {
        calls.started.push("task.update");
        calls.updates.push(query);
        return {};
      },
    },
  };
  const load = (prisma) => loadModule("src/utils/controllers/activities/createActivity.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/queues/generateSummary": { default: (input) => { calls.summaries.push(input); } },
  }).default;
  return {
    calls,
    client,
    run: (input) => load(client)({ taskId: TASK_ID, ...input }),
    runInTransaction: (input) => load({})({ taskId: TASK_ID, transaction: client, ...input }),
  };
}

const move = (data = { fromUserId: 6 }) => ({ type: "TaskMove", data });

test("outside a transaction the activity write and task read start together", async () => {
  const commentGate = Promise.withResolvers();
  const taskGate = Promise.withResolvers();
  const { calls, run } = setup({ commentGate: commentGate.promise, taskGate: taskGate.promise });
  const pending = run({ activityBody: move() });
  await settle();
  const startedBeforeRelease = [...calls.started];
  commentGate.resolve();
  taskGate.resolve();
  const comment = await pending;
  assert.deepEqual(startedBeforeRelease, ["comment.create", "task.findUnique"]);
  assert.deepEqual(calls.reads, [
    { where: { id: TASK_ID }, select: { updatedByUserIds: true, userId: true } },
  ]);
  assert.equal(comment.id, 44);
  assert.deepEqual(comment.activity, move());
});

test("inside a transaction the task read waits for the activity write", async () => {
  const commentGate = Promise.withResolvers();
  const { calls, runInTransaction } = setup({ commentGate: commentGate.promise });
  const pending = runInTransaction({ activityBody: move() });
  await settle();
  const startedBeforeRelease = [...calls.started];
  commentGate.resolve();
  const comment = await pending;
  assert.deepEqual(startedBeforeRelease, ["comment.create"]);
  assert.deepEqual(calls.started, ["comment.create", "task.findUnique", "task.update"]);
  assert.deepEqual(calls.summaries, []);
  assert.equal(comment.id, 44);
});

for (const mode of ["run", "runInTransaction"]) {
  test(`${mode} without an actor or summary skips the task read`, async () => {
    const harness = setup();
    const comment = await harness[mode]({ activityBody: move({}), runTaskSummary: false });
    assert.deepEqual(harness.calls.started, ["comment.create"]);
    assert.deepEqual(harness.calls.summaries, []);
    assert.equal(comment.id, 44);
  });
}

test("a description update without an actor skips the task read and still schedules a summary", async () => {
  const { calls, run } = setup();
  await run({ activityBody: { type: "TaskDescriptionUpdate", data: {} } });
  assert.deepEqual(calls.started, ["comment.create"]);
  assert.deepEqual(calls.summaries, [{ taskId: TASK_ID, activityOnlyOwnerId: null }]);
});

test("a summary without an actor still reads the task owner", async () => {
  const { calls, run } = setup();
  await run({ activityBody: move({}) });
  assert.deepEqual(calls.started, ["comment.create", "task.findUnique"]);
  assert.deepEqual(calls.summaries, [{ taskId: TASK_ID, activityOnlyOwnerId: 123 }]);
});

for (const [name, data] of [
  ["fromUserId", { fromUserId: 6 }],
  ["fromUser.id", { fromUser: { id: 6 } }],
]) {
  test(`a new actor from ${name} is added to the task updaters`, async () => {
    const { calls, run } = setup({ task: { updatedByUserIds: [7], userId: 123 } });
    await run({ activityBody: move(data) });
    assert.equal(calls.updates.length, 1);
    const [{ where, data: { updatedAt, ...changes } }] = calls.updates;
    assert.deepEqual(where, { id: TASK_ID });
    assert.ok(updatedAt instanceof Date);
    assert.deepEqual(changes, { updatedByUserIds: { push: 6 } });
    assert.deepEqual(calls.summaries, [{ taskId: TASK_ID, activityOnlyOwnerId: 123 }]);
  });
}

test("an actor already among the task updaters is not added again", async () => {
  const { calls, run } = setup({ task: { updatedByUserIds: [6], userId: 123 } });
  await run({ activityBody: { type: "TaskDescriptionUpdate", data: { fromUserId: 6 } } });
  assert.deepEqual(calls.updates, []);
  assert.deepEqual(calls.summaries, [{ taskId: TASK_ID, activityOnlyOwnerId: null }]);
});
