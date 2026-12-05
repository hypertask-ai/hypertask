const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const HTPR_10124_ATOMIC_TASK_CLEANUP_FLAG = "htpr-10124-atomic-task-cleanup";
const ROOT = 1;
const CHILD_TASK = 2;
const CHILD_TABLES = ["reaction", "attachment", "comment", "taskLabel", "priority", "estimate", "reminder", "drafts", "assignees", "follower", "notification", "description", "taskSharing", "taskRelations", "task_Summary", "taskReadState", "savedContent", "taskMute", "customFieldValue", "readStatus"];

const inList = (cond, value) => (cond?.in ? cond.in.includes(value) : cond === value);

function childMatch(row, where) {
  if (where.taskId !== undefined && !inList(where.taskId, row.taskId)) return false;
  if (where.sourceTaskId !== undefined && !inList(where.sourceTaskId, row.sourceTaskId)) return false;
  if (where.targetTaskId !== undefined && !inList(where.targetTaskId, row.targetTaskId)) return false;
  return !where.OR || where.OR.some((branch) => childMatch(row, branch));
}

function taskMatch(task, where) {
  if (where.id !== undefined && !inList(where.id, task.id)) return false;
  if (where.status !== undefined && where.status !== task.status) return false;
  if (where.hardDeleteProcessingAt instanceof Date) return where.hardDeleteProcessingAt.getTime() === task.hardDeleteProcessingAt?.getTime();
  return where.parentTaskId?.not !== null || task.parentTaskId !== null;
}

function harness({ flagEnabled, failOn = null, staleLock = false } = {}) {
  const deleted = (id, parentTaskId) => ({ id, userId: 6, status: "Deleted", permanentlyDeleteAt: null, hardDeleteProcessingAt: null, parentTaskId });
  const rows = () => ({
    reaction: [], attachment: [{ taskId: ROOT }], comment: [{ taskId: ROOT }, { taskId: CHILD_TASK }],
    taskLabel: [], priority: [], estimate: [], reminder: [], drafts: [], assignees: [], follower: [],
    notification: [{ taskId: ROOT, userId: 6 }, { taskId: CHILD_TASK, userId: 985 }],
    description: [{ taskId: ROOT }], taskSharing: [], taskRelations: [{ sourceTaskId: ROOT, targetTaskId: CHILD_TASK }],
    task_Summary: [], taskReadState: [], savedContent: [], taskMute: [], customFieldValue: [], readStatus: [],
  });
  let live = { tasks: [deleted(ROOT, null), deleted(CHILD_TASK, ROOT)], pages: [{ id: 90, taskId: ROOT }], rows: rows() };
  const calls = [];
  const events = [];
  const search = [];
  const broadcasts = [];
  let released = false;
  let atomicLocks = 0;

  const queryRaw = async (strings) => {
    const text = Array.isArray(strings) ? strings.join(" ? ") : String(strings);
    if (text.includes("WITH RECURSIVE")) return [{ id: ROOT }, { id: CHILD_TASK }];
    if (text.includes("permanentlyDeleteAt")) return live.tasks.map((row) => ({ ...row }));
    if (text.includes('"Page"')) return live.pages.map(({ id }) => ({ id }));
    atomicLocks += 1;
    return live.tasks.map(({ id, status, hardDeleteProcessingAt }) => ({ id, status, hardDeleteProcessingAt: staleLock ? new Date(0) : hardDeleteProcessingAt }));
  };

  async function transaction(run) {
    const snapshot = structuredClone(live);
    events.push("begin");
    try {
      const result = await run(client("tx"));
      events.push("commit");
      return result;
    } catch (error) {
      live = snapshot;
      events.push("rollback");
      throw error;
    }
  }

  function client(via) {
    const models = {};
    for (const table of CHILD_TABLES) {
      models[table] = {
        findMany: async ({ where }) => live.rows[table].filter((row) => childMatch(row, where)),
        deleteMany: async ({ where }) => {
          calls.push(`${via}:${table}.deleteMany`);
          if (failOn === table && via === "tx") throw new Error(`${table} delete failed`);
          const before = live.rows[table].length;
          live.rows[table] = live.rows[table].filter((row) => !childMatch(row, where));
          return { count: before - live.rows[table].length };
        },
      };
    }
    models.task = {
      findUnique: async () => ({ subTasks: [] }),
      updateMany: async ({ where, data }) => {
        calls.push(`${via}:task.updateMany`);
        if (data.hardDeleteProcessingAt === null) released = true;
        const matched = live.tasks.filter((task) => taskMatch(task, where));
        matched.forEach((task) => Object.assign(task, data));
        return { count: matched.length };
      },
      deleteMany: async ({ where }) => {
        calls.push(`${via}:task.deleteMany`);
        const before = live.tasks.length;
        live.tasks = live.tasks.filter((task) => !taskMatch(task, where));
        return { count: before - live.tasks.length };
      },
    };
    models.page = {
      findMany: async ({ where }) => live.pages.filter((page) => inList(where.taskId, page.taskId)).map((page) => ({ id: page.id, links: [] })),
      update: async ({ where, data }) => {
        calls.push(`${via}:page.update`);
        const page = live.pages.find(({ id }) => id === where.id);
        page.taskId = data.taskId;
        return page;
      },
    };
    return via === "root" ? { ...models, $queryRaw: queryRaw, $transaction: transaction } : { ...models, $queryRaw: queryRaw };
  }

  const { permanentlyDeleteTask } = loadModule("src/utils/controllers/tasks/invokeTaskDelete.ts", {
    "@/lib/prisma": { default: client("root") },
    "@/lib/db/softDeleteReads": { anyStatus: {} },
    "@/lib/mcp/tasks/agentMutationFence": { assertAgentAssignmentChangeAllowed: async () => {}, cancelAgentMutationLeaseForHumanOverride: async () => {} },
    "@prisma/client": { Prisma: { join: (ids) => ids.join(", ") } },
    "@/lib/flags": { HTPR_10124_ATOMIC_TASK_CLEANUP_FLAG, isFeatureEnabled: async (key) => key === HTPR_10124_ATOMIC_TASK_CLEANUP_FLAG && flagEnabled },
    "@/utils/controllers/notifications/broadcastInboxForTask": {
      broadcastInboxForTask: (taskId, userIds) => (broadcasts.push({ taskId, userIds }), events.push("broadcast"), Promise.resolve()),
    },
    "../turbopuffer/turbopufferHelper": {
      deleteManyCommentsInTurbopuffer: async (taskId) => trace("comments", taskId),
      deleteTaskInTurbopuffer: (taskId) => trace("task", taskId),
    },
  });

  const trace = (kind, taskId) => {
    search.push(`${kind}:${taskId}`);
    events.push(`search:${kind}:${taskId}`);
  };

  return { permanentlyDeleteTask, db: () => live, calls, events, search, broadcasts, released: () => released, atomicLocks: () => atomicLocks };
}

test("a mid-cleanup failure rolls everything back and never touches search or the inbox", async () => {
  const h = harness({ flagEnabled: true, failOn: "description" });
  assert.equal(await h.permanentlyDeleteTask(ROOT, 6), "error");
  assert.ok(h.atomicLocks() > 0);
  assert.equal(h.calls.includes("tx:task.deleteMany"), false);
  assert.equal(h.db().rows.comment.length, 2);
  assert.equal(h.db().rows.description.length, 1);
  assert.equal(h.db().tasks.length, 2);
  assert.equal(h.db().pages[0].taskId, ROOT);
  assert.equal(h.released(), true);
  assert.equal(h.db().tasks[0].hardDeleteProcessingAt, null);
  assert.deepEqual(h.search, []);
  assert.deepEqual(h.broadcasts, []);
});

test("the atomic cleanup clears every child table, reparents pages, then reads search and inbox after commit", async () => {
  const h = harness({ flagEnabled: true });
  assert.equal(await h.permanentlyDeleteTask(ROOT, 6), "success");
  assert.deepEqual(
    h.calls.filter((call) => call.startsWith("tx:") && call.endsWith(".deleteMany") && call !== "tx:task.deleteMany"),
    CHILD_TABLES.map((table) => `tx:${table}.deleteMany`),
  );
  assert.equal(h.calls.some((call) => call.startsWith("root:") && call.endsWith(".deleteMany")), false);
  assert.deepEqual(h.db().tasks, []);
  for (const table of CHILD_TABLES) assert.deepEqual(h.db().rows[table], []);
  assert.equal(h.db().pages[0].taskId, null);
  assert.deepEqual(h.search, ["comments:1", "task:1", "comments:2", "task:2"]);
  assert.deepEqual(h.broadcasts.map(({ taskId }) => taskId), [ROOT, CHILD_TASK]);
  const commit = h.events.lastIndexOf("commit");
  assert.ok(h.events.slice(commit + 1).every((entry) => entry.startsWith("search:") || entry === "broadcast"));
});

test("a claim that changed under the transaction aborts before any child row is deleted", async () => {
  const h = harness({ flagEnabled: true, staleLock: true });
  assert.equal(await h.permanentlyDeleteTask(ROOT, 6), "error");
  assert.ok(h.atomicLocks() > 0);
  assert.equal(h.calls.filter((call) => call.startsWith("tx:") && call.endsWith(".deleteMany")).length, 0);
  assert.equal(h.db().rows.comment.length, 2);
  assert.equal(h.db().tasks.length, 2);
  assert.deepEqual(h.search, []);
  assert.deepEqual(h.broadcasts, []);
});

test("flag off keeps the legacy cleanup that deletes through the root client", async () => {
  const h = harness({ flagEnabled: false });
  assert.equal(await h.permanentlyDeleteTask(ROOT, 6), "success");
  assert.equal(h.atomicLocks(), 0);
  assert.ok(h.calls.includes("root:comment.deleteMany"));
  assert.ok(h.calls.includes("root:description.deleteMany"));
  assert.deepEqual(h.search, ["comments:1", "task:1"]);
  assert.equal(h.broadcasts.length, 1);
});
