const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { pruneCoreSmokeFixture, isPrunableSmokeComment } = loadModule(
  "src/lib/productionSmoke/pruneFixture.ts",
);
const fixture = { taskId: 38743, userId: 985, agentId: "smoke-agent" };
const assigned = (recipient, fromUserId = fixture.userId) => ({
  type: "TaskAssigned",
  data: { fromUserId, ...recipient },
});

function fixtureDb(notifications = [], comments = []) {
  const readStatuses = notifications.map(({ id }) => ({ notificationId: id }));
  const calls = [];
  const remove = (rows, predicate) => {
    const before = rows.length;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (predicate(rows[i])) rows.splice(i, 1);
    }
    return { count: before - rows.length };
  };
  const db = {
    readStatus: {
      deleteMany: async ({ where }) => {
        calls.push(["readStatus.deleteMany", where]);
        return remove(readStatuses, (row) => where.notificationId.in.includes(row.notificationId));
      },
    },
    notification: {
      findMany: async ({ where, select, take }) => {
        calls.push(["notification.findMany", { where, take }]);
        assert.deepEqual(select, { id: true });
        return notifications.filter((row) =>
          row.taskId === where.taskId && row.userId === where.userId &&
          row.fromUserId === where.fromUserId && where.OR.some((clause) =>
            Object.entries(clause).every(([key, value]) => row[key] === value),
          ),
        ).slice(0, take).map(({ id }) => ({ id }));
      },
      deleteMany: async ({ where }) => {
        calls.push(["notification.deleteMany", where]);
        assert.ok(!readStatuses.some((row) => where.id.in.includes(row.notificationId)));
        return remove(notifications, (row) => where.id.in.includes(row.id));
      },
    },
    comment: {
      findMany: async ({ where, select, orderBy, take }) => {
        calls.push(["comment.findMany", { where, take }]);
        assert.deepEqual(select, { id: true, activity: true });
        assert.deepEqual(orderBy, { id: "asc" });
        return comments.filter((row) =>
          row.taskId === where.taskId && row.creatorId === where.creatorId &&
          row.agentId === where.agentId && (!where.id || row.id > where.id.gt),
        ).sort((a, b) => a.id - b.id).slice(0, take)
          .map(({ id, activity }) => ({ id, activity }));
      },
      deleteMany: async ({ where }) => {
        calls.push(["comment.deleteMany", where]);
        return remove(comments, (row) => where.id.in.includes(row.id));
      },
    },
  };
  return { db, calls, notifications, comments, readStatuses };
}

const notification = (id, overrides = {}) => ({
  id, taskId: fixture.taskId, userId: fixture.userId, fromUserId: fixture.userId,
  agentId: null, status: "Normal", type: "TaskAssigned", ...overrides,
});
const comment = (id, activity, overrides = {}) => ({
  id, taskId: fixture.taskId, creatorId: null, agentId: null, activity, ...overrides,
});

test("prunes fixture notifications in batches after their read statuses, preserving other inbox rows", async () => {
  const state = fixtureDb([
    notification(1, { status: "Deleted" }),
    notification(2, { agentId: fixture.agentId, type: "AddedToFollowerInTask" }),
    notification(3, { agentId: fixture.agentId, type: "AddedToFollowerInTask", status: "Archive" }),
    notification(4),
    notification(5, { type: "AddedToFollowerInTask" }),
    notification(6, { agentId: "other-agent", type: "AddedToFollowerInTask" }),
    notification(7, { taskId: 1, status: "Deleted" }),
    notification(8, { userId: 1, status: "Deleted" }),
    notification(9, { fromUserId: 1, status: "Deleted" }),
    notification(10, { agentId: fixture.agentId }),
  ]);
  assert.deepEqual(await pruneCoreSmokeFixture(fixture, state.db, { batchSize: 2 }), {
    deletedNotifications: 3, deletedComments: 0,
  });
  assert.deepEqual(state.notifications.map((row) => row.id), [4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(state.readStatuses.map((row) => row.notificationId), [4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(state.calls.filter(([name]) => name.endsWith("deleteMany")), [
    ["readStatus.deleteMany", { notificationId: { in: [1, 2] } }],
    ["notification.deleteMany", { id: { in: [1, 2] } }],
    ["readStatus.deleteMany", { notificationId: { in: [3] } }],
    ["notification.deleteMany", { id: { in: [3] } }],
  ]);
  assert.equal(state.calls.filter(([name]) => name === "notification.findMany").length, 2);
});

test("comment pagination passes unrelated activity and deletes only fixture assignments", async () => {
  const toAgent = assigned({ toAgent: { id: fixture.agentId } });
  const toUser = assigned({ toUser: { userId: String(fixture.userId) } }, String(fixture.userId));
  const state = fixtureDb([], [
    comment(9, toUser),
    comment(1, null),
    comment(2, { type: "TaskUpdated", data: toAgent.data }),
    comment(3, assigned({ toAgent: { id: "other-agent" } })),
    comment(4, assigned({ toUser: { userId: 1 } })),
    comment(5, toAgent),
    comment(6, toAgent, { creatorId: fixture.userId }),
    comment(7, toAgent, { agentId: fixture.agentId }),
    comment(8, toAgent, { taskId: 1 }),
    comment(10, assigned({ toAgent: { id: fixture.agentId } }, 1)),
  ]);
  assert.deepEqual(await pruneCoreSmokeFixture(fixture, state.db, { batchSize: 2 }), {
    deletedNotifications: 0, deletedComments: 2,
  });
  assert.deepEqual(state.comments.map((row) => row.id), [1, 2, 3, 4, 6, 7, 8, 10]);
  assert.deepEqual(state.calls.filter(([name]) => name === "comment.findMany")
    .map(([, { where }]) => where.id?.gt), [undefined, 2, 4, 9]);
});

test("rejects malformed or unrelated assignment activity", () => {
  for (const activity of [
    null, undefined, 1, "TaskAssigned", [], {},
    { type: "TaskAssigned", data: null },
    { type: "TaskAssigned", data: [] },
    assigned({}), assigned({ toAgent: null }), assigned({ toUser: null }),
    assigned({ toUser: { userId: 1 } }),
    assigned({ toAgent: { id: fixture.agentId } }, 1),
  ]) assert.equal(isPrunableSmokeComment(activity, fixture), false);
  assert.equal(isPrunableSmokeComment(assigned({ toAgent: { id: fixture.agentId } }), fixture), true);
  assert.equal(isPrunableSmokeComment(assigned({ toUser: { userId: "985" } }, "985"), fixture), true);
});

test("respects batch limits and repeated pruning converges without touching unrelated rows", async () => {
  const state = fixtureDb(
    Array.from({ length: 5 }, (_, i) => notification(i + 1, { status: "Deleted" })),
    Array.from({ length: 5 }, (_, i) => comment(i + 1, assigned({ toAgent: { id: fixture.agentId } }))),
  );
  const options = { batchSize: 2, maxNotificationBatches: 1, maxCommentBatches: 1 };
  assert.deepEqual(await pruneCoreSmokeFixture(fixture, state.db, options), {
    deletedNotifications: 2, deletedComments: 2,
  });
  assert.equal(state.notifications.length, 3);
  assert.equal(state.comments.length, 3);
  assert.deepEqual(await pruneCoreSmokeFixture(fixture, state.db), {
    deletedNotifications: 3, deletedComments: 3,
  });
  assert.deepEqual(await pruneCoreSmokeFixture(fixture, state.db), {
    deletedNotifications: 0, deletedComments: 0,
  });
});

test("default pruning work is capped at ten notification and five comment batches of 2000", async () => {
  const state = fixtureDb();
  state.db.notification.findMany = async ({ take }) => {
    state.calls.push("notification");
    assert.equal(take, 2000);
    return Array.from({ length: take }, (_, id) => ({ id }));
  };
  state.db.comment.findMany = async ({ take, where }) => {
    state.calls.push("comment");
    assert.equal(take, 2000);
    return Array.from({ length: take }, (_, id) => ({
      id: (where.id?.gt ?? 0) + id + 1, activity: null,
    }));
  };
  assert.deepEqual(await pruneCoreSmokeFixture(fixture, state.db), {
    deletedNotifications: 0, deletedComments: 0,
  });
  assert.equal(state.calls.filter((name) => name === "notification").length, 10);
  assert.equal(state.calls.filter((name) => name === "comment").length, 5);
});

async function smokeRoute({ enabled = true, pruneError, smokeError, url = "https://app.hypertask.ai/api/ops/core-actions-smoke" } = {}) {
  const events = [], logged = [];
  let locked = false, snapshot = false;
  const signal = new AbortController().signal;
  const core = loadModule("src/lib/productionSmoke/coreActions.ts", {
    "@/lib/productionSmoke/lock": {},
  });
  const db = {
    user: { findUnique: async () => ({ id: fixture.userId, email: "smoke@example.test", displayName: "Smoke" }) },
    project: { findFirst: async () => ({
      id: 15,
      section: [
        { id: 1, section_title: core.CORE_SMOKE_BASE_SECTION },
        { id: 2, section_title: core.CORE_SMOKE_ALT_SECTION },
      ],
      members: [{ agent: { id: fixture.agentId, displayName: core.CORE_SMOKE_AGENT_NAME, revokedAt: null } }],
    }) },
    task: { findFirst: async () => ({ id: fixture.taskId }) },
    userSetting: { updateMany: async () => ({ count: 1 }) },
  };
  const result = { ok: true, kind: "pass", steps: ["smoke"], cleanup: [] };
  const { POST } = loadModule("src/app/api/ops/core-actions-smoke/route.ts", {
    "next/server": { NextResponse: { json: (body, { status = 200 } = {}) => ({ body, status }) } },
    "@/lib/prisma": { default: db },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({ user: { id: fixture.userId }, agentId: null }),
    },
    "@/lib/auth/session": { SESSION_COOKIE: "session", signSession: () => "signed" },
    "@/lib/flags": { isFeatureEnabled: async (key, userId) => {
      assert.equal(snapshot, true);
      assert.equal(locked, false);
      assert.equal(key, "htpr-9897-prune-smoke-fixture");
      assert.equal(userId, fixture.userId);
      return enabled;
    } },
    "@/lib/flags/modeCache": { withFeatureFlagSnapshot: async (run) => {
      snapshot = true;
      try { return await run(); } finally { snapshot = false; }
    } },
    "@/lib/productionSmoke/lock": {
      CoreSmokeLockUnavailableError: class extends Error {},
      withCoreSmokeLock: async (key, run) => {
        assert.equal(key, `15:${fixture.taskId}`);
        locked = true;
        events.push("lock");
        try { return await run(signal); } finally { locked = false; events.push("unlock"); }
      },
    },
    "@/lib/productionSmoke/pruneFixture": { pruneCoreSmokeFixture: async (receivedFixture, receivedDb) => {
      assert.equal(locked, true);
      assert.deepEqual(receivedFixture, fixture);
      assert.equal(receivedDb, db);
      events.push("prune");
      if (pruneError !== undefined) throw pruneError;
      return { deletedNotifications: 1, deletedComments: 1 };
    } },
    "@/lib/productionSmoke/coreActions": { ...core, runCoreActionsSmoke: async (options) => {
      assert.equal(locked, true);
      assert.equal(options.signal, signal);
      assert.equal(options.baseUrl, "https://app.hypertask.ai");
      assert.equal(options.fixture.taskId, fixture.taskId);
      events.push("smoke");
      if (smokeError) throw smokeError;
      return result;
    } },
  });
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  let response;
  try {
    response = await POST({ url, json: async () => ({
      projectId: 15, taskId: fixture.taskId, baseSectionId: 1, altSectionId: 2,
      agentId: fixture.agentId, runId: "htpr-9897",
    }) });
  } finally { console.error = originalError; }
  return { events, logged, response, result };
}

test("flag ON prunes before and after smoke while holding the fixture lock", async () => {
  const { events, response, result } = await smokeRoute();
  assert.deepEqual(events, ["lock", "prune", "smoke", "prune", "unlock"]);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { success: true, result });
});

test("flag OFF skips pruning and preserves the smoke result", async () => {
  const { events, response, result } = await smokeRoute({ enabled: false });
  assert.deepEqual(events, ["lock", "smoke", "unlock"]);
  assert.deepEqual(response.body, { success: true, result });
});

test("prune failures never break smoke and log only the safe error message", async () => {
  for (const [pruneError, message] of [[new Error("prune failed"), "prune failed"], [{ secret: "private" }, "unknown error"]]) {
    const { events, logged, response, result } = await smokeRoute({ pruneError });
    assert.deepEqual(events, ["lock", "prune", "smoke", "prune", "unlock"]);
    assert.deepEqual(response.body, { success: true, result });
    assert.deepEqual(logged, [
      ["[core-actions-smoke] Fixture prune failed:", { error: message }],
      ["[core-actions-smoke] Fixture prune failed:", { error: message }],
    ]);
  }
});

test("prunes in finally even if the smoke runner throws", async () => {
  const { events, response } = await smokeRoute({ smokeError: new Error("smoke failed") });
  assert.deepEqual(events, ["lock", "prune", "smoke", "prune", "unlock"]);
  assert.equal(response.body.success, false);
  assert.equal(response.body.result.kind, "unrunnable");
});

test("preview requests still fail closed before pruning or running smoke", async () => {
  const { events, response } = await smokeRoute({ url: "https://preview.example.test/api/ops/core-actions-smoke" });
  assert.equal(response.status, 404);
  assert.deepEqual(events, []);
});
