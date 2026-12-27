const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const never = (name) => async () => { throw new Error(`unexpected ${name}`); };
const lifecycle = loadModule("src/lib/mcp/agents/lifecycle.ts");

function agentSetup({ rows, revokedAt = null } = {}) {
  const row = {
    id: "agent-1", displayName: "Runner", photoURL: null, revokedAt, archivedAt: null, runtimeType: "EXTERNAL",
    mcpTokenHash: null, mcpTokenJti: null, credentialTeamId: null, credentialTeamAccessBinding: null,
  };
  const reads = [row];
  const writes = [];
  const database = {
    agent: {
      findFirst: async () => {
        if (reads.length === 0) throw new Error("unexpected agent read");
        return reads.shift();
      },
      updateManyAndReturn: async (args) => {
        writes.push(args);
        const { runtimeGeneration: _generation, ...data } = args.data;
        return rows ?? [{ ...row, ...data }];
      },
    },
    user: { findUnique: async () => ({ email: "owner@example.com" }) },
  };
  const deps = {
    mintToken: () => "minted",
    clearRuntime: async () => {},
    credentialFields: (token) => ({ mcpTokenHash: token && `hash:${token}`, mcpTokenJti: token && `jti:${token}` }),
  };
  return { row, reads, writes, database, launch: () => lifecycle.launchOwnedAgent(database, deps, 6, "agent-1") };
}

test("launch answers from the returned row and reveals its token", async () => {
  const { launch, writes } = agentSetup({ revokedAt: new Date(0) });
  const result = await launch();
  assert.deepEqual([result.status, result.token, result.alreadyRunning, result.agent.revokedAt], ["ok", "minted", false, null]);
  assert.deepEqual(writes[0].where, { id: "agent-1", userId: 6, revokedAt: { not: null } });
});

test("launch hides the token when the returned row holds another credential", async () => {
  const setup = agentSetup({ revokedAt: new Date(0) });
  setup.database.agent.updateManyAndReturn = async () => [{ ...setup.row, revokedAt: null, mcpTokenHash: "hash:other" }];
  const result = await setup.launch();
  assert.deepEqual([result.status, result.token, result.alreadyRunning], ["ok", null, false]);
});

test("a lost launch race rereads the agent and never reveals a token", async () => {
  const running = agentSetup({ revokedAt: new Date(0), rows: [] });
  running.reads.push({ ...running.row, revokedAt: null });
  const result = await running.launch();
  assert.deepEqual([result.status, result.token, result.alreadyRunning, result.agent.revokedAt], ["ok", null, true, null]);
  const gone = agentSetup({ revokedAt: new Date(0), rows: [] });
  gone.reads.push(null);
  assert.deepEqual(await gone.launch(), { status: "not_found" });
});

test("archive and rename answer from the returned row, or not found when it vanished", async () => {
  for (const [run, check] of [
    [(db) => lifecycle.archiveOwnedAgent(db, 6, "agent-1", true), (agent) => assert.ok(agent.archivedAt instanceof Date)],
    [(db) => lifecycle.renameOwnedAgent(db, 6, "agent-1", "Helper"), (agent) => assert.equal(agent.displayName, "Helper")],
  ]) {
    const saved = agentSetup();
    const result = await run(saved.database);
    assert.equal(result.status, "ok");
    check(result.agent);
    assert.deepEqual(saved.writes[0].where, { id: "agent-1", userId: 6 });
    assert.deepEqual(await run(agentSetup({ rows: [] }).database), { status: "not_found" });
  }
});

async function unarchive(rows) {
  const siblingWrites = [], broadcasts = [];
  const { POST } = loadModule("src/lib/api/notification-writes/unarchive-by-id.ts", {
    "./board-access": { boardAccessNotificationWrite: async () => null },
    "@/lib/api/task-writes/route": { taskWriteRoute: ({ operation }) => async (request, session) => operation(await request.json(), session, request) },
    "@/lib/auth/getSessionUser": { getSessionUser: never("session read") },
    "@/lib/realtime/server": { socketIdFromHeader: () => undefined, broadcastInboxChange: async (userId) => { broadcasts.push(userId); } },
    "@/lib/prisma": { default: { notification: {
      findMany: async () => [],
      updateManyAndReturn: async ({ where, data }) => {
        assert.deepEqual(where, { id: 20, userId: 6 });
        return rows.map((row) => ({ ...row, ...data }));
      },
      findUniqueOrThrow: never("notification reread"),
      updateMany: async (args) => { siblingWrites.push(args); return { count: 0 }; },
    } } },
  });
  const response = await POST({ headers: new Headers(), json: async () => ({ notificationId: 20 }) }, { userId: 6 });
  return { status: response.status, body: await response.json(), siblingWrites, broadcasts };
}

test("unarchive returns the restored row without rereading it", async () => {
  const row = { id: 20, userId: 6, taskId: 42, type: "Comment", status: "Archive", archivedAt: "2026-12-01" };
  const result = await unarchive([row]);
  assert.deepEqual([result.status, result.body], [200, { ...row, status: "Normal", archivedAt: null }]);
  assert.deepEqual(result.siblingWrites[0].where, { id: { not: 20 }, type: "Comment", userId: 6, taskId: 42 });
  assert.deepEqual(result.broadcasts, [6]);
});

test("unarchive answers 404 with no sibling write when nothing matched", async () => {
  assert.deepEqual(await unarchive([]), { status: 404, body: { message: "Notification not found" }, siblingWrites: [], broadcasts: [] });
});

test("time entry updates keep the author name, or answer null when the write matches nothing", async () => {
  const { updateTimeEntryOnActiveBoard } = loadModule("src/lib/timeEntryWriter.ts");
  const row = { id: 9, taskId: 7, userId: 6, note: "old", startedAt: new Date(0), endedAt: new Date(1000) };
  const run = (matched) => {
    const tx = { timeEntry: {
      findFirst: async () => ({ ...row, task: { projectId: 15 }, user: { displayName: "Ada" } }),
      updateManyAndReturn: async ({ data }) => (matched ? [{ ...row, ...data }] : []),
      findUnique: never("time entry reread"),
    } };
    const client = { $transaction: (operation) => operation(tx) };
    return updateTimeEntryOnActiveBoard(client, { userId: 6, entryId: 9, projectWhere: {} }, () => ({ note: "new" }));
  };
  assert.deepEqual(await run(true), { entry: { ...row, note: "new", user: { displayName: "Ada" } }, projectId: 15 });
  assert.equal(await run(false), null);
});

async function setInbox(active, { reads = [], agentId = null } = {}) {
  const calls = [];
  const write = (name) => async () => { calls.push(name); return { count: 0 }; };
  const tx = {
    $queryRaw: async () => [{ projectId: 15 }],
    notification: {
      findFirst: async () => {
        calls.push("read");
        if (reads.length === 0) throw new Error("unexpected inbox read");
        return reads.shift();
      },
      updateMany: write("archive"),
    },
    reminder: { updateMany: write("reminders") },
  };
  const { setTaskMovedToInboxState } = loadModule("src/lib/taskCardActions/inboxState.ts", {
    "./writeLocks": { withTaskInboxWriteLock: async (_taskId, run) => run(tx) },
    "@/lib/realtime/server": { broadcastInboxChange: async () => {} },
    "@/lib/mcp/tasks/agentMutationFence": { lockTaskTeamScope: async () => {} },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => { calls.push("create"); } },
    "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: never("snooze sync") },
  });
  return { state: await setTaskMovedToInboxState({ userId: 6, agentId, taskId: 42, projectId: 15 }, active), calls };
}

test("inbox state skips the final lookup when the answer is already known", async () => {
  assert.deepEqual(await setInbox(true, { reads: [{ id: 1 }] }), { state: true, calls: ["read"] });
  assert.deepEqual(await setInbox(false), { state: false, calls: ["archive", "reminders"] });
  assert.deepEqual(await setInbox(false, { agentId: "agent-1" }), { state: false, calls: ["archive"] });
});

test("inbox state still confirms a newly created notification", async () => {
  assert.deepEqual(await setInbox(true, { reads: [null, { id: 2 }] }), { state: true, calls: ["read", "create", "read"] });
  assert.deepEqual(await setInbox(true, { reads: [null, null] }), { state: false, calls: ["read", "create", "read"] });
});
