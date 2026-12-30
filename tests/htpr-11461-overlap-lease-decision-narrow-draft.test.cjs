const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const AGENT = "11111111-1111-4111-8111-111111111111";
const TASK = { id: 42, projectId: 15 };
const USER = { id: 6, email: "person@example.invalid", displayName: "P", photoURL: null };

function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const settle = () => new Promise((resolve) => setImmediate(resolve));
const json = (body, init = {}) => ({ body, status: init.status ?? 200 });
const request = (body) => ({ json: async () => body });
class TaskTeamScopeError extends Error {}
class AgentWritingError extends Error {}

const base = (prisma, resolveTask = async () => TASK) => {
  const ctx = { user: USER, agentId: AGENT, teamScope: null };
  return {
    "next/server": { NextResponse: { json } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, validateMcpRouteAuth: async () => ctx, checkMcpRouteRateLimit: async () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_options, run) => run(() => {}) },
    "@/lib/mcp/tasks/resolveTask": { validateTaskIdentifier: () => ({ valid: true }), findTaskByIdentifier: resolveTask, taskIdentifierErrorResponse: () => null },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), projectContentAccessWhere: () => ({}) },
  };
};

function leaseRoute({ tx, outerStatus = "Normal", started = [] }) {
  const prisma = {
    $transaction: async (run) => run(tx),
    task: { findFirst: async () => ({ status: outerStatus }) },
  };
  return loadModule("src/app/api/mcp/tasks/lease/claim/route.ts", {
    ...base(prisma),
    "@/lib/mcp/tasks/lease": { canManageLease: () => false, clampLeaseTtlSeconds: () => 300, isValidLeaseToken: () => true, isValidTaskId: () => true },
    "@/lib/mcp/tasks/agentMutationFence": {
      lockAgentMutationFence: async () => { await settle(); started.push("fence"); },
      lockTaskTeamScope: async () => { await settle(); started.push("scope"); },
      TaskTeamScopeError,
    },
  });
}

test("lease claim overlaps the live task and assignment reads after both locks", async () => {
  const started = [];
  const reads = { task: deferred(), assignees: deferred() };
  const lease = { taskId: 42, holder: 6, agentId: AGENT, token: null, expiresAt: new Date(0), heartbeatAt: new Date(0) };
  const tx = {
    task: { findUnique: () => { started.push("task"); return reads.task.promise; } },
    assignees: { findMany: () => { started.push("assignees"); return reads.assignees.promise; } },
    $queryRaw: async () => { started.push("insert"); return [lease]; },
  };
  const { POST } = leaseRoute({ tx, started });
  const pending = POST(request({ task_id: 42, require_assignment: true }));
  for (let turn = 0; turn < 6; turn += 1) await settle();
  assert.deepEqual(started.slice(0, 2), ["fence", "scope"]);
  assert.deepEqual(started.slice(2).sort(), ["assignees", "task"]);
  reads.assignees.resolve([{ agentId: AGENT }]);
  reads.task.resolve({ status: "Normal" });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.lease.agentId, AGENT);
  assert.equal(started.at(-1), "insert");
});

test("lease claim reports a deleted task ahead of an assignment lookup error", async () => {
  const tx = {
    task: { findUnique: async () => ({ status: "Deleted" }) },
    assignees: { findMany: async () => { throw new Error("assignment lookup failed"); } },
    $queryRaw: async () => assert.fail("a deleted task must not be leased"),
  };
  const { POST } = leaseRoute({ tx, outerStatus: "Deleted" });
  const response = await POST(request({ task_id: 42, require_assignment: true }));
  assert.equal(response.status, 409);
  assert.equal(response.body.error, "Task lifecycle precondition failed");
});

function decisionRoute({ prisma, resolveTask, enforceAgentWriting }) {
  return loadModule("src/lib/mcp/operations/decisions/operation.ts", {
    ...base(prisma, resolveTask),
    "@prisma/client": { DecisionRequestStatus: { Pending: "Pending", Answered: "Answered", Cancelled: "Cancelled" } },
    "@/lib/agents/writing": { AgentWritingError, agentWritingDetails: () => ({}) },
    "@/lib/agents/writingEnforcement": { enforceAgentWriting },
    "@/lib/mcp/tasks/agentMutationFence": { lockTaskTeamScope: async () => {}, TaskTeamScopeError },
    "@/lib/api/refusal": { RefusalError: class extends Error {} },
    "@/lib/mcp/defineOperation": { defineReadOperation: () => async () => {} },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => ({ id: 9 }) },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (html) => html },
  });
}
const decisionBody = { task_id: 42, question: "Ship it?", options: ["Yes", "No"] };

test("decision create starts the task, user and writing checks before any resolves", async () => {
  const started = [];
  const reads = { task: deferred(), user: deferred(), writing: deferred() };
  const row = { id: 1, taskId: 42, question: "Ship it?", options: ["Yes", "No"], status: "Pending", answer: null, answerNote: null, createdAt: new Date(0), answeredAt: null, commentId: 9 };
  const { POST } = decisionRoute({
    prisma: {
      user: { findUnique: () => { started.push("user"); return reads.user.promise; } },
      task: { findUnique: async () => { started.push("owner"); return { userId: 6 }; } },
      decisionRequest: { create: async () => row, update: async () => row },
    },
    resolveTask: () => { started.push("task"); return reads.task.promise; },
    enforceAgentWriting: () => { started.push("writing"); return reads.writing.promise; },
  });
  const pending = POST(request(decisionBody));
  await settle();
  assert.deepEqual([...started].sort(), ["task", "user", "writing"]);
  reads.task.resolve(TASK);
  reads.user.resolve(USER);
  reads.writing.resolve();
  const response = await pending;
  assert.equal(response.status, 201);
  assert.equal(response.body.comment_id, 9);
});

for (const [missing, task, user, owner] of [
  ["task", null, USER, { userId: 6 }],
  ["current user", TASK, null, { userId: 6 }],
  ["task owner", TASK, USER, null],
]) {
  test(`decision create answers 404 for a missing ${missing} ahead of a writing refusal`, async () => {
    const { POST } = decisionRoute({
      prisma: { user: { findUnique: async () => user }, task: { findUnique: async () => owner } },
      resolveTask: async () => task,
      enforceAgentWriting: async () => { throw new AgentWritingError("too long"); },
    });
    const response = await POST(request(decisionBody));
    assert.equal(response.status, 404);
    assert.equal(response.body.error, "Task not found or access denied");
  });
}

test("decision create still refuses bad agent writing before any write", async () => {
  const { POST } = decisionRoute({
    prisma: {
      user: { findUnique: async () => USER },
      task: { findUnique: async () => ({ userId: 6 }) },
      decisionRequest: { create: async () => assert.fail("refused text must not be written") },
    },
    resolveTask: async () => TASK,
    enforceAgentWriting: async () => { throw new AgentWritingError("too long"); },
  });
  const response = await POST(request(decisionBody));
  assert.equal(response.status, 400);
  assert.equal(response.body.error, "too long");
});

test("draft create reads only the id of an existing draft", async () => {
  const calls = {};
  const prisma = { drafts: {
    findFirst: async (args) => { calls.findFirst = args; return { id: 5 }; },
    update: async (args) => {
      calls.update = args;
      return { id: 5, taskId: 42, type: "Comment", content: "hello", updatedAt: new Date(0), task: { ticketNumber: "HTPR-42" }, user: USER };
    },
  } };
  const { POST } = loadModule("src/lib/mcp/operations/drafts/operation.ts", base(prisma));
  const response = await POST(request({ task_id: 42, draft_type: "comment", text: "hello" }));
  assert.equal(response.status, 200);
  assert.deepEqual(calls.findFirst.select, { id: true });
  assert.deepEqual(calls.update.where, { id: 5 });
  assert.equal(response.body.draft.text, "hello");
});
