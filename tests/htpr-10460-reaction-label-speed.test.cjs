const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { pagesHandlerForAppRoute } = require("./helpers/app-route-pages.cjs");

function gate(values) {
  const started = [];
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const timer = setTimeout(() => release(new Error("not parallel")), 200);
  timer.unref?.();
  const call = (name) => {
    started.push(name);
    if (started.length === Object.keys(values).length) { clearTimeout(timer); release(null); }
    return ready.then((outcome) => {
      if (outcome instanceof Error) throw outcome;
      return values[name];
    });
  };
  return { started, call };
}

async function invoke(handler, body) {
  const captured = { status: 0, body: null };
  const response = {
    status(code) { captured.status = code; return response; },
    json(payload) { captured.body = payload; return response; },
  };
  await handler({ method: "POST", headers: {}, body }, response);
  return captured;
}

const common = {
  "@/lib/auth/agentScope": { withAgentScopeRequest: (_req, run) => run(), prepareAgentScope: async () => {} },
  "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
  "@/lib/realtime/server": { broadcastTaskComment: async () => {}, broadcastBoardChange: () => {}, broadcastTaskChange: () => {} },
  "@/utils/controllers/activities/createLabelActivity": { default: async () => {} },
  "@/lib/agentWebhooks/outbox": { persistAgentTaskUpdatedWebhook: async () => [], publishAgentWebhookDeliveries: async () => {} },
};

function loadReaction(g) {
  const calls = [];
  const loaded = loadModule("src/pages/api/comments/addReaction.ts", {
    ...common,
    "@/lib/prisma": { default: { comment: { findFirst: async () => { calls.push("comment"); return g.call("comment"); } }, $transaction: async () => { throw new Error("no tx"); } } },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTaskContent: async () => { calls.push("access"); return g.call("access"); } },
    "@/lib/agentWebhooks/commentReaction": { prepareCommentReactionWebhook: async () => { calls.push("webhook"); return g.call("webhook"); }, persistCommentReactionWebhook: async () => [] },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: async () => {} },
    "@/utils/controllers/comments/readReceipts": { omitCommentSeen: (c) => c },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => null },
    "@/lib/mcp/comments/reactionLock": { lockCommentReactions: async () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
  });
  return { handler: loaded.default, calls };
}

test("addReaction runs precondition reads in parallel and keeps 403 before 404", async () => {
  const body = { userId: 6, taskId: 42, commentId: 7, unified: "1f44d", emoji: "👍" };
  const g = gate({ access: false, comment: null, webhook: null });
  const first = loadReaction(g);
  assert.equal((await invoke(first.handler, body)).status, 403);
  assert.deepEqual(first.calls, ["access", "comment", "webhook"]);
  assert.deepEqual(g.started, ["access", "comment", "webhook"]);
  const second = loadReaction(gate({ access: true, comment: null, webhook: null }));
  assert.equal((await invoke(second.handler, body)).status, 404);
});

test("assignLabel joins labelsBefore and skips duplicate findFirst", async () => {
  const queries = [];
  let findFirstCalled = false;
  const tx = {
    $queryRaw: async () => { const raw = queries.filter((q) => q.raw).length; queries.push({ raw: true }); return raw === 0 ? [{ projectId: 15 }] : raw === 1 ? [{ id: 1 }] : [{ projectId: 15 }]; },
    taskLabel: {
      findMany: async (args) => { queries.push(args); return [{ taskId: 42, labelId: "9", label: { id: 9, value: "Bug" } }]; },
      findFirst: async () => { findFirstCalled = true; return null; },
      delete: async () => ({}),
    },
  };
  const loaded = loadModule("src/pages/api/labels/assignLabel.ts", {
    ...common,
    "@/lib/prisma": { default: { user: { findUnique: async () => ({ id: 6, displayName: "V" }) }, $transaction: async (fn) => fn(tx) } },
    "@/lib/mcp/tasks/services": { validateProjectMemberIds: async () => ({}) },
  });
  assert.equal((await invoke(loaded.default, { taskId: 42, labelId: "9" })).status, 200);
  const findMany = queries.filter((q) => !q.raw);
  assert.equal(findMany[0].relationLoadStrategy, "join");
  assert.equal(findMany.length, 1);
  assert.equal(findFirstCalled, false);
});

function loadCreateLabel({ memberCheck = {}, check = null, userRow = { id: 6, displayName: "V" }, g = null } = {}) {
  const run = (name, fallback) => async () => (g ? g.call(name) : fallback);
  return pagesHandlerForAppRoute(loadModule, "src/app/api/labels/createLabel/route.ts", {
    ...common,
    "@/lib/prisma": {
      default: {
        user: { findUnique: run("user", userRow) },
        label: { findFirst: run("label", check), create: async (args) => ({ id: 1, ...args.data }) },
      },
    },
    "@/lib/mcp/tasks/services": { validateProjectMemberIds: run("member", memberCheck) },
    "@/lib/ai/labelClassifier": { scheduleBackfillAiLabel: () => {} },
  });
}

test("createLabel overlaps user, member and duplicate checks in parallel", async () => {
  const g = gate({ user: { id: 6, displayName: "V" }, member: {}, label: null });
  const result = await invoke(loadCreateLabel({ g }), { taskId: 42, projectId: 15, value: "New", CreateLabelAndReturn: true });
  assert.equal(result.status, 200);
  assert.deepEqual(g.started, ["user", "member", "label"]);
});

test("createLabel keeps 401, 400 missing, 400 prompt, 403 and 400 duplicate order", async () => {
  assert.equal((await invoke(loadCreateLabel({ userRow: null }), {})).status, 401);
  assert.equal((await invoke(loadCreateLabel(), {})).status, 400);
  const tooLong = await invoke(loadCreateLabel({ memberCheck: { error: true }, check: { id: 1 } }), { projectId: 15, value: "X", ai_prompt: "a".repeat(1001) });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.body.message, "ai_prompt is too long");
  assert.equal((await invoke(loadCreateLabel({ memberCheck: { error: true }, check: { id: 1 } }), { projectId: 15, value: "X" })).status, 403);
  const duplicate = await invoke(loadCreateLabel({ check: { id: 1 } }), { projectId: 15, value: "X" });
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.body.message, "Duplicate found");
});
