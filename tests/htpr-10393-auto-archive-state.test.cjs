const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadSweep({ candidates, count }) {
  const updates = [];
  const effects = { activities: [], notifications: [], cancels: 0, taskBroadcasts: [], boardBroadcasts: [] };
  const prisma = {
    $queryRaw: async () => candidates,
    user: { findUnique: async () => ({ id: 332, displayName: "HyperAI" }) },
    task: {
      updateMany: async (args) => {
        updates.push(args);
        return { count: typeof count === "function" ? count(args) : count };
      },
    },
  };
  const mod = loadModule("src/utils/controllers/tasks/sweepAutoArchive.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/utils/controllers/tasks/single": { updateTaskSingle: async () => ({ status: 200 }) },
    "@/utils/controllers/activities/createArchiveActivity": { __esModule: true, default: async (args) => effects.activities.push(args) },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { __esModule: true, default: async (...args) => effects.notifications.push(args) },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: async () => { effects.cancels += 1; } },
    "@/lib/realtime/server": {
      broadcastBoardChange: async (...args) => effects.boardBroadcasts.push(args),
      broadcastTaskChange: async (...args) => effects.taskBroadcasts.push(args),
    },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 332 } },
    "@/models/model": {},
  });
  return { sweepAutoArchives: mod.sweepAutoArchives, updates, effects };
}

test("auto-archive fences updateMany on Normal status and updatedAt cutoff", async () => {
  const cutoff = new Date("2026-01-01T00:00:00.000Z");
  const h = loadSweep({ candidates: [{ id: 101, projectId: 15, cutoff }], count: 1 });
  const archived = await h.sweepAutoArchives();
  assert.equal(archived, 1);
  assert.equal(h.updates.length, 1);
  const { where, data } = h.updates[0];
  assert.equal(where.id, 101);
  assert.equal(where.status, "Normal");
  assert.equal(where.updatedAt.lte.getTime(), cutoff.getTime());
  assert.equal(data.status, "Archive");
  assert.ok(!("dueDate" in data) || data.dueDate !== null);
  assert.equal(h.effects.activities.length, 1);
  assert.equal(h.effects.notifications.length, 1);
  assert.equal(h.effects.cancels, 1);
  assert.deepEqual(h.effects.taskBroadcasts.map(([id]) => id), [101]);
  assert.deepEqual(h.effects.boardBroadcasts.map(([id]) => id), [15]);
});

test("auto-archive skips side effects when the fenced update matches no row", async () => {
  const h = loadSweep({ candidates: [{ id: 101, projectId: 15, cutoff: new Date() }], count: 0 });
  const archived = await h.sweepAutoArchives();
  assert.equal(h.updates.length, 1);
  assert.equal(archived, 0);
  assert.deepEqual(h.effects.activities, []);
  assert.deepEqual(h.effects.notifications, []);
  assert.equal(h.effects.cancels, 0);
  assert.equal(h.effects.taskBroadcasts.length, 0);
  assert.equal(h.effects.boardBroadcasts.length, 0);
});

function loadArchive({ taskStatus = "Normal", updateStatus = 200 } = {}) {
  const effects = { updates: [], activities: [], notifications: [], cancels: 0 };
  const prisma = {
    user: { findUnique: async () => ({ displayName: "Member", photoURL: null, email: "member@example.com" }) },
    agent: { findFirst: async () => null },
    task: { findUnique: async () => (taskStatus === null ? null : { status: taskStatus }) },
  };
  const mod = loadModule("src/lib/api/task-writes/archive.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session", verifySession: () => ({ id: 6 }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6, source: "legacy" }) },
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: () => ({ ok: true, agentId: null }) },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => ({ body: {}, status: 400 }) },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/models/model": {},
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { __esModule: true, default: async (...args) => effects.notifications.push(args) },
    "@/utils/controllers/activities/createArchiveActivity": { __esModule: true, default: async (args) => effects.activities.push(args) },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: async () => { effects.cancels += 1; } },
    "@/utils/controllers/tasks/single": {
      updateTaskSingle: async (newTask) => {
        effects.updates.push(newTask);
        return {
          status: updateStatus,
          json: updateStatus === 200 ? { id: newTask.id, projectId: 15, status: newTask.status } : { message: "denied" },
        };
      },
    },
    "@/utils/controllers/notifications/broadcastInboxForTask": { broadcastInboxForTask: async () => {} },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {}, broadcastTaskChange: async () => {} },
  });
  return { POST: mod.POST, effects };
}

async function postArchive(mod, body) {
  const request = {
    headers: new Headers({ cookie: "ht_session=test" }),
    cookies: {},
    url: "/api/tasks/(un)archive",
    method: "POST",
    json: async () => body,
  };
  const response = await mod.POST(request, { userId: 6, source: "legacy" });
  return { status: response.status, body: await response.json() };
}

test("archive route rejects a Deleted target status without side effects", async () => {
  const h = loadArchive();
  const result = await postArchive(h, { taskId: 42, status: "Deleted" });
  assert.equal(result.status, 400);
  assert.equal(h.effects.updates.length, 0);
  assert.equal(h.effects.activities.length, 0);
  assert.equal(h.effects.notifications.length, 0);
  assert.equal(h.effects.cancels, 0);
});

test("archive route rejects trashed tasks", async () => {
  const h = loadArchive({ taskStatus: "Deleted" });
  const result = await postArchive(h, { taskId: 42, status: "Archive" });
  assert.ok(result.status === 400 || result.status === 404);
  assert.equal(h.effects.updates.length, 0);
  assert.equal(h.effects.activities.length, 0);
  assert.equal(h.effects.notifications.length, 0);
});

test("unarchiving does not emit TaskArchived", async () => {
  const h = loadArchive({ taskStatus: "Archive" });
  const result = await postArchive(h, { taskId: 42, status: "Normal" });
  assert.equal(result.status, 200);
  assert.equal(h.effects.updates.length, 1);
  assert.equal(h.effects.updates[0].status, "Normal");
  assert.equal(h.effects.activities.length, 1);
  assert.equal(h.effects.notifications.length, 0);
  assert.equal(h.effects.cancels, 0);
});
