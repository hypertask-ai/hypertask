const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));

function pendingCalls() {
  const pending = [];
  const track = (name) => (args) => new Promise((resolve) => { pending.push({ name, args, resolve }); });
  return { pending, track };
}

function searchFixture() {
  const { pending, track } = pendingCalls();
  const { parseSearchWithNames } = loadModule("src/lib/search/serverOperators.ts", {
    "@/lib/prisma": { default: {
      project: { findMany: track("project") },
      label: { findMany: track("label") },
      user: { findMany: track("user") },
    } },
  });
  return { pending, parseSearchWithNames };
}

test("prefix lookups for every operator start together and keep all names whatever order they finish in", async () => {
  const { pending, parseSearchWithNames } = searchFixture();
  const result = parseSearchWithNames("in:Alpha Board in:Boost Team label:Needs Review", [7]);
  await flush();
  assert.deepEqual(pending.map(({ name }) => name), ["project", "project", "label"]);
  pending[2].resolve([{ value: "Needs Review" }]);
  await flush();
  pending[1].resolve([{ title: "Boost Team" }]);
  await flush();
  pending[0].resolve([{ title: "Alpha Board" }]);
  const parsed = await result;
  assert.deepEqual(parsed.filters.in.map(({ value }) => value), ["Alpha Board", "Boost Team"]);
  assert.deepEqual(parsed.filters.label.map(({ value }) => value), ["Needs Review"]);
  assert.equal(parsed.text, "");
});

test("author, assignee and commenter people load together with one query per group", async () => {
  const { pending, parseSearchWithNames } = searchFixture();
  const result = parseSearchWithNames("from:ann assignee:bob commenter:cat", [7]);
  await flush();
  assert.equal(pending.length, 3);
  for (const { resolve } of pending.splice(0)) resolve([]);
  await flush();
  assert.equal(pending.length, 2);
  assert.ok(pending.every(({ args }) => args.select.id));
  const [authors, commenters] = pending;
  commenters.resolve([{ id: 3, displayName: "Cat", email: "c@example.test" }]);
  authors.resolve([
    { id: 1, displayName: "Ann", email: "a@example.test" },
    { id: 2, displayName: "Bob", email: "b@example.test" },
  ]);
  const { filters } = await result;
  assert.deepEqual(filters.from[0].userIds, [1]);
  assert.deepEqual(filters.assignee[0].userIds, [2]);
  assert.deepEqual(filters.commenter[0].userIds, [3]);
});

test("empty board scope matches nobody without touching the database", async () => {
  const { pending, parseSearchWithNames } = searchFixture();
  const result = parseSearchWithNames("in:Alpha label:Bug from:ann commenter:cat", []);
  await flush();
  assert.equal(pending.length, 0);
  const { filters } = await result;
  assert.deepEqual(filters.from[0].userIds, []);
  assert.deepEqual(filters.commenter[0].userIds, []);
});

test("commenter names still load from the person scope when the board scope is empty", async () => {
  const { pending, parseSearchWithNames } = searchFixture();
  const result = parseSearchWithNames("in:Alpha commenter:cat", [], [7]);
  await flush();
  assert.deepEqual(pending.map(({ name }) => name), ["user"]);
  pending.shift().resolve([{ displayName: "Cat" }]);
  await flush();
  assert.equal(pending.length, 1);
  pending[0].resolve([{ id: 3, displayName: "Cat", email: "c@example.test" }]);
  assert.deepEqual((await result).filters.commenter[0].userIds, [3]);
});

for (const count of [0, 1]) {
  test(`leaving the inbox overlaps both archive writes with ${count} archived reminders`, async () => {
    const { pending, track } = pendingCalls();
    const synced = [];
    const tx = {
      $queryRaw: async () => [{ projectId: 15 }],
      notification: { updateMany: track("notification") },
      reminder: { updateMany: track("reminder") },
    };
    const { setTaskMovedToInboxState } = loadModule("src/lib/taskCardActions/inboxState.ts", {
      "./writeLocks": { withTaskInboxWriteLock: async (_taskId, run) => run(tx) },
      "@/lib/realtime/server": { broadcastInboxChange: async () => {} },
      "@/lib/mcp/tasks/agentMutationFence": { lockTaskTeamScope: async () => {} },
      "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => {} },
      "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async (args) => { synced.push(args); } },
    });
    const result = setTaskMovedToInboxState({ userId: 6, agentId: null, taskId: 42, projectId: 15 }, false);
    await flush();
    assert.deepEqual(pending.map(({ name }) => name), ["notification", "reminder"]);
    assert.equal(synced.length, 0);
    pending[0].resolve({ count: 1 });
    pending[1].resolve({ count });
    assert.equal(await result, false);
    assert.deepEqual(synced, count ? [{ userId: 6, taskId: 42, snoozeUntil: null, client: tx }] : []);
  });
}
