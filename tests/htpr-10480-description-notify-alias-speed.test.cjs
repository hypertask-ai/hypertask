const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function gate(count) {
  const started = [];
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const timer = setTimeout(release, 300);
  timer.unref?.();
  return { started, call(name, value) {
    started.push(name);
    if (started.length === count) { clearTimeout(timer); release(); }
    return ready.then(() => value);
  } };
}

test("HTPR-10480: description snapshot reads and version writes overlap under the lock", async () => {
  const reads = gate(2), writes = gate(2), order = [];
  const tx = {
    $executeRaw: async () => { order.push("lock"); },
    description: {
      findUnique: async () => { order.push("read"); return reads.call("findUnique", { content: "<p>old</p>" }); },
      upsert: async (args) => { order.push("upsert"); return writes.call("upsert", { ...args.create }); },
    },
    docVersion: {
      count: async () => { order.push("count"); return reads.call("count", 2); },
      create: async (args) => { order.push("create"); return writes.call("create", { ...args.data }); },
    },
  };
  const loaded = loadModule("src/utils/controllers/description/common-description-create.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/lib/mcp/tasks/agentMutationFence": { assertAgentAssignmentChangeAllowed: async () => {} },
  });
  const result = await loaded.default({ taskId: 7, creatorId: 3, actingUserId: 3, content: "<p>new</p>" });
  assert.deepEqual(reads.started, ["findUnique", "count"]);
  assert.deepEqual(writes.started, ["create", "upsert"]);
  assert.equal(result.taskId, 7);
  assert.ok(order.indexOf("lock") < order.indexOf("read"));
});

test("HTPR-10480: reminders overlap mute checks with reminder reads", async () => {
  const singleReads = gate(2), batchReads = gate(2), broadcast = [];
  const database = {
    projectMute: { findUnique: async () => singleReads.call("mute", { id: "m" }) },
    reminder: { findFirst: async () => singleReads.call("reminder", null) },
    notification: { create: async () => { throw new Error("muted single recipient"); } },
  };
  const tx = {
    projectMute: { findMany: async () => batchReads.call("mute", [{ userId: 1 }]) },
    reminder: { findMany: async () => batchReads.call("reminder", []) },
    notification: { createMany: async () => { throw new Error("muted batch"); } },
  };
  const loaded = loadModule("src/utils/controllers/notifications/creation-service/check-reminder_create-notification.ts", {
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/reminders/invokeReminder": { default: async () => {} },
    "@/lib/realtime/server": { broadcastInboxChange: (...args) => broadcast.push(args) },
    "@/lib/taskCardActions/writeLocks": { withTaskInboxWriteLock: async (_taskId, run) => run(tx) },
    "../get-userSettings-preference": { getUserPreferenceFromUserId: async () => null },
  });
  assert.equal(await loaded.default(1, 15, 99, { userId: 1, fromUserId: 2, type: "Comment" }, false, database), undefined);
  assert.deepEqual(singleReads.started, ["mute", "reminder"]);
  await loaded.checkRemindersAndCreateNotifications([1], 15, 99, { fromUserId: 2, type: "Comment" });
  assert.deepEqual(batchReads.started, ["mute", "reminder"]);
  assert.equal(broadcast.length, 0);
});

test("HTPR-10480: prefix alias lookup overlaps task and moved-alias reads", async () => {
  const reads = gate(2);
  let aliasArgs = null;
  const prisma = {
    projectPrefixAlias: { findMany: async () => [{ projectId: 15 }] },
    task: { findMany: async () => reads.call("task", []) },
    taskNumberAlias: { findMany: async (args) => { aliasArgs = args; return reads.call("alias", []); } },
  };
  const loaded = loadModule("src/utils/controllers/projects/findPrefixAliasTasks.ts", { "@/lib/prisma": { default: prisma } });
  assert.deepEqual(await loaded.findPrefixAliasTasks("HTPR-42", {}, null), []);
  assert.deepEqual(reads.started, ["task", "alias"]);
  assert.equal(aliasArgs.relationLoadStrategy, "join");
});
