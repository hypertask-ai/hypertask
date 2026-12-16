const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");

const noop = () => {};
const realtime = { broadcastBoardChange: noop, broadcastTaskChange: noop, broadcastInboxChange: noop };
const guardedUpdate = (row) => async ({ where, data }) => {
  if (Object.entries(where).some(([key, value]) => row[key] !== value)) throw Object.assign(new Error("not found"), { code: "P2025" });
  return Object.assign(row, data);
};

test("clearing an agent never wipes a person set as waiting on after the read", async () => {
  const row = { id: 42, waitingOnUserId: 7, waitingOnAgentId: null, waitingOnSetById: 9, waitingOnSetAt: new Date(0) };
  const db = { task: { findFirst: async () => ({ projectId: 15, waitingOnUserId: null, waitingOnAgentId: "agent-1", blockerCommentId: null }), update: guardedUpdate(row) } };
  const { setTaskWaitingOn } = load("src/lib/tasks/setWaitingOn.ts", {
    "@/lib/prisma": { default: db }, "@prisma/client": { Prisma: { DbNull: null } }, "@/lib/realtime/server": realtime,
    "@/lib/mcp/tasks/services": {}, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/activities/createActivity": { default: async () => {} }, "@/lib/agents/activityAttribution": { actingAgentSelect: {} },
  });
  assert.equal((await setTaskWaitingOn({ taskId: 42, waitingAgentId: null, currentUser: { id: 9 } })).status, 409);
  assert.deepEqual([row.waitingOnUserId, row.waitingOnSetById], [7, 9]);
});

test("the Valentin sweep never clears a wait someone set after its read", async () => {
  const row = { id: 42, projectId: 15, section: "Done", status: "Normal", waitingOnUserId: 6, waitingOnAgentId: null,
    waitingOnSetById: null, waitingOnSetAt: new Date(0), sectionEvents: [{ timestamp: new Date(1) }], comments: [] };
  const db = { $transaction: async (run) => run(db), task: {
    findMany: async () => { const snapshot = { ...row }; row.waitingOnSetById = 7; return [snapshot]; },
    update: guardedUpdate(row),
  } };
  const { sweepValentinWaitingOn } = load("src/utils/controllers/tasks/sweepValentinWaitingOn.ts", {
    "@/lib/prisma": { default: db }, "@prisma/client": { Prisma: { DbNull: null } }, "@/lib/realtime/server": realtime,
    "@/lib/inboxDecisions": { isQuestionComment: () => false, toLines: () => [] },
  });
  await sweepValentinWaitingOn().catch(() => 0);
  assert.deepEqual([row.waitingOnUserId, row.waitingOnSetById], [6, 7]);
});

test("a failed recurring spawn puts the rule and its due date back on the archived task", async () => {
  const anchor = new Date("2026-12-01T00:00:00Z"), writes = [];
  const task = { id: 5, recurrence: "daily", dueDate: null, startDate: null, projectId: 15, taskLabels: [], assignees: [], project: {} };
  const { spawnNextRecurrence } = load("src/utils/controllers/tasks/spawnRecurrence.ts", {
    "@/lib/prisma": { default: { task: { findUnique: async () => task, updateMany: async ({ data }) => { writes.push(data); return { count: 1 }; } },
      section: { findMany: async () => [{ id: 1, section_title: "Todo" }] } } },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false }, "@/lib/planLimitNotifications": {},
    "./createTaskCore": { createTaskCore: async () => { throw new Error("database unavailable"); } },
    "@/lib/recurrence": { isRecurrenceRule: () => true, nextOccurrence: () => new Date("2026-12-02T00:00:00Z") },
    "@/lib/mcp/boards/columnRole": { columnRoleFor: () => "todo" }, "@/lib/realtime/server": {}, "@/pages/api/queues/duedateQueue": {},
  });
  await assert.rejects(spawnNextRecurrence(5, anchor, 1));
  assert.deepEqual(writes, [{ recurrence: null }, { recurrence: "daily", dueDate: anchor }]);
});

test("two Rocket Digest runs across a claim window boundary post each release once", async () => {
  const keys = new Set();
  let posts = 0;
  const redis = { set: async (key, _value, ...args) => {
    if (args.includes("NX") && keys.has(key)) return null;
    keys.add(key);
    return "OK";
  } };
  const { runRocketDigest } = load("src/lib/rocketDigest/digest.ts", {
    "@/lib/prisma": { default: { announcments: { findMany: async () => [] } } }, "@/lib/redis": { getRedis: async () => redis },
    "@/utils/controllers/tasks/createTaskCore": {}, "@/utils/htmlEscape": {}, "./selection": {}, "./cursor": { announcementDigest: () => null },
    "@/utils/controllers/announcements/createAnnouncement": { createAnnouncement: async () => { posts += 1; } },
    "./entries": { buildDigestEntries: () => [{ title: "t", content: "c", releasedAt: new Date(0), ticketIds: [1] }], DIGEST_VERSION: 3 },
    "./shipped": { announcedTicketIds: async () => new Set(), selectShippedTickets: async () => [] },
  });
  await Promise.all(["07:09:59", "07:10:01"].map((time) => runRocketDigest({ dryRun: false, now: new Date(`2026-12-16T${time}Z`) })));
  assert.equal(posts, 1);
});

test("a plan limit refusal removes every file uploaded with the refused batch", async () => {
  const limit = new Error("plan limit"), discarded = [];
  const db = { task: { findFirst: async () => ({ projectId: 15 }) }, attachment: { findFirst: async () => null } };
  const { verifyTaskAttachmentLinks } = load("src/lib/storage/verifyTaskAttachmentLinks.ts", {
    "@/lib/prisma": { default: db }, "@prisma/client": { Prisma: {} },
    "@/lib/planLimits": { isPlanLimitsEnabled: async () => true, isPlanLimitReachedError: (error) => error === limit,
      assertUploadAllowedForProject: async (_projectId, bytes) => { if (bytes > 5) throw limit; } },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/lib/storage/hypertasksS3": { parseHypertasksStorageKeyFromUrl: (url) => url.split("/").pop() },
    "@/lib/storage/uploadTaskAttachmentToS3": { getHypertasksObjectSize: async (key) => (key === "b.png" ? 9 : 1) },
    "@/lib/storage/linkTaskAttachment": { discardUnlinkedTaskAttachment: async (key) => { discarded.push(key); }, lockAttachmentReceipt: noop },
  });
  const sources = ["a.png", "b.png", "c.png"].map((name) => `https://files.invalid/${name}`);
  await assert.rejects(verifyTaskAttachmentLinks(db, sources, { taskId: 1, newlyUploadedSources: sources }, { actorUserId: 7 }), limit);
  assert.deepEqual(discarded.sort(), ["a.png", "b.png", "c.png"]);
});

test("discarding an unlinked HEIC upload also removes its preview", async () => {
  const deleted = [], key = "tasks/attachments/photo.heic";
  const tx = { $queryRaw: async () => {}, attachment: { findFirst: async () => null } };
  const { discardUnlinkedTaskAttachment } = load("src/lib/storage/linkTaskAttachment.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } }, "@prisma/client": { Prisma: { sql: () => ({}) } },
    "@/lib/planLimits": {}, "@/lib/mcp/attachments/persistBatch": {}, "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/storage/uploadTaskAttachmentToS3": { TASK_ATTACHMENT_PREFIX: "tasks/attachments" },
    "@/lib/storage/hypertasksS3": { HYPERTASKS_S3_BUCKET: "bucket", getHypertasksStoragePublicUrl: (objectKey) => objectKey,
      getHypertasksS3Client: () => ({ deleteObject: ({ Key }) => ({ promise: async () => { deleted.push(Key); } }) }) },
  });
  assert.equal(await discardUnlinkedTaskAttachment(key), true);
  assert.deepEqual(deleted, [key, `${key}.preview.jpg`]);
});

test("a finished sign-out wipe lets this tab use board read models again", async () => {
  const saved = [global.BroadcastChannel, global.indexedDB];
  let opens = 0;
  global.BroadcastChannel = undefined;
  global.indexedDB = {
    deleteDatabase: () => { const request = {}; queueMicrotask(() => request.onsuccess()); return request; },
    open: () => { opens += 1; const request = {}; queueMicrotask(() => request.onblocked()); return request; },
  };
  try {
    const readModel = load("src/lib/boardSync/indexedDbReadModel.ts");
    assert.equal(await readModel.clearBoardReadModels(), true);
    assert.equal(await readModel.readBoardReadModel(1, 2), null);
    assert.equal(opens, 1);
  } finally {
    [global.BroadcastChannel, global.indexedDB] = saved;
  }
});

function skillOfferStore(values, failRecordWrite = false) {
  const redis = {
    set: async (key, value, ...args) => {
      if (failRecordWrite && key.startsWith("ai-skill-offer:9:")) throw new Error("redis unavailable");
      if (args.includes("NX") && values.has(key)) return null;
      values.set(key, { value, expires: args.includes("EX") });
      return "OK";
    },
    get: async (key) => values.get(key)?.value ?? null,
    del: async (key) => values.delete(key),
    eval: async (_script, _count, key, token) => (values.get(key)?.value === token ? values.delete(key) : 0),
    persist: async (key) => { values.get(key).expires = false; },
    hincrby: async () => 1,
  };
  return load("src/lib/ai/skillOffers/store.ts", { "@/lib/redis": { getRedis: async () => redis } });
}

test("a skill offer that fails to save does not block that suggestion forever", async () => {
  const values = new Map();
  const offer = { key: "ticket-id", rule: "Put the id first.", kind: "memory", quotes: [] };
  await assert.rejects(skillOfferStore(values, true).createSkillOffer({ userId: 9, projectId: 1, sessionId: "s", offer }));
  assert.equal(values.get("ai-skill-offer:offered:9:1:ticket-id").expires, true);
});

test("a skill offer decision never releases a lock another request now holds", async () => {
  const values = new Map([["ai-skill-offer:9:o1", { value: JSON.stringify({ id: "o1", userId: 9, projectId: 1, kind: "memory", status: "pending" }) }]]);
  const store = skillOfferStore(values);
  const get = values.get.bind(values);
  values.get = (key) => {
    if (key === "ai-skill-offer:9:o1") values.set("ai-skill-offer:lock:9:o1", { value: "other" });
    return get(key);
  };
  assert.equal((await store.decideSkillOffer({ userId: 9, id: "o1", decision: "dismissed" })).status, "dismissed");
  assert.equal(get("ai-skill-offer:lock:9:o1").value, "other");
});

test("a failed OAuth device approval releases its claim back to pending", async () => {
  const updates = [];
  const db = { devicePairing: { updateMany: async (args) => { updates.push(args); return { count: 1 }; } } };
  const { approveOAuthDevicePairing } = load("src/lib/auth/devicePairingOAuth.ts", {
    "@/lib/prisma": { default: db }, "@/lib/flags": { isFeatureEnabled: async (key) => key === "htpr-10397-secondary-state-machines" },
    "@/lib/flags/definitions/htpr-10397-secondary-state-machines": { HTPR_10397_SECONDARY_STATE_MACHINES_FLAG: "htpr-10397-secondary-state-machines" },
    "@/lib/crypto/byokCipher": { encryptSecret: (value) => value, decryptSecret: (value) => value },
    "./devicePairing": { approveDevicePairing: async () => { throw new Error("approve failed"); }, DEVICE_DELIVERY_RETRY_MS: 1000,
      deviceHash: (value) => value, deviceSecretSchema: { safeParse: () => ({ success: true }) }, DevicePairingError: class extends Error {},
      ownedDevicePairing: async () => ({ id: "flow-1", expiresAt: new Date(Date.now() + 60_000), oauthClientId: "c", oauthRedirectUri: "r", challenge: "ch" }) },
  });
  await assert.rejects(approveOAuthDevicePairing({ ownerId: 7, browserSecret: "secret", flowId: "flow-1", clientId: "c", redirectUri: "r", challenge: "ch", clientName: "client" }), /approve failed/);
  assert.deepEqual(updates[1], { where: { id: "flow-1", state: "CLAIMED", challenge: "ch" }, data: { state: "PENDING", challenge: null, oauthClientId: null, oauthRedirectUri: null } });
});

test("board access cleanup expires the oldest requests first when the flag is on", async () => {
  const orders = [];
  const db = { $executeRaw: async () => 1, agentBoardAccessRequest: {
    findMany: async ({ orderBy }) => { orders.push(orderBy); return []; }, deleteMany: async () => ({ count: 0 }),
  } };
  db.$transaction = async (run) => run(db);
  const { cleanupBoardAccessRequests } = load("src/lib/agents/boardAccessRequests/service.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/flags": { FEATURE_FLAG_MODE_LOCK_NAMESPACE: 1, FEATURE_FLAG_OWNER_USER_ID: 1, isFeatureEnabled: async (key) => key === "htpr-10397-secondary-state-machines" },
    "@/lib/flags/definitions/htpr-10397-secondary-state-machines": { HTPR_10397_SECONDARY_STATE_MACHINES_FLAG: "htpr-10397-secondary-state-machines" },
    "@/lib/flags/definitions/htpr-7582-agent-access-request": { HTPR_7582_AGENT_ACCESS_REQUEST_FLAG: "htpr-7582-agent-access-request" },
    "@/lib/mcp/managementKeyTeamScope": {}, "@/utils/controllers/agents/boardMembers": {}, "@/utils/controllers/agents/teamScope": {}, "@/lib/realtime/server": {},
  });
  await cleanupBoardAccessRequests();
  assert.ok(Array.isArray(orders[0]) && orders[0][0].expiresAt === "asc");
});

test("a cross-tab clear fences a pending revocation cleanup", async () => {
  const saved = [global.BroadcastChannel, global.indexedDB];
  const listeners = [];
  let request, transactionCalled = false;
  global.BroadcastChannel = class { addEventListener(_type, fn) { listeners.push(fn); } postMessage() {} };
  global.indexedDB = { open() { request = {}; return request; } };
  try {
    const readModel = load("src/lib/boardSync/indexedDbReadModel.ts");
    const pending = readModel.clearBoardReadModelRevocation(1, 2);
    listeners.forEach((fn) => fn({ data: "clear-board-read-models" }));
    request.result = { close() {}, transaction() { transactionCalled = true; } };
    request.onsuccess();
    await pending;
    assert.equal(transactionCalled, false);
  } finally {
    [global.BroadcastChannel, global.indexedDB] = saved;
  }
});
