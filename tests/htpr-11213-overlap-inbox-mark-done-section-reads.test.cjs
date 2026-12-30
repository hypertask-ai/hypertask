const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

function gatedQueries(outcomes) {
  const started = [];
  const { promise: gate, resolve: release } = Promise.withResolvers();
  const query = (name) => async () => {
    started.push(name);
    await gate;
    if (outcomes[name] instanceof Error) throw outcomes[name];
    return outcomes[name];
  };
  return { started, release, query };
}

function markDone(t, notification, outcomes = {}) {
  t.mock.method(console, "log", () => {});
  const gated = gatedQueries({ siblings: { count: 1 }, single: { id: 20, returned: "single" }, ...outcomes });
  const broadcasts = [], writes = {};
  const capture = (name) => (args) => { writes[name] = args; return gated.query(name)(); };
  const { POST } = loadModule("src/lib/api/notification-writes/mark-done.ts", {
    "./board-access": { boardAccessNotificationWrite: async () => null },
    "@/lib/prisma": { default: { notification: {
      findUnique: async () => notification, update: capture("single"), updateMany: capture("siblings"),
    } } },
    "@/lib/auth/getSessionUser": {},
    "@/lib/realtime/server": { socketIdFromHeader: () => undefined, broadcastInboxChange: (...args) => broadcasts.push(args) },
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  const run = () => POST({ headers: new Headers(), json: async () => ({ id: 20, taskId: 42 }) }, { userId: 985 });
  return { ...gated, broadcasts, writes, run };
}

for (const [status, archivedAt, nextStatus] of [["Normal", null, "Archive"], ["Archive", new Date(0), "Normal"]]) {
  const notification = { id: 20, userId: 985, taskId: 42, type: "TaskMovedToInbox", status, archivedAt };
  test(`${status} notification and its siblings update together and return the single row`, async (t) => {
    const f = markDone(t, notification);
    const pending = f.run();
    await nextTurn();
    assert.deepEqual([...f.started].sort(), ["siblings", "single"]);
    assert.equal(f.broadcasts.length, 0);
    f.release();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.equal((await response.json()).returned, "single");
    assert.deepEqual(f.writes.single.where, { id: 20 });
    assert.deepEqual(f.writes.siblings.where, { id: { not: 20 }, taskId: 42, userId: 985, status, ...(archivedAt && { archivedAt }) });
    assert.equal(f.writes.single.data.status, nextStatus);
    assert.deepEqual(f.writes.siblings.data, f.writes.single.data);
    assert.equal(f.broadcasts.length, 1);
  });
  for (const failing of ["siblings", "single"]) test(`${status} notification answers 500 without a broadcast when ${failing} fails`, async (t) => {
    const f = markDone(t, notification, { [failing]: new Error("unavailable") });
    f.release();
    assert.equal((await f.run()).status, 500);
    assert.equal(f.broadcasts.length, 0);
  });
}

function sectionService(outcomes) {
  const gated = gatedQueries(outcomes);
  const service = loadModule("src/utils/controllers/section/sectionService.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: gated.query("access") },
      section: {
        findFirst: ({ where }) => gated.query(where.id === undefined ? "last" : where.id.not ? "fallback" : "target")(),
        findMany: gated.query("ordered"),
      },
      task: { findFirst: async () => ({ id: 1 }) },
      $transaction: async (work) => work({ section: { create: async ({ data }) => data } }),
    } },
    "@/utils/controllers/notifications/agentFirstTaskEmail": {},
    "@/lib/telemetry/activationOccurrences": {},
    "@/lib/telemetry/savedWork": { enqueueColumnCreated: async () => "key", processAnalyticsIntentSoon: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), savedViewBoardAccessWhere: () => ({}) },
    "@/utils/generateRank": { default: (previous, next) => `${previous}-${next}` },
    "./viewHelpers": { appendSectionToAllViews: async () => {} },
  });
  return { ...gated, service };
}

const failure = new Error("unavailable"), board = { id: 15 };
const ordered = [{ id: 91, ranking: "A" }, { id: 92, ranking: "B" }];
for (const [label, input, outcomes, queries, expected] of [
  ["appends", {}, { access: board, last: ordered[1] }, ["access", "last"], "B-undefined"],
  ["inserts", { afterSectionId: 91 }, { access: board, ordered }, ["access", "ordered"], "A-B"],
  ["keeps an explicit ranking", { ranking: "C" }, { access: board }, ["access"], "C"],
  ["denies before a missing predecessor", { afterSectionId: 999 }, { access: null, ordered }, ["access", "ordered"], 403],
  ["denies before a ranking failure", {}, { access: null, last: failure }, ["access", "last"], 403],
  ["reports a missing predecessor", { afterSectionId: 999 }, { access: board, ordered }, ["access", "ordered"], 404],
]) test(`createSection ${label} with overlapped reads`, async () => {
  const f = sectionService(outcomes);
  const pending = f.service.createSection({ projectId: 15, title: "Review", userId: 985, ...input });
  await nextTurn();
  assert.deepEqual(f.started, queries);
  f.release();
  const { status, json } = await pending;
  assert.equal(status === 200 ? json.ranking : status, expected);
});

const target = { id: 91, projectId: 15, section_title: "Todo" };
for (const [outcomes, status] of [
  [{ target: null, access: failure, fallback: failure }, 404],
  [{ target, access: null, fallback: failure }, 403],
  [{ target, access: board, fallback: null }, 400],
]) test(`deleteSection overlaps its reads and answers ${status}`, async () => {
  const f = sectionService(outcomes);
  const pending = f.service.deleteSection({ sectionId: 91, projectId: 15, userId: 985 });
  await nextTurn();
  assert.deepEqual(f.started, ["target", "access", "fallback"]);
  f.release();
  assert.equal((await pending).status, status);
});
