const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { fixture, ctx, session, NOW } = require("./htpr-7582-fixtures.cjs");

const SERVICE = "src/lib/agents/boardAccessRequests/service.ts";
const MEMBERSHIP_LOOKUP = {
  where: { id: "agent-1" },
  relationLoadStrategy: "join",
  include: { members: { select: { project: { select: { teamId: true } } } } },
};

function record(model, method) {
  const calls = [];
  const original = model[method];
  model[method] = async (args) => {
    calls.push(args);
    return original(args);
  };
  return calls;
}

function setup() {
  const f = fixture();
  const agentLookups = record(f.db.agent, "findUnique");
  const notificationLists = record(f.db.notification, "findMany");
  const notificationLookups = record(f.db.notification, "findFirst");
  const auditWrites = record(f.db.logs, "create");
  const service = loadModule(SERVICE, f.stubs);
  const create = () => service.createBoardAccessRequest(ctx(), { project_id: 15, reason: "Investigate deployment" }, NOW);
  return { ...f, service, create, agentLookups, notificationLists, notificationLookups, auditWrites };
}

function assertNarrowAudits(writes, count) {
  assert.equal(writes.length, count);
  for (const write of writes) assert.deepEqual(write.select, { id: true });
}

test("creating a request joins both membership lookups and narrows the audit write", async () => {
  const f = setup();
  const result = await f.create();

  assert.equal(result.created, true);
  assert.equal(result.request.status, "pending");
  assert.equal(result.request.canApprove, true);
  assert.deepEqual(f.agentLookups, [MEMBERSHIP_LOOKUP, MEMBERSHIP_LOOKUP]);
  assertNarrowAudits(f.auditWrites, 1);
  const { log, ...columns } = f.auditWrites[0].data;
  assert.deepEqual(columns, { type: "Board", status: "Normal", LoggedById: 6 });
  assert.deepEqual(JSON.parse(log), {
    event: "agent_board_access_request",
    operation: "create",
    outcome: "allowed",
    reason: "created",
    requestId: result.request.id,
    agentId: "agent-1",
    ownerId: 6,
    projectId: 15,
    actorUserId: 6,
    credential: "agent_bearer",
  });
});

test("joined memberships still decide whether the owner can approve", async () => {
  for (const [teamId, canApprove] of [["team-1", true], ["team-2", false]]) {
    const f = setup();
    f.state.agent.members = [{ project: { teamId } }];
    assert.equal((await f.create()).request.canApprove, canApprove);
  }
});

test("the owner list joins requests and returns the same card", async () => {
  const f = setup();
  const { request } = await f.create();
  f.agentLookups.length = 0;
  f.auditWrites.length = 0;

  const cards = await f.service.getOwnerBoardAccessNotifications(session(), "Normal", NOW);

  assert.equal(f.notificationLists.length, 1);
  assert.equal(f.notificationLists[0].relationLoadStrategy, "join");
  assert.deepEqual(f.notificationLists[0].include, { boardAccessRequest: true });
  assert.deepEqual(f.notificationLists[0].orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
  assert.deepEqual(f.agentLookups, [MEMBERSHIP_LOOKUP]);
  assertNarrowAudits(f.auditWrites, 1);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].isDecision, true);
  assert.equal(cards[0].task, null);
  assert.deepEqual(cards[0].boardAccessRequest, {
    ...request,
    agentId: "agent-1",
    agentName: "Grok Bot",
    agentPhotoURL: null,
    projectId: 15,
    boardName: "Software Factory",
    sameTeam: true,
    reason: "Investigate deployment",
  });
});

test("changing a notification joins its request and updates the row", async () => {
  const f = setup();
  await f.create();

  const updated = await f.service.mutateBoardAccessNotification(session(), 1, null, { seen: true });

  assert.equal(f.notificationLookups.length, 1);
  assert.equal(f.notificationLookups[0].relationLoadStrategy, "join");
  assert.deepEqual(f.notificationLookups[0].include, { boardAccessRequest: true });
  assert.equal(updated.id, 1);
  assert.equal(updated.seen, true);
  assert.equal(f.state.notifications[0].seen, true);
});

test("a rotated credential is still refused and audited", async () => {
  const f = setup();
  f.state.agent.mcpTokenJti = "rotated";

  await assert.rejects(f.create(), { status: 401, code: "invalid_agent_credential" });

  assert.equal(f.state.requests.length, 0);
  assertNarrowAudits(f.auditWrites, 1);
  const audit = JSON.parse(f.auditWrites[0].data.log);
  assert.equal(audit.outcome, "denied");
  assert.equal(audit.reason, "invalid_agent_credential");
});

test("agents and other owners still cannot list or change a notification", async () => {
  const f = setup();
  await f.create();
  const agent = session({ agentId: "agent-1" });
  const stranger = session({ userId: 7 });

  assert.deepEqual(await f.service.getOwnerBoardAccessNotifications(agent, "Normal", NOW), []);
  assert.deepEqual(await f.service.getOwnerBoardAccessNotifications(stranger, "Normal", NOW), []);
  await assert.rejects(f.service.mutateBoardAccessNotification(agent, 1, null, { seen: true }), { status: 403, code: "human_owner_required" });
  await assert.rejects(f.service.mutateBoardAccessNotification(stranger, 1, null, { seen: true }), { status: 404, code: "unavailable" });
  assert.equal(f.state.notifications[0].seen, false);
});
