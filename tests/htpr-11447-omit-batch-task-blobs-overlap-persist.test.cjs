const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const PLAN_LIMIT = { planLimit: true };
const AGENT = { id: "agent-1", name: "Runner" };
const noop = async () => {};

function batchHarness() {
  const queries = [];
  const { handleBatchBody } = loadModule("src/lib/mcp/tasks/batchTasks.ts", {
    "@/lib/prisma": { default: { task: { findMany: async (query) => { queries.push(query); return [{ id: 42 }]; } } } },
    "@/lib/api/refusal": {},
    "@/lib/planLimits": {},
    "@/lib/mcp/operationCrashReport": {},
    "@/lib/mcp/agents/scopes": {},
    "@/lib/mcp/tasks/mappers": { taskMcpGetInclude: () => ({ project: true }), mapTaskToMcpGetResponse: (task) => task },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: async () => ({ id: 42 }), findReusedKeyCollisions: async () => [] },
    "@/lib/mcp/tasks/updateTask": {},
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [] },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
  });
  const ctx = { user: { id: 7, email: "actor@example.test" }, agentId: null, teamScope: null };
  return { queries, get: (input) => handleBatchBody({}, ctx, { op: "get", ...input }) };
}

test("batch get by task_ids joins relations and omits the description JSON", async () => {
  const { queries, get } = batchHarness();
  const response = await get({ task_ids: [42] });
  assert.deepEqual(await response.json(), { success: true, tasks: [{ id: 42 }], notFound: [] });
  assert.deepEqual(queries, [{
    where: { id: { in: [42] }, project: { ownerId: 7 } },
    omit: { descriptionJson: true },
    include: { project: true },
    relationLoadStrategy: "join",
  }]);
});

function persistHarness({ broadcast = noop, agentSummary = async () => AGENT, updateSection = noop } = {}) {
  const { persistTaskUpdates } = loadModule("src/lib/mcp/tasks/fields/persist.ts", {
    "@/lib/prisma": {
      default: {
        agent: { findUnique: async () => ({ id: AGENT.id }) },
        task: { findMany: async ({ where }) => where.id.in.map((id) => ({ id, projectId: 15 })) },
        $transaction: (run) => run({}),
      },
    },
    "@/lib/planLimits": {
      isPlanLimitReachedError: (value) => value?.planLimit === true,
      planLimitResponse: () => ({ status: 402, body: { ...PLAN_LIMIT, success: false, error: "Plan limit reached" } }),
    },
    "@/lib/api/refusal": { refusalOf: () => null },
    "@/lib/api/errorMessage": { toErrorMessage: (error) => error.message },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: agentSummary },
    "@/lib/mcp/tasks/mappers": { taskDetailInclude: () => ({}), mapTaskToDetail: ({ id }) => ({ id }) },
    "@/lib/mcp/tasks/broadcastTaskUpdates": { broadcastTaskUpdates: broadcast },
    "@/lib/mcp/tasks/agentMutationFence": { assertAgentAssignmentChangeAllowed: noop },
    "@/lib/agents/activityAttribution": { actingAgentSelect: {} },
    "@/lib/pullRequests/taskPullRequests": { PullRequestLinkError: class extends Error {} },
    "./section": { updateTaskSection: updateSection },
    "./status": { updateTaskStatus: noop },
    "./text": { updateTaskText: noop },
    "./dueDate": { updateTaskDueDate: noop },
    "./priority": { updateTaskPriority: noop },
    "./estimate": { updateTaskEstimate: noop },
    "./labels": { updateTaskLabels: noop },
    "./contract": { updateTaskContract: noop },
    "./pullRequest": { updateTaskPullRequest: noop },
    "./assignees": { updateTaskAssignees: noop },
  });
  const context = { ctx: { agentId: AGENT.id, teamScope: null }, user: { id: 7 }, requestBody: {}, hasDueDate: false };
  return (ids) => persistTaskUpdates(context, ids.map((id) => ({ id })));
}

test("task updates start the broadcast and agent lookup together and wait for both", async () => {
  const started = [];
  const broadcast = Promise.withResolvers();
  const agent = Promise.withResolvers();
  const persist = persistHarness({
    broadcast: (tasks, userId) => { started.push(["broadcast", tasks.map(({ id }) => id), userId]); return broadcast.promise; },
    agentSummary: (agentId, userId) => { started.push(["agent", agentId, userId]); return agent.promise; },
  });
  let settled = false;
  const pending = persist([42]).then((result) => { settled = true; return result; });

  await nextTurn();
  const startedWhileHeld = [...started];
  agent.resolve(AGENT);
  await nextTurn();
  const settledBeforeBroadcast = settled;
  broadcast.resolve();
  const result = await pending;

  assert.deepEqual(startedWhileHeld, [["broadcast", [42], 7], ["agent", AGENT.id, 7]]);
  assert.equal(settledBeforeBroadcast, false);
  assert.deepEqual(result, {
    success: true,
    tasks: [{ id: 42 }],
    task: { id: 42 },
    message: "1 task(s) updated successfully",
    agent: AGENT,
  });
});

test("a partial plan refusal still broadcasts the saved tasks and returns them", async () => {
  const broadcasts = [];
  const persist = persistHarness({
    broadcast: async (tasks) => { broadcasts.push(tasks.map(({ id }) => id)); },
    updateSection: async (_context, task) => { if (task.id === 43) throw PLAN_LIMIT; },
  });

  await assert.rejects(persist([42, 43]), (error) => {
    assert.equal(error.name, "UpdateTaskPersistenceError");
    assert.equal(error.status, 402);
    assert.deepEqual(error.response, { ...PLAN_LIMIT, success: false, error: "Plan limit reached", tasks: [{ id: 42 }] });
    return true;
  });
  assert.deepEqual(broadcasts, [[42]]);
});
