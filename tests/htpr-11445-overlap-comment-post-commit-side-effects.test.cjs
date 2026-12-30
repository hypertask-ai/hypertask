const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { prepareCommentNotifications } = loadModule("src/utils/controllers/comments/prepareCommentNotifications.ts");
const flush = () => new Promise((resolve) => setImmediate(resolve));

function start(overrides = {}) {
  const started = [];
  const pending = {};
  const broadcasts = [];
  const track = (name) => () => {
    started.push(name);
    pending[name] = Promise.withResolvers();
    return pending[name].promise;
  };
  const state = { settled: false };
  const run = prepareCommentNotifications({
    dependencies: {
      recordHyperAiCommentOrigin: track("origin"),
      scheduleCommentSummaryGeneration: track("commentSummary"),
      upsertCommentToTurbopuffer: track("search"),
      scheduleTaskSummaryGeneration: track("taskSummary"),
      broadcastInboxChange: async (id) => { broadcasts.push(["inbox", id]); },
      broadcastBoardChange: async (id) => { broadcasts.push(["board", id]); },
      prisma: { task: { update: track("update"), updateMany: track("updateMany") } },
    },
    task: { id: 20, projectId: 15, userId: 7, waitingOnUserId: null, updatedByUserIds: [], ...overrides.task },
    creatorId: 6, creatorIdNum: 6, hyperAiId: 332, taskId: 20, agentId: null,
    inboundEmailId: overrides.inboundEmailId,
    transactionResult: {
      comment: { id: 10, text: "hi", createdAt: new Date(0) },
      resolvedDirectReplyUserId: null,
    },
  });
  run.then(() => { state.settled = true; }, () => { state.settled = true; });
  return { run, started, pending, broadcasts, state };
}

async function withWarnings(body) {
  const original = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args); };
  try {
    await body(warnings);
  } finally {
    console.warn = original;
  }
}

test("comment receipt, comment summary and task update start before any settles", async () => {
  const f = start();
  await flush();
  for (const name of ["origin", "commentSummary", "update"]) assert.ok(f.started.includes(name), name);
  assert.equal(f.state.settled, false);
  for (const work of Object.values(f.pending)) work.resolve();
  await f.run;
  assert.equal(f.started.includes("updateMany"), false);
});

test("the waiting-on clear starts only after the task update completes", async () => {
  const f = start({ task: { waitingOnUserId: 6 } });
  for (const name of ["origin", "commentSummary", "search", "taskSummary"]) f.pending[name].resolve();
  await flush();
  assert.equal(f.started.includes("updateMany"), false);
  f.pending.update.resolve();
  await flush();
  assert.equal(f.started.includes("updateMany"), true);
  assert.deepEqual(f.broadcasts, []);
  assert.equal(f.state.settled, false);
  f.pending.updateMany.resolve({ count: 1 });
  await f.run;
  assert.deepEqual(f.broadcasts, [["inbox", 6], ["board", 15]]);
});

test("inbound email comments start all side effects together and await each one", async () => {
  const names = ["origin", "commentSummary", "search", "taskSummary"];
  for (const last of names) {
    const f = start({ inboundEmailId: "receipt-1" });
    await flush();
    assert.deepEqual([...f.started].sort(), [...names].sort());
    for (const name of names) if (name !== last) f.pending[name].resolve();
    await flush();
    assert.equal(f.state.settled, false, last);
    f.pending[last].resolve();
    await f.run;
  }
});

test("inbound search and task summary failures reject after the other work settles", async () => {
  for (const failing of ["search", "taskSummary"]) {
    const f = start({ inboundEmailId: "receipt-1" });
    const failure = new Error(failing);
    f.pending[failing].reject(failure);
    await flush();
    assert.equal(f.state.settled, false);
    for (const work of Object.values(f.pending)) work.resolve();
    await assert.rejects(f.run, failure);
  }
});

test("other comments return before slow search and task summary work and swallow failures", async () => {
  await withWarnings(async (warnings) => {
    const f = start();
    const errors = Object.fromEntries(["origin", "commentSummary", "search", "taskSummary"].map((name) => [name, new Error(name)]));
    f.pending.origin.reject(errors.origin);
    f.pending.commentSummary.reject(errors.commentSummary);
    f.pending.update.resolve();
    await f.run;
    f.pending.search.reject(errors.search);
    f.pending.taskSummary.reject(errors.taskSummary);
    await flush();
    assert.deepEqual(new Map(warnings), new Map([
      ["[createCommentService] HyperAI comment receipt failed:", errors.origin],
      ["[createCommentService] comment summary schedule failed:", errors.commentSummary],
      ["[createCommentService] search upsert failed:", errors.search],
      ["[createCommentService] task summary schedule failed:", errors.taskSummary],
    ]));
    assert.equal(warnings.length, 4);
  });
});

test("a task update failure still reaches the caller", async () => {
  const f = start({ task: { waitingOnUserId: 6 } });
  const failure = new Error("task update failed");
  f.pending.update.reject(failure);
  for (const name of ["origin", "commentSummary"]) f.pending[name].resolve();
  await assert.rejects(f.run, failure);
  assert.equal(f.started.includes("updateMany"), false);
});
