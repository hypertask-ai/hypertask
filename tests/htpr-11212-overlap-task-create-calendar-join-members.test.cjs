const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const unusedModules = Object.fromEntries([
  "./mappers", "./client", "@vercel/functions", "@/lib/crypto/byokCipher", "@/lib/constants/constants", "@/lib/auth/agentScope", "@/lib/agentWebhooks/outbox", "@/lib/mcp/boards/sectionLookup", "@/lib/mcp/labelMessages",
  "@/utils/controllers/projects/archivedBoardTickets", "@/utils/controllers/projects/getAllIncludes",
  "@/utils/controllers/urls/extractUrlsFromContent", "@/utils/controllers/activities/createLabelActivity",
].map((name) => [name, {}]));
const fail = (message) => async () => { throw new Error(message); };

function gate() {
  const started = [];
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const wait = (name, value) => async () => { started.push(name); await opened; return value; };
  const release = async (expected) => {
    for (let turn = 0; turn < 50 && started.length < expected; turn++) await new Promise((resolve) => setImmediate(resolve));
    const overlapped = [...started].sort();
    open();
    return overlapped;
  };
  return { release, wait };
}

function taskHarness({ labels, user, lastTask, assignees, project = async () => ({ ownerId: 7, members: [{ userId: 8 }] }) } = {}) {
  const requests = [];
  const projectQueries = [];
  const services = loadModule("src/lib/mcp/tasks/services.ts", {
    ...unusedModules,
    "@/lib/prisma": { default: {
      label: { findMany: labels ?? (async () => [{ id: "bug" }]) },
      user: {
        findUnique: user ?? (async () => ({ id: 7, email: "a@example.com", displayName: "A", photoURL: null })),
        findMany: assignees ?? (async () => [{ id: 8 }]),
      },
      task: { findFirst: lastTask ?? (async () => ({ ranking: "m" })) },
      project: { findFirst: (query) => { projectQueries.push(query); return project(); } },
    } },
    "@/lib/telemetry/savedWork": { CREATION_AGENT_HEADER: "x-agent", CREATION_CHANNEL_HEADER: "x-channel" },
    "@/lib/auth/session": { signSession: () => "token", SESSION_COOKIE: "session" },
    "@/lib/auth/slimUserCookie": { slimUserForCookie: (value) => value },
    "@/utils/generateRank": { default: (previous) => `after:${previous}` },
  }, { globals: { fetch: async (_url, init) => {
    requests.push(JSON.parse(init.body));
    throw new Error("request captured");
  } } });
  const create = (overrides = {}) => services.createTask({
    projectId: 15, title: "T", description: "D", sectionId: 10, sectionTitle: "Todo", userId: 7,
    priorityIndex: 0, estimateIndex: 0, projectUniqueIdentifier: "HTPR", teamId: null,
    labels: ["bug"], creationChannel: "mcp", ...overrides,
  });
  return { ...services, create, requests, projectQueries };
}

test("member validation joins the owner and members and reports outsiders", async () => {
  const h = taskHarness();
  assert.deepEqual(await h.validateProjectMemberIds(15, [7, 8, 9, 9]), { invalidIds: [9], error: null });
  assert.equal(h.projectQueries[0].relationLoadStrategy, "join");
  assert.deepEqual(h.projectQueries[0].where, { id: 15, status: "Normal" });
  const missing = await taskHarness({ project: async () => null }).validateProjectMemberIds(15, [7]);
  assert.equal(missing.error.status, 404);
});

test("task creation starts label, creator and ranking reads together", async () => {
  const g = gate();
  const h = taskHarness({
    labels: g.wait("labels", [{ id: "bug" }]),
    user: g.wait("user", { id: 7, email: "a@example.com" }),
    lastTask: g.wait("lastTask", { ranking: "m" }),
  });
  const created = assert.rejects(h.create(), { message: "request captured" });
  assert.deepEqual(await g.release(3), ["labels", "lastTask", "user"]);
  await created;
  assert.deepEqual(h.requests[0].tags, [{ id: "bug" }]);
  assert.equal(h.requests[0].ranking, "after:m");
});

for (const [name, stubs, message] of [
  ["a failed label read wins over other failures", { labels: fail("labels down"), user: fail("user down"), lastTask: fail("rank down") }, "labels down"],
  ["invalid labels win over a missing creator", { labels: async () => [], user: async () => null }, "Label(s) not found in project: bug"],
  ["invalid labels win over failed reads", { labels: async () => [], user: fail("user down"), lastTask: fail("rank down") }, "Label(s) not found in project: bug"],
  ["a missing creator wins over a failed ranking read", { user: async () => null, lastTask: fail("rank down") }, "User not found"],
  ["a failed ranking read still surfaces", { lastTask: fail("rank down") }, "rank down"],
]) {
  test(name, async () => {
    const h = taskHarness(stubs);
    await assert.rejects(h.create(), { message });
    assert.equal(h.requests.length, 0);
  });
}

test("unlabelled creation skips the label read and loads assignee membership and profiles together", async () => {
  const g = gate();
  const h = taskHarness({
    labels: fail("unexpected label read"),
    project: g.wait("members", { ownerId: 7, members: [{ userId: 8 }] }),
    assignees: g.wait("assignees", [{ id: 8 }]),
  });
  const created = assert.rejects(h.create({ labels: [], assigneeIds: [8] }), { message: "request captured" });
  assert.deepEqual(await g.release(2), ["assignees", "members"]);
  await created;
  assert.deepEqual(h.requests[0].tags, []);
  assert.deepEqual(h.requests[0].assignees, [{ id: 8 }]);
});

test("a membership refusal wins over a failed assignee profile read", async () => {
  await assert.rejects(taskHarness({ assignees: fail("profiles down") }).create({ assigneeIds: [9] }), /User\(s\) 9 are not members/);
});

function calendarHarness({ connections, user, assertOwned = () => {} }) {
  const updates = [];
  const { sweepGoogleCalendarConnections } = loadModule("src/lib/googleCalendar/sync.ts", {
    ...unusedModules,
    "@/lib/prisma": { default: {
      googleCalendarConnection: {
        findMany: async () => [{ userId: 6 }],
        findUnique: async () => connections.shift()(),
        update: async ({ data }) => { updates.push(data); return data; },
      },
      user: { findUnique: user },
    } },
    "./connection": {
      getGoogleCalendarAccessTokenUnlocked: async () => null,
      GoogleCalendarLockLostError: class extends Error {},
      withGoogleCalendarUserLock: async (_userId, action) => action({ assertOwned }),
    },
  }, { globals: { console: { ...console, error() {} } } });
  return { sweep: sweepGoogleCalendarConnections, updates };
}

const connected = async () => ({ userId: 6, disconnectRequestedAt: null });
const gone = async () => null;

test("calendar sync starts connection and user reads together", async () => {
  const g = gate();
  const h = calendarHarness({ connections: [g.wait("connection", null)], user: g.wait("user", { id: 6 }) });
  const swept = h.sweep();
  assert.deepEqual(await g.release(2), ["connection", "user"]);
  assert.equal(await swept, 1);
});

test("a removed connection finishes cleanly even when the user read fails", async () => {
  const h = calendarHarness({ connections: [gone], user: fail("user down") });
  assert.equal(await h.sweep(), 1);
  assert.deepEqual(h.updates, []);
});

test("a missing user queues disconnect only while the lease is held", async () => {
  const held = calendarHarness({ connections: [connected, gone], user: gone });
  assert.equal(await held.sweep(), 1);
  assert.ok(held.updates[0].disconnectRequestedAt instanceof Date);
  assert.deepEqual(held.updates, [{ ...held.updates[0], cleanupPending: true, syncEnabled: false }]);
  const lost = calendarHarness({ connections: [connected], user: gone, assertOwned() { throw new Error("lease lost"); } });
  assert.equal(await lost.sweep(), 0);
  assert.deepEqual(lost.updates, []);
});
