const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const settle = () => new Promise((done) => setImmediate(done));
function gated() {
  const started = [];
  const gates = {};
  const start = (name) => {
    started.push(name);
    return new Promise((resolve, reject) => { gates[name] = { resolve, reject }; });
  };
  return { started, gates, start };
}

function startCreate(index) {
  const h = gated();
  const tx = {
    $executeRaw: () => h.start("lock"),
    project: { findUnique: () => h.start("project") },
    task: { create: async ({ data }) => {
      h.started.push("create");
      return { ...data, id: 101, project: { teamId: null }, priority: null };
    } },
  };
  let settled = false;
  const create = loadModule("src/utils/controllers/tasks/create.ts", {
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/utils/controllers/projects/archivedBoardTickets": { ArchivedBoardTicketError: class extends Error {}, assertBoardTakesNewTickets: async () => {} },
    "../description/common-description-create": { default: async () => {} },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      section: { findFirst: async () => ({ id: 9, section_title: "Backlog" }) },
      task: { findFirst: async () => ({ id: 1 }) },
      drafts: { create: async () => {} },
    } },
    "@/lib/ai/labelClassifier": { scheduleClassifyNewTaskAiLabels: () => {} },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: () => h.start("index") },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/lib/mcp/webhooks/taskEvents": { createTaskWithBoardWebhookOutbox: async (_db, _actor, run) => {
      try {
        return { result: (await run(tx)).result, boardWebhookDeliveryIds: [] };
      } finally { settled = true; }
    } },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => {} },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskCreatedPending: async () => {}, markAgentTaskCreatedReady: async () => {}, emitAgentTaskCreatedWebhook: async () => {} },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: async () => {} },
  }).default;
  const work = create({ title: "Task", description: "", section: "Backlog", userId: 7, ranking: "r", projectId: 15, sectionId: 9, index, currentUser: { id: 7 } });
  return { ...h, work, settled: () => settled };
}

for (const index of [0, 1]) {
  test(`task create overlaps the board read and number allocation after the lock (index ${index})`, async () => {
    const h = startCreate(index);
    await settle();
    assert.deepEqual(h.started, ["lock"]);
    h.gates.lock.resolve();
    await settle();
    assert.deepEqual(h.started, ["lock", "project", "index"]);
    h.gates.index.resolve(42);
    h.gates.project.resolve({ uniqueIdentifier: "TEST", firstTaskPointerTaskId: null });
    assert.equal((await h.work).json.ticketNumber, "TEST-42");
  });

  test(`task create drains both reads before a rejection leaves the transaction (index ${index})`, async () => {
    const h = startCreate(index);
    await settle();
    h.gates.lock.resolve();
    await settle();
    h.gates.project.reject(new Error("project read failed"));
    await settle();
    assert.equal(h.settled(), false);
    h.gates.index.reject(new Error("allocation failed"));
    assert.equal((await h.work).status, 500);
    assert.equal(h.started.includes("create"), false);
  });
}

function startAdd() {
  const h = gated();
  const { addAgentToBoard } = loadModule("src/utils/controllers/agents/boardMembers.ts", {
    "@/lib/mcp/agents/delegatedAccess": {},
    "@/lib/mcp/agents/selfJoin": {},
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: async () => true, ownerTeamWhere: () => ({}) },
    "@/lib/flags": stubFlags({}),
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  const work = addAgentToBoard(15, "agent-1", 6, null, {
    project: { findFirst: ({ where }) => where.team ? h.start("ownerTeam") : Promise.resolve({ id: 15, ownerId: 99, teamId: "a" }) },
    member: { findFirst: ({ where }) => h.start(where.userId ? "access" : "existing") },
    agent: { findFirst: () => h.start("agent") },
  });
  return { ...h, work };
}

test("adding an agent overlaps access with the agent read and refuses access first", async () => {
  const h = startAdd();
  await settle();
  assert.deepEqual(h.started, ["access", "agent"]);
  h.gates.agent.resolve(null);
  h.gates.access.resolve(null);
  assert.deepEqual(await h.work, { ok: false, status: 403, message: "You do not have permission to add agents to this board" });
});

test("adding an agent overlaps the owner team and membership checks and refuses the team first", async () => {
  const h = startAdd();
  await settle();
  h.gates.access.resolve({ id: 1 });
  h.gates.agent.resolve({ id: "agent-1", userId: 6, archivedAt: null, members: [{ project: { teamId: "a" } }] });
  await settle();
  assert.deepEqual(h.started, ["access", "agent", "ownerTeam", "existing"]);
  h.gates.existing.resolve({ id: 2 });
  h.gates.ownerTeam.resolve(null);
  assert.deepEqual(await h.work, { ok: false, status: 403, message: "You do not have permission to add this agent to this team" });
});
