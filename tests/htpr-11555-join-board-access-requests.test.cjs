const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { fixture, ctx, session, NOW, ID } = require("./htpr-7582-fixtures.cjs");

const agentQuery = {
  relationLoadStrategy: "join",
  where: { id: "agent-1" },
  include: { members: { select: { project: { select: { teamId: true } } } } },
};

function setup() {
  const f = fixture();
  const agentReads = [];
  const auditWrites = [];
  const findAgent = f.db.agent.findUnique;
  const createLog = f.db.logs.create;
  f.db.agent.findUnique = async (query) => {
    agentReads.push(query);
    return findAgent(query);
  };
  f.db.logs.create = async (query) => {
    auditWrites.push(query);
    await createLog(query);
    return { id: auditWrites.length };
  };
  const service = loadModule("src/lib/agents/boardAccessRequests/service.ts", f.stubs);
  return { ...f, service, agentReads, auditWrites };
}

test("creating a request joins board teams for the credential check and the current state", async () => {
  const { service, state, agentReads, auditWrites } = setup();
  const result = await service.createBoardAccessRequest(ctx(), { project_id: 15, reason: "Investigate deployment" }, NOW);
  assert.equal(result.created, true);
  assert.equal(result.request.status, "pending");
  assert.equal(result.request.canApprove, true);
  assert.equal(state.requests.length, 1);
  assert.deepEqual(agentReads, [agentQuery, agentQuery]);
  assert.deepEqual(auditWrites.map(({ select }) => select), [{ id: true }]);
});

test("an owner decision joins board teams once and returns only audit ids", async () => {
  const { service, state, agentReads, auditWrites } = setup();
  await service.createBoardAccessRequest(ctx(), { project_id: 15, reason: "Investigate deployment" }, NOW);
  agentReads.length = 0;
  auditWrites.length = 0;
  const result = await service.decideBoardAccessRequest(session(), ID, "decline", NOW);
  assert.equal(result.request.status, "declined");
  assert.equal(state.requests[0].status, "declined");
  assert.deepEqual(agentReads, [agentQuery]);
  assert.deepEqual(auditWrites.map(({ select }) => select), [{ id: true }, { id: true }]);
});

test("joined board teams still block approval for an agent from another team", async () => {
  const { service, state } = setup();
  state.agent.members = [{ project: { teamId: "team-2" } }];
  const result = await service.createBoardAccessRequest(ctx(), { project_id: 15, reason: "Investigate deployment" }, NOW);
  assert.equal(result.request.canApprove, false);
});

test("a denial audit keeps its full payload and selects only the id", async () => {
  const { service, auditWrites } = setup();
  await service.recordBoardAccessDenial({ userId: 6, agentId: "agent-1", credential: "agent_bearer" }, "create", "rate_limited", undefined, 15);
  assert.equal(auditWrites.length, 1);
  const [{ data, select }] = auditWrites;
  assert.deepEqual(select, { id: true });
  assert.deepEqual({ type: data.type, status: data.status, LoggedById: data.LoggedById }, { type: "Board", status: "Normal", LoggedById: 6 });
  assert.deepEqual(JSON.parse(data.log), {
    event: "agent_board_access_request",
    operation: "create",
    outcome: "denied",
    reason: "rate_limited",
    requestId: null,
    agentId: "agent-1",
    ownerId: 6,
    projectId: 15,
    actorUserId: 6,
    credential: "agent_bearer",
  });
});
