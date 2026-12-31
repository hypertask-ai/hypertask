const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const cutoff = new Date("2026-01-01T00:00:00.000Z");
const hyperAi = { id: 332, displayName: "HyperAI", email: "hyperai@example.com", photoURL: null };

function loadSweep({ candidates, updateMany = async () => ({ count: 1 }), cancel = async () => {} }) {
  const calls = { lookups: [], activities: [], notifications: [], tasks: [], boards: [] };
  const { sweepAutoArchives } = loadModule("src/utils/controllers/tasks/sweepAutoArchive.ts", {
    "@/lib/prisma": {
      default: {
        $queryRaw: async () => candidates,
        user: { findUnique: async (args) => { calls.lookups.push(args); return hyperAi; } },
        task: { updateMany },
      },
    },
    "@/utils/controllers/activities/createArchiveActivity": { default: async (args) => { calls.activities.push(args); } },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": {
      default: async (...args) => { calls.notifications.push(args); },
    },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: cancel },
    "@/lib/realtime/server": {
      broadcastBoardChange: async (projectId) => { calls.boards.push(projectId); },
      broadcastTaskChange: async (taskId) => { calls.tasks.push(taskId); },
    },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 332 } },
    "@/models/model": {},
  });
  return { sweepAutoArchives, calls };
}

test("the actor lookup reads only the fields the archive activity stores", async () => {
  const { sweepAutoArchives, calls } = loadSweep({ candidates: [{ id: 1, projectId: 15, cutoff }] });
  assert.equal(await sweepAutoArchives(), 1);
  assert.deepEqual(calls.lookups, [{
    where: { id: 332 },
    select: { id: true, displayName: true, email: true, photoURL: true },
  }]);
  assert.deepEqual(calls.activities, [{
    taskId: 1, fromUserId: 332, fromUserDisplayName: "HyperAI", fromUser: hyperAi, newStatus: "Archive",
  }]);
});

test("the archive activity starts while the due date cancellation is pending", async () => {
  const cancellation = Promise.withResolvers();
  const { sweepAutoArchives, calls } = loadSweep({
    candidates: [{ id: 1, projectId: 15, cutoff }],
    cancel: () => cancellation.promise,
  });
  const sweep = sweepAutoArchives();
  await flush();
  const activitiesWhilePending = calls.activities.length;
  const notificationsWhilePending = calls.notifications.length;
  cancellation.resolve();
  assert.equal(await sweep, 1);
  assert.equal(activitiesWhilePending, 1);
  assert.equal(notificationsWhilePending, 0);
  assert.equal(calls.notifications.length, 1);
});

test("candidates run five at a time and one failure leaves the rest archived", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const gate = Promise.withResolvers();
  const failure = new Error("row failed");
  const started = [];
  const { sweepAutoArchives, calls } = loadSweep({
    candidates: Array.from({ length: 7 }, (_, index) => ({ id: index + 1, projectId: index < 4 ? 15 : 16, cutoff })),
    updateMany: async ({ where }) => {
      started.push(where.id);
      await gate.promise;
      if (where.id === 2) throw failure;
      return { count: 1 };
    },
  });
  const sweep = sweepAutoArchives();
  await flush();
  const startedWhileGated = [...started];
  gate.resolve();
  assert.equal(await sweep, 6);
  assert.deepEqual(startedWhileGated, [1, 2, 3, 4, 5]);
  assert.deepEqual(started, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...calls.tasks].sort(), [1, 3, 4, 5, 6, 7]);
  assert.deepEqual(calls.boards, [15, 16]);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(log.mock.calls[0].arguments[1], failure);
});
