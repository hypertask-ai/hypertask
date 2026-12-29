const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
function gatedReads() {
  const started = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const read = (name, result) => async () => {
    started.push(name);
    await gate;
    if (result instanceof Error) throw result;
    return result;
  };
  return { started, release, read };
}

const [agentError, humanError] = [new Error("agent read failed"), new Error("human write failed")];
function commentWorld({ human, agents = [{ agentId: "agent-a", agent: { id: "agent-a", userId: 40 } }] } = {}) {
  const { started, release, read } = gatedReads();
  const notified = [], created = [];
  const { createNotificationForComment } = loadModule("src/utils/controllers/comments/commentNotifications.ts");
  const deps = {
    prisma: {
      assignees: { findFirst: read("human", { userId: 7 }), findMany: read("assignees", agents) },
      follower: { findMany: read("followers", []) },
      notification: {
        findMany: async ({ where }) => (where.agentId === null ? [{ userId: 11 }] : []),
        createMany: async ({ data }) => created.push(...data.map((row) => [row.agentId, row.userId])),
      },
    },
    checkRemindersAndCreateNotifications: async (ids) => {
      await settle();
      if (human) throw human;
      notified.push(ids);
    },
    broadcastInboxChange: async () => {},
  };
  const run = () => createNotificationForComment(deps, { id: 99, projectId: 15 }, { id: 501, kind: "done" }, 7, [11, 12], "agent-z", null, true);
  return { run, started, release, notified, created };
}

test("agent recipients are looked up while the human path is still waiting", async () => {
  const world = commentWorld();
  const pending = world.run();
  await settle();
  assert.deepEqual([...world.started].sort(), ["assignees", "followers", "human"]);
  world.release();
  await pending;
  assert.deepEqual([world.notified, world.created], [[[12, 7]], [["agent-a", 40]]]);
});

test("a human failure wins over an agent failure, which only surfaces after humans are notified", async () => {
  for (const [human, error, notified] of [[humanError, humanError, []], [undefined, agentError, [[12, 7]]]]) {
    const world = commentWorld({ human, agents: agentError });
    world.release();
    await assert.rejects(world.run(), error);
    assert.deepEqual([world.notified, world.created], [notified, []]);
  }
});

const AGENT_ID = "8f4e8f0c-cc2d-4ee1-9e98-98f6ff32008f";
const LABEL_ID = "d706b192-9425-4ca0-99c9-3ebd88ddd16b";
const [person, agent] = [{ id: 42, uid: "uid-42", displayName: "Person", photoURL: null }, { id: AGENT_ID, displayName: "Build Agent" }];
function viewWorld({ labels = [LABEL_ID], member = { invalidIds: [], error: null }, agents = [agent] } = {}) {
  const { started, release, read } = gatedReads();
  const updates = [];
  const db = {
    $transaction: async (run) => run(db),
    label: { findMany: read("labels", []) }, user: { findMany: read("users", [person]) }, agent: { findMany: read("agents", agents) },
    view: {
      findUnique: async () => ({ id: "view-1", title: "View", userId: 6, board_filters: {}, project_view: { projectId: 15 } }),
      update: async ({ data }) => { updates.push(data.board_filters); return data; },
    },
  };
  const { updateView } = loadModule("src/lib/mcp/views/services.ts", {
    "@/lib/prisma": { default: db }, "@/lib/realtime/server": { broadcastBoardChange() {} },
    "@/lib/mcp/tasks/services": {
      matchLabelIds: () => ({ ids: labels, unresolved: labels.length ? [] : ["Bug"] }),
      validateProjectAccess: async () => ({}),
      validateProjectMemberIds: read("member", member),
    },
    "@/lib/mcp/labelMessages": { unresolvedLabelMessage: () => "Missing label" },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { getViewUrl: () => null },
    "@/utils/controllers/projects/views/boardFilterWriteLock": {
      acquireBoardFilterWriteLock: async () => {}, assertViewIsNotManagedSmartSplit: async () => {}, validateBoardFilterLabelReferences: async () => {},
    },
    "@/models/Views/model": {},
  });
  const run = () => updateView({ viewId: "view-1", userId: 6, filters: { label_names: ["Bug"], assignee_ids: [42, AGENT_ID] } });
  return { run, started, release, updates };
}

test("saved view labels, members and agents are read together", async () => {
  const world = viewWorld();
  const pending = world.run();
  await settle();
  assert.deepEqual([...world.started].sort(), ["agents", "labels", "member"]);
  world.release();
  await pending;
  const addedFilters = [{ type: "Labels", searchPayload: [{ id: LABEL_ID }] }, { type: "Assignees", searchPayload: [person, agent] }];
  assert.deepEqual(world.updates, [{ matchFilters: "ANY", addedFilters }]);
});

const missingBoard = { invalidIds: null, error: { status: 404, message: "Project gone" } };
for (const [name, options, message] of [
  ["a missing label wins over a missing board", { labels: [], member: missingBoard }, /Missing label/],
  ["a missing board wins over a missing agent", { member: missingBoard, agents: [] }, /Project gone/],
  ["a non-member wins over a failed agent read", { member: { invalidIds: [42], error: null }, agents: agentError }, /assignee 42 is neither/],
]) {
  test(`saved view refusals: ${name}`, async () => {
    const world = viewWorld(options);
    world.release();
    await assert.rejects(world.run(), { message });
    assert.deepEqual(world.updates, []);
  });
}

const NOW = new Date("2026-12-28T08:00:00.000Z");
const [ENTRY_RUN, REDIS_RUN] = ["2026-12-27T07:00:00.000Z", "2026-12-28T07:00:00.000Z"];
function digestWorld({ rows = [{ id: 1, body: { digest: { runAt: ENTRY_RUN } } }], recorded = REDIS_RUN } = {}) {
  const { started, release, read } = gatedReads();
  const ticket = (uniqueIndex) => ({ uniqueIndex, title: `[FEATURE] Change ${uniqueIndex}`, description: "", section: "No Flag", deletedAt: null, taskLabels: [] });
  const db = {
    announcments: { findMany: read("announcements", rows), findFirst: read("newest", { createdAt: new Date(ENTRY_RUN) }) },
    taskSectionEvent: { findMany: async () => [1, 2, 3].map((id) => ({ timestamp: NOW, task: ticket(id) })) },
    task: { findMany: async () => [] },
  };
  const digest = loadModule("src/lib/rocketDigest/digest.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/redis": { getRedis: async () => ({ get: read("redis", recorded) }) },
    "@/utils/controllers/tasks/createTaskCore": {}, "@/utils/controllers/announcements/createAnnouncement": {},
  });
  return { ...digest, started, release };
}

test("the freshness check reads the newest entry, recent runs and Redis together", async () => {
  const world = digestWorld();
  const pending = world.checkUpdatesFreshness({ now: NOW });
  await settle();
  assert.deepEqual([...world.started].sort(), ["announcements", "newest", "redis"]);
  world.release();
  assert.deepEqual(await pending, { newestEntryAt: ENTRY_RUN, lastRunAt: REDIS_RUN, staleDays: 1.04, shipped: 0, filed: false, ticketId: null });
});

test("a failed, empty or unreadable Redis record falls back to the newest announced run", async () => {
  for (const recorded of [new Error("redis down"), null, "not a date"]) {
    const world = digestWorld({ recorded });
    world.release();
    assert.equal((await world.lastDigestRunAt()).toISOString(), ENTRY_RUN);
  }
});

test("a digest run scans announcements once and still reposts outdated tickets", async () => {
  const world = digestWorld({ rows: [[1, 999], [2, 0]].map(([id, version]) => ({ id, body: { digest: { version, ticketIds: [id] } } })) });
  world.release();
  const run = await world.runRocketDigest({ dryRun: true, now: NOW });
  assert.deepEqual(world.started, ["announcements"]);
  assert.equal(run.shipped, 2);
});
