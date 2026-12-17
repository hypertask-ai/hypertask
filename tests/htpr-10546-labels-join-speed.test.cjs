const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const call = async (handler, req) => {
  const result = { status: 0, body: null };
  const res = { status(code) { result.status = code; return res; }, json(value) { result.body = value; return res; } };
  await handler({ method: "POST", headers: {}, ...req }, res);
  return result;
};

const common = {
  "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
  "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  "@/lib/auth/agentScope": { withAgentScopeRequest: (_req, run) => run() },
  "@/lib/realtime/server": { broadcastBoardChange: () => {}, broadcastTaskChange: () => {} },
  "@/utils/controllers/activities/createLabelActivity": { default: async () => {} },
  "@/lib/mcp/tasks/services": { validateProjectMemberIds: async () => ({}) },
};

test("getByProject joins label tasks", async () => {
  let captured;
  const handler = loadModule("src/pages/api/labels/getByProject.ts", { ...common, "@/lib/prisma": { default: {
    project: { findFirst: async () => ({ id: 15 }) },
    label: { findMany: async (args) => { captured = args; return []; } },
  } } }).default;
  assert.equal((await call(handler, { query: { projectId: "15" } })).status, 200);
  assert.equal(captured.relationLoadStrategy, "join");
});

test("getByTask joins task labels", async () => {
  let captured;
  const handler = loadModule("src/pages/api/labels/getByTask.ts", { ...common, "@/lib/prisma": { default: {
    task: { findFirst: async () => ({ id: 42 }) },
    taskLabel: { findMany: async (args) => { captured = args; return []; } },
  } } }).default;
  assert.equal((await call(handler, { query: { taskId: "42" } })).status, 200);
  assert.equal(captured.relationLoadStrategy, "join");
});

const loadAssign = ({ existing, created }) => {
  const seen = { findMany: 0, create: null, deleted: [], raw: 0 };
  const tx = {
    $queryRaw: async () => { const n = seen.raw++; return n === 1 ? [{ id: 1 }] : [{ projectId: 15 }]; },
    taskLabel: {
      findMany: async () => { seen.findMany += 1; return existing; },
      create: async (args) => { seen.create = args; return created; },
      delete: async ({ where }) => { seen.deleted.push(where.id); },
    },
  };
  const handler = loadModule("src/pages/api/labels/assignLabel.ts", { ...common,
    "@/lib/prisma": { default: { user: { findUnique: async () => ({ id: 6, displayName: "V" }) }, $transaction: async (fn) => fn(tx) } },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskUpdatedWebhook: async () => [], publishAgentWebhookDeliveries: async () => {} },
  }).default;
  return { handler, seen };
};

test("assignLabel joins create, reads once on add and returns updated labels", async () => {
  const before = { id: 1, taskId: 42, labelId: 3, label: { id: 3, value: "Old" } };
  const created = { id: 2, taskId: 42, labelId: 9, label: { id: 9, value: "New" } };
  const { handler, seen } = loadAssign({ existing: [before], created });
  const result = await call(handler, { body: { taskId: 42, labelId: 9 } });
  assert.equal(result.status, 200);
  assert.equal(seen.create.relationLoadStrategy, "join");
  assert.equal(seen.findMany, 1);
  assert.deepEqual(result.body, [before, created]);
});

test("assignLabel reads once on remove and returns remaining labels", async () => {
  const kept = { id: 1, taskId: 42, labelId: 3, label: { id: 3, value: "Kept" } };
  const removed = { id: 2, taskId: 42, labelId: 9, label: { id: 9, value: "Removed" } };
  const { handler, seen } = loadAssign({ existing: [kept, removed], created: null });
  const result = await call(handler, { body: { taskId: 42, labelId: 9 } });
  assert.equal(result.status, 200);
  assert.equal(seen.create, null);
  assert.equal(seen.findMany, 1);
  assert.deepEqual(seen.deleted, [2]);
  assert.deepEqual(result.body, [kept]);
});
