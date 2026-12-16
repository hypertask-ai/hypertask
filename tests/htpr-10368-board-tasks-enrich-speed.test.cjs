const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const defer = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const flush = () => new Promise((resolve) => setImmediate(resolve));
const waitingPrivacy = load("src/lib/tasks/waitingAgentPrivacy.ts", {
  "@/lib/agents/publicAgent": { PRIVATE_AGENT_DISPLAY_NAME: "Private agent" },
});

test("attachWaitingOnUsers starts user and agent lookups in one parallel wave", async () => {
  const events = [];
  const users = defer();
  const agents = defer();
  const agentCalls = [];
  const { attachWaitingOnUsers } = load("src/utils/controllers/tasks/attachWaitingOnUsers.ts", {
    "@/lib/prisma": {
      default: {
        user: { findMany: () => { events.push("user:start"); return users.promise; } },
        agent: { findMany: (args) => { agentCalls.push(args); events.push("agent:start"); return agents.promise; } },
      },
    },
    "@/lib/tasks/waitingAgentPrivacy": waitingPrivacy,
  });

  const pending = attachWaitingOnUsers([{ id: 1, projectId: 15, waitingOnUserId: 42, waitingOnAgentId: "agent-1" }, { id: 2, projectId: 15, waitingOnUserId: 42, waitingOnAgentId: "agent-2" }], 7);
  await flush();

  assert.deepEqual(events, ["user:start", "agent:start"]);
  const jacqueline = { id: 42, displayName: "Jacqueline Bolz", photoURL: "photo-42" };
  users.resolve([jacqueline]);
  agents.resolve([
    { id: "agent-1", displayName: "Runner One", photoURL: "photo-1", userId: 7, visibility: "PRIVATE", members: [] },
    { id: "agent-2", displayName: "Hidden Runner", photoURL: null, userId: 99, visibility: "PRIVATE", members: [] },
  ]);
  const result = await pending;

  assert.equal(agentCalls[0].relationLoadStrategy, "join");
  assert.deepEqual(result[0].waitingOnUser, jacqueline);
  assert.deepEqual(result[0].waitingOnAgent, { id: "agent-1", displayName: "Runner One", photoURL: "photo-1" });
  assert.equal(result[0].waitingOnAgentId, "agent-1");
  assert.equal(result[1].waitingOnAgentId, null);
  assert.equal(result[1].waitingOnAgent, null);
});

test("attachAgentStatus joins runs and scopes member visibility to the board project", async () => {
  const calls = [];
  const { attachAgentStatus } = load("src/utils/controllers/tasks/attachAgentStatus.ts", {
    "@/lib/prisma": {
      default: {
        agentRun: { findMany: async (args) => { calls.push(args); return []; } },
      },
    },
    "@/lib/agentStatus/chip": { AGENT_STATUS_MAX_AGE_MS: 1000 },
    "@/lib/agents/visibility": { isAgentVisibleToUser: () => true },
  });

  await attachAgentStatus([{ id: 1 }], 1000, { userId: 7, projectId: 15 });
  await attachAgentStatus([{ id: 1 }], 1000, { userId: 7 });

  assert.deepEqual(calls.map((call) => call.relationLoadStrategy), ["join", "join"]);
  assert.deepEqual(calls[0].select.agent.select.members, {
    where: { projectId: 15 },
    select: { projectId: true },
  });
  assert.deepEqual(calls[1].select.agent.select.members, {
    select: { projectId: true },
  });
});

test("getBoardTasks parallel merge preserves redacted and visible waiting agents", async () => {
  const rawTasks = [
    { id: 101, projectId: 15, waitingOnUserId: 42, waitingOnAgentId: "agent-1" },
    { id: 102, projectId: 15, waitingOnUserId: 42, waitingOnAgentId: "agent-2" },
  ];
  const enrichments = [
    { waitingOnUser: { id: 42, displayName: "Jacqueline Bolz", photoURL: null }, waitingOnAgentId: "agent-1", waitingOnAgent: { id: "agent-1", displayName: "Runner One", photoURL: null } },
    { waitingOnUser: { id: 42, displayName: "Jacqueline Bolz", photoURL: null }, waitingOnAgentId: null, waitingOnAgent: null },
  ];
  const getBoardTasks = load("src/utils/controllers/projects/getBoardTasks.ts", {
    "@/lib/tasks/sameBoardRelations": load("src/lib/tasks/sameBoardRelations.ts", {}),
    "@/lib/prisma": {
      default: {
        project: { findFirst: async () => ({ id: 15, project_view: { id: "project-view-15", allViews: [] } }) },
        task: { findMany: async () => rawTasks },
      },
    },
    "@/lib/ai/teamBillingSnapshotSelect": { teamBillingSnapshotSelect: {} },
    "./getAllIncludes": new Proxy({}, { get: () => () => ({}) }),
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: (project) => project },
    "@/lib/savedViews/boardDefaultSubtasks": { boardDefaultShowsSubtasks: async () => false },
    "@/utils/controllers/tasks/attachWaitingOnUsers": {
      attachWaitingOnUsers: async (tasks) => tasks.map((task, index) => ({ ...task, ...enrichments[index] })),
    },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": {
      attachOpenBlockingTasks: async (tasks) => tasks.map((task) => ({ ...task, blockingTasks: [] })),
    },
    "@/utils/controllers/tasks/attachAgentStatus": {
      attachAgentStatus: async (tasks) => tasks.map((task) => ({ ...task, agentStatus: null })),
    },
  }).default;

  const result = await getBoardTasks(15, 6, 6);

  assert.equal(result.status, 200);
  assert.deepEqual(result.json.tasks, [
    { id: 101, projectId: 15, waitingOnUserId: 42, ...enrichments[0], blockingTasks: [], agentStatus: null },
    { id: 102, projectId: 15, waitingOnUserId: 42, ...enrichments[1], blockingTasks: [], agentStatus: null },
  ]);
});
