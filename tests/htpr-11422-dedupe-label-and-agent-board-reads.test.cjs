const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const settle = () => new Promise((done) => setImmediate(done));
const actor = { id: 6, email: "qa@test.local" };
const agentModuleStubs = {
  "@/lib/mcp/agents/delegatedAccess": {
    assertAgentBoardInviteScope: async () => {},
    getAgentBoardScope: async () => new Set(),
    selfBoardAccessRefusal: () => "refused",
  },
  "@/lib/mcp/agents/selfJoin": { allowAgentSelfJoin: async () => ({ ok: true }) },
  "@/lib/flags/definitions/htpr-10265-agent-self-join": { HTPR_10265_AGENT_SELF_JOIN_FLAG: "htpr-10265-agent-self-join" },
};

function labelMutations(initial = []) {
  const labelQueries = [];
  const state = { stored: [...initial], transactions: 0 };
  const row = (labelId) => ({ taskId: 99, labelId, label: { id: labelId, value: labelId } });
  const tx = {
    $queryRaw: async () => [{ projectId: 15 }],
    taskLabel: {
      findMany: async () => state.stored.map(row),
      create: async ({ data }) => {
        state.stored.push(data.labelId);
        return row(data.labelId);
      },
      deleteMany: async ({ where }) => {
        state.stored = state.stored.filter((id) => id !== where.labelId);
        return { count: 1 };
      },
    },
  };
  const { mutateTaskLabels } = loadModule("src/lib/mcp/tasks/services.ts", {
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/lib/prisma": { default: {
      label: { findMany: async (args) => {
        labelQueries.push(args);
        return [{ id: "lbl-1", value: "One" }, { id: "lbl-2", value: "Two" }, { id: "lbl-3", value: "Three" }];
      } },
      $transaction: async (run) => {
        state.transactions += 1;
        return run(tx);
      },
    } },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: () => null },
    "./mappers": { taskDetailInclude: () => ({}) },
    "@/lib/mcp/boards/sectionLookup": { sectionRefusal: () => null },
    "@/lib/constants/constants": { PriorityConstants: {}, EstimateConstants: {} },
    "@/utils/controllers/activities/createLabelActivity": { default: async () => {} },
    "@/utils/controllers/urls/extractUrlsFromContent": { buildMcpImageUrls: () => [], persistUrlsForDescription: async () => {} },
    "@/lib/auth/session": { signSession: async () => "tok", SESSION_COOKIE: "sid" },
    "@/lib/auth/slimUserCookie": { slimUserForCookie: (user) => user },
    "@/lib/agentWebhooks/outbox": {
      persistAgentTaskUpdatedWebhook: async () => [],
      publishAgentWebhookDeliveries: async () => {},
    },
  });
  return { labelQueries, state, mutate: (changes) => mutateTaskLabels(99, 15, changes, actor) };
}

test("label mutation loads project labels once for add, remove and skipIfPresent", async () => {
  const { labelQueries, state, mutate } = labelMutations(["lbl-1"]);
  await mutate({ add: ["two"], remove: ["One"], skipIfPresent: ["lbl-3"] });
  assert.deepEqual(labelQueries, [{ where: { projectId: 15 }, select: { id: true, value: true } }]);
  assert.deepEqual(state.stored, ["lbl-2"]);
});

test("label mutation still honors skipIfPresent when labels are shared", async () => {
  const { labelQueries, state, mutate } = labelMutations(["lbl-3"]);
  await mutate({ add: ["Two"], skipIfPresent: ["Three"] });
  assert.equal(labelQueries.length, 1);
  assert.deepEqual(state.stored, ["lbl-3"]);
});

test("label mutation with one populated list reads project labels once", async () => {
  const { labelQueries, state, mutate } = labelMutations();
  await mutate({ add: ["Two"] });
  assert.equal(labelQueries.length, 1);
  assert.deepEqual(state.stored, ["lbl-2"]);
});

test("label mutation skips the project label read when every list is empty", async () => {
  for (const changes of [{}, { add: [], remove: [], skipIfPresent: [] }]) {
    const { labelQueries, state, mutate } = labelMutations(["lbl-1"]);
    await mutate(changes);
    assert.equal(labelQueries.length, 0);
    assert.deepEqual(state.stored, ["lbl-1"]);
  }
});

for (const [name, changes, missing] of [
  ["add first", { add: ["no-add"], remove: ["no-remove"], skipIfPresent: ["no-skip"] }, "no-add"],
  ["remove second", { add: ["One"], remove: ["no-remove"], skipIfPresent: ["no-skip"] }, "no-remove"],
  ["skipIfPresent last", { add: ["One"], remove: ["Two"], skipIfPresent: ["no-skip"] }, "no-skip"],
]) {
  test(`label mutation reports unresolved labels in order: ${name}`, async () => {
    const { labelQueries, state, mutate } = labelMutations();
    await assert.rejects(mutate(changes), (error) => {
      assert.ok(error.message.startsWith(`Label(s) not found in project: ${missing}. `), error.message);
      return true;
    });
    assert.equal(labelQueries.length, 1);
    assert.equal(state.transactions, 0);
  });
}

test("agent board updates start both flag checks and the agent read together", async () => {
  const started = [];
  const gates = { crossTeam: deferred(), selfJoin: deferred(), agent: deferred() };
  const start = (name) => {
    started.push(name);
    return gates[name].promise;
  };
  const { updateOwnedAgentBoards } = loadModule("src/lib/mcp/agents/updateBoards.ts", {
    ...agentModuleStubs,
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: () => start("crossTeam"), ownerTeamWhere: () => ({}) },
    "@/lib/flags": stubFlags({ "htpr-10265-agent-self-join": () => start("selfJoin") }),
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true, recordAgentBoardScopeMiss: () => {} },
    "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}) },
  });
  const tx = { agent: { findFirst: () => start("agent") }, member: {}, project: {} };
  const pending = updateOwnedAgentBoards(
    { $transaction: (run) => run(tx) },
    async () => null,
    6,
    { agentId: "agent-1", addProjectIds: [15], removeProjectIds: [] },
  );
  const refusal = assert.rejects(pending, { status: 404, message: "Agent not found or you do not own this agent" });
  await settle();
  assert.deepEqual([...started].sort(), ["agent", "crossTeam", "selfJoin"]);
  gates.crossTeam.resolve(true);
  gates.selfJoin.resolve(false);
  gates.agent.resolve(null);
  await refusal;
});

test("adding an agent to a board starts the cross-team check and project read together", async () => {
  const started = [];
  const gates = { crossTeam: deferred(), project: deferred() };
  const start = (name) => {
    started.push(name);
    return gates[name].promise;
  };
  const { addAgentToBoard } = loadModule("src/utils/controllers/agents/boardMembers.ts", {
    ...agentModuleStubs,
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: () => start("crossTeam"), ownerTeamWhere: () => ({}) },
    "@/lib/flags": stubFlags({ "htpr-10265-agent-self-join": false }),
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/agents/publicAgent": { publicAgentSelect: { id: true } },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
  });
  const pending = addAgentToBoard(15, "agent-1", 6, null, { project: { findFirst: () => start("project") } });
  await settle();
  assert.deepEqual([...started].sort(), ["crossTeam", "project"]);
  gates.crossTeam.resolve(true);
  gates.project.resolve(null);
  assert.deepEqual(await pending, { ok: false, status: 404, message: "Project not found" });
});
