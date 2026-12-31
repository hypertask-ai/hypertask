const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const writer = loadModule("src/lib/timeEntryWriter.ts");
const now = new Date("2026-12-31T10:00:00.000Z");
const enabledTask = { id: 7, projectId: 15, project: { status: "Normal", timeTrackingEnabled: true } };
const disabledTask = { ...enabledTask, project: { status: "Normal", timeTrackingEnabled: false } };
const inTransaction = (name) => (tx) =>
  writer[name]({ $transaction: (operation) => operation(tx) }, 6, 7, {}, now);

const transitions = [
  {
    name: "startTimerInTransaction",
    run: (tx) => writer.startTimerInTransaction(tx, 6, 7, {}, now),
    blockedTasks: [null, disabledTask],
    withoutEntry: { entry: { id: 1, userId: 6, taskId: 7 }, projectId: 15 },
    writesWithoutEntry: ["create"],
  },
  {
    name: "resumeTimerOnActiveBoard",
    run: inTransaction("resumeTimerOnActiveBoard"),
    blockedTasks: [null, disabledTask],
    withoutEntry: null,
    writesWithoutEntry: [],
  },
  ...["stopTimerOnAccessibleBoard", "pauseTimerOnActiveBoard"].map((name) => ({
    name,
    run: inTransaction(name),
    blockedTasks: [null],
    withoutEntry: null,
    writesWithoutEntry: [],
  })),
];

function transaction({ readTask, readEntry }) {
  const writes = [];
  const tx = {
    task: { findFirst: readTask },
    timeEntry: {
      findFirst: readEntry,
      create: async ({ data }) => { writes.push("create"); return { id: 1, ...data }; },
      updateMany: async () => { writes.push("updateMany"); return { count: 1 }; },
    },
  };
  return { tx, writes };
}

const rejecting = (error) => async () => { throw error; };

for (const { name, run, blockedTasks, withoutEntry, writesWithoutEntry } of transitions) {
  test(`${name} starts the board check and timer lookup together`, async () => {
    const started = [];
    let open;
    const opened = new Promise((resolve) => { open = resolve; });
    const gated = (read, value) => async () => { started.push(read); await opened; return value; };
    const { tx, writes } = transaction({
      readTask: gated("task", enabledTask),
      readEntry: gated("entry", null),
    });

    const result = run(tx);
    await new Promise(setImmediate);
    const startedBeforeOpen = [...started];
    open();

    assert.deepEqual(await result, withoutEntry);
    assert.deepEqual(startedBeforeOpen, ["task", "entry"]);
    assert.deepEqual(writes, writesWithoutEntry);
  });

  test(`${name} reports a blocked board ahead of a failed timer lookup`, async () => {
    for (const task of blockedTasks) {
      const { tx, writes } = transaction({
        readTask: async () => task,
        readEntry: rejecting(new Error("entry lookup failed")),
      });
      await assert.rejects(run(tx), writer.TimeTrackingDisabledError);
      assert.deepEqual(writes, []);
    }
  });

  test(`${name} surfaces read failures unchanged, board check first`, async () => {
    const taskError = new Error("board check failed");
    const entryError = new Error("entry lookup failed");
    for (const [readTask, expected] of [
      [async () => enabledTask, entryError],
      [rejecting(taskError), taskError],
    ]) {
      const { tx, writes } = transaction({ readTask, readEntry: rejecting(entryError) });
      await assert.rejects(run(tx), (error) => error === expected);
      assert.deepEqual(writes, []);
    }
  });
}
