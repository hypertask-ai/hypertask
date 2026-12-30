const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { load } = require("./task-route-loader.cjs");

const tick = async () => { for (let turn = 0; turn < 20; turn++) await nextTurn(); };

function gatedTransaction() {
  const gates = new Map();
  const state = { transaction: "open" };
  const wait = (name) => new Promise((resolve, reject) => gates.set(name, { resolve, reject }));
  const settle = async (name, outcome) => {
    if (outcome instanceof Error) gates.get(name).reject(outcome);
    else gates.get(name).resolve(outcome);
    await tick();
  };
  const run = (tx) => async (work) => {
    try {
      const result = await work(tx);
      state.transaction = "committed";
      return result;
    } catch (error) {
      state.transaction = `rolled back: ${error.message}`;
      throw error;
    }
  };
  return { state, wait, settle, run, started: () => [...gates.keys()] };
}

function archiveFixture() {
  const gate = gatedTransaction();
  const reads = [];
  const background = [];
  const published = [];
  const row = { id: 1, status: "Normal", dueDate: null, ticketNumber: "HTPR-1", title: "One", recurrence: null, userId: 985 };
  const noop = async () => {};
  const tx = {
    task: {
      findMany: async (args) => { reads.push(args); return [{ ...row }]; },
      updateMany: async ({ data }) => (data.status ? { count: 1 } : gate.wait("editor")),
    },
    taskLease: new Proxy({}, { get: () => noop }),
    comment: { createMany: () => gate.wait("comments") },
  };
  const { POST } = load("src/lib/api/task-writes/bulk-archive.ts", {
    "@/lib/prisma": { default: { user: { findUnique: async () => ({ id: 985, displayName: "QA" }) }, $transaction: gate.run(tx) } },
    "@/lib/auth/agentScope": { withAgentScopeRequest: async (_request, work) => work(), prepareAgentScope: noop },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/lib/mcp/tasks/agentMutationFence": { lockAgentMutationFence: noop },
    "@vercel/functions": { waitUntil: (promise) => background.push(promise) },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: noop },
    "@/utils/controllers/tasks/spawnRecurrence": { spawnNextRecurrence: noop },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: noop, upsertAllCommentsToTurbopuffer: noop },
    "@/lib/queues/generateSummary": { default: noop },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { default: noop },
    "@/utils/controllers/notifications/broadcastInboxForTask": { broadcastInboxForTask: noop },
    "@/lib/realtime/server": { broadcastBoardChange: noop, broadcastTaskChange: noop },
    "@/lib/mcp/webhooks/outbox": { persistBoardWebhookEvent: () => gate.wait("webhook"), publishBoardWebhookDeliveries: async (ids) => { published.push(...ids); } },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskUpdatedWebhook: async () => ["agent-1"], publishAgentWebhookDeliveries: async (ids) => { published.push(...ids); } },
  });
  const send = () => POST({ headers: new Headers(), json: async () => ({ ids: [1], projectId: 15 }) }, { userId: 985, teamScope: null, source: "better-auth" });
  return { ...gate, reads, background, published, send };
}

test("bulk archive reads narrow rows, overlaps its history writes and drains them on rejection", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const failing of [null, "comments"]) {
    const f = archiveFixture();
    const pending = f.send();
    await tick();
    assert.deepEqual(f.started(), ["editor", "comments", "webhook"]);
    assert.deepEqual(Object.keys(f.reads[1].select).sort(), ["dueDate", "id", "recurrence", "status", "ticketNumber", "title", "userId"]);
    await f.settle("comments", failing ? new Error("comments") : { count: 1 });
    assert.equal(f.state.transaction, "open");
    await f.settle("editor", { count: 1 });
    assert.equal(f.state.transaction, "open");
    await f.settle("webhook", ["board-1"]);
    assert.equal(f.state.transaction, failing ? "rolled back: comments" : "committed");
    assert.equal((await pending).status, failing ? 500 : 200);
    await Promise.all(f.background);
    assert.deepEqual(f.published, failing ? [] : ["board-1", "agent-1"]);
  }
});

function prefixFixture() {
  const gate = gatedTransaction();
  const tx = {
    $executeRaw: async (strings) => (strings[0].startsWith("UPDATE") ? gate.wait("tasks") : 1),
    project: {
      findFirst: async ({ where }) => (where.id === 15 ? { id: 15, teamId: "team-1", uniqueIdentifier: "OLD" } : null),
      update: () => gate.wait("project"),
      findUnique: async () => ({ id: 15, tasks: [] }),
    },
    projectPrefixAlias: { upsert: () => gate.wait("alias") },
  };
  const controller = load("src/utils/controllers/projects/update.ts", {
    "@/lib/prisma": { default: { $transaction: gate.run(tx) } },
    "@/lib/projectPrefix": { normalizeProjectPrefix: (value) => value },
    "./getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@vercel/functions": { waitUntil: () => {} },
    "../turbopuffer/turbopufferHelper": {},
  });
  return { ...gate, send: (prefix) => controller.default(15, undefined, undefined, prefix, { id: 6 }) };
}

test("a prefix change overlaps its three writes and drains them, reporting the first failure in order", async () => {
  for (const failing of [[], ["alias"], ["project"], ["tasks"], ["tasks", "project"]]) {
    const f = prefixFixture();
    const pending = f.send("NEW");
    await tick();
    assert.deepEqual(f.started(), ["alias", "project", "tasks"]);
    for (const name of ["tasks", "project", "alias"]) {
      assert.equal(f.state.transaction, "open");
      await f.settle(name, failing.includes(name) ? new Error(name) : {});
    }
    const reported = ["alias", "project", "tasks"].find((name) => failing.includes(name));
    assert.equal(f.state.transaction, reported ? `rolled back: ${reported}` : "committed");
    assert.equal((await pending).status, reported ? 400 : 200);
  }
});
