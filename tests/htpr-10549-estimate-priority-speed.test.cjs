const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const makeResponse = () => ({ statusCode: 0, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

function setup(file, field, hooks = {}) {
  const calls = { user: 0, agent: 0, agentArgs: null, taskArgs: null };
  const prisma = {
    task: { findFirst: async (args) => { calls.taskArgs = args; return { id: 10, projectId: 1, sectionId: 5, [field]: null }; } },
    agent: {
      findUnique: async (args) => {
        calls.agent++;
        calls.agentArgs = args;
        if (hooks.onAgent) await hooks.onAgent();
        return { id: "agent-1", userId: 7, displayName: "Agent", photoURL: null };
      },
    },
    [field]: { create: async (q) => q.data, update: async (q) => q.data, deleteMany: async () => ({ count: 1 }) },
  };
  const activity = { __esModule: true, default: () => {} };
  const mod = loadModule(file, {
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (req, run) => run(),
      prepareAgentScope: async () => {},
      agentScopeEnforced: () => false,
      recordAgentBoardScopeMiss: () => {},
    },
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: () => ({ ok: true }) },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/utils/controllers/activities/CreatePriorityActivity": activity,
    "@/utils/controllers/activities/createEstimateActivity": activity,
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7, teamScope: null }) },
    "@/lib/auth/sessionUserRecord": {
      loadSessionUserRecord: async () => {
        calls.user++;
        if (hooks.onUser) await hooks.onUser();
        return { id: 7, displayName: "User" };
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({ writeAccessFor: 7 }) },
  }).default;
  async function call(body) {
    const res = makeResponse();
    await mod({ method: "POST", headers: {}, body }, res);
    return res;
  }
  return { call, calls };
}

function blockingHook() {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  return { hook: () => gate, release: () => release() };
}

async function assertOverlap(file, field, body) {
  const blocker = blockingHook();
  const set = setup(file, field, { onUser: blocker.hook, onAgent: blocker.hook });
  const pending = set.call(body);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(set.calls.user, 1);
  assert.equal(set.calls.agent, 1);
  blocker.release();
  const res = await pending;
  assert.equal(res.statusCode, 200);
  assert.equal(set.calls.taskArgs.relationLoadStrategy, "join");
  return set.calls;
}

test("setEstimate skips user lookup on invalid body and clear, overlaps lookups on set", async () => {
  const invalid = setup("src/pages/api/estimate/setEstimate.ts", "estimate");
  const badRes = await invalid.call({ taskId: 10, estimate_index: 2 });
  assert.equal(badRes.statusCode, 400);
  assert.equal(invalid.calls.user, 0);
  assert.equal(invalid.calls.agent, 0);
  assert.equal(invalid.calls.taskArgs, null);

  const clear = setup("src/pages/api/estimate/setEstimate.ts", "estimate");
  const clearRes = await clear.call({ taskId: 10, estimate_index: 0, estimate_value: "S", agentId: "agent-1" });
  assert.equal(clearRes.statusCode, 200);
  assert.equal(clear.calls.user, 0);
  assert.equal(clear.calls.agent, 0);
  assert.equal(clear.calls.taskArgs.relationLoadStrategy, "join");

  await assertOverlap("src/pages/api/estimate/setEstimate.ts", "estimate", { taskId: 10, estimate_index: 2, estimate_value: "S", agentId: "agent-1" });
});

test("setPriority skips user lookup on invalid body, overlaps slim lookups, joins task", async () => {
  const invalid = setup("src/pages/api/priority/setPriority.ts", "priority");
  const badRes = await invalid.call({ taskId: 10, priority_index: 2 });
  assert.equal(badRes.statusCode, 400);
  assert.equal(invalid.calls.user, 0);
  assert.equal(invalid.calls.agent, 0);
  assert.equal(invalid.calls.taskArgs, null);

  const calls = await assertOverlap("src/pages/api/priority/setPriority.ts", "priority", { taskId: 10, priority_index: 2, Priority_Value: "High", agentId: "agent-1" });
  assert.deepEqual(calls.agentArgs.select, { id: true, userId: true, displayName: true, photoURL: true });
});
