const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const accepted = async () => ({ status: "Accepted" });
const fail = (message) => async () => { throw new Error(message); };
const settle = async () => { for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve)); };

function gate() {
  const started = [];
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const wait = (name, value) => async () => { started.push(name); await opened; return value; };
  return { open, started, wait };
}

function harness({ paid, ownerId = 7, membership = accepted, boardMember = async () => null, seatUpdate, enqueue } = {}) {
  const calls = { created: [], errors: [], logs: [], processed: [], seatUpdates: [], syncs: [] };
  const tx = {
    member_Team: { findUnique: membership },
    member: {
      findFirst: boardMember,
      create: async ({ data }) => { calls.created.push(data); return { id: 90 }; },
    },
    team: { update: async (args) => {
      calls.seatUpdates.push(args);
      return seatUpdate ? seatUpdate() : { title: "Crew", totalSeats: 4 };
    } },
  };
  const team = { id: "team", title: "Crew", googleAccount: { userId: ownerId }, members: paid || ownerId === 8 ? [] : [{ id: 3 }] };
  if (paid) team.stripe_customer_id = "cus_stored";
  const { addExistingUserToProject } = loadModule("src/utils/controllers/members/addExistingUserToProject.ts", {
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ id: 8, displayName: "B", email: null }) },
      project: { findFirst: async () => ({ id: 15, ownerId: 7, teamId: "team", team }) },
      member: { findFirst: async () => null },
      $transaction: (run) => run(tx),
    } },
    "@/lib/mcp/agents/delegatedAccess": { AgentBoardInviteScopeError: class extends Error {}, assertAgentBoardInviteScope: async () => {} },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: (key) => calls.processed.push(key) },
    "@/lib/telemetry/inviteAnalytics": { enqueueMemberJoined: enqueue ?? (async () => "joined:90") },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: (_teamId, run) => run(() => {}) },
    "@/lib/syncSeatBilling": { mutateAndSyncSeatBilling: async (_teamId, run) => {
      const result = await run(() => {});
      calls.syncs.push(result.sync);
      return result;
    } },
    "@/lib/teamMembership": { ensureTeamMembership: async () => ({ created: true, member: { user: { displayName: "B" } } }) },
    "@/utils/controllers/logs/createLog": { default: ({ log }) => calls.logs.push(log) },
    "@/utils/controllers/members/updateTrial": { updateTrial: async () => {} },
  }, { globals: { console: { ...console, error: (_label, error) => calls.errors.push(error.message) } } });
  return { add: () => addExistingUserToProject(15, 8, 7), calls };
}

async function staysPendingUntilOpen(result, { open }) {
  let finished = false;
  const observed = result.then((value) => ({ value }), (error) => ({ error })).finally(() => { finished = true; });
  await settle();
  assert.equal(finished, false);
  open();
  return observed;
}

test("a paid seat join overlaps its checks and then its seat and analytics writes", async () => {
  const reads = gate();
  const writes = gate();
  const { add, calls } = harness({
    paid: true,
    membership: reads.wait("membership", { status: "Accepted" }),
    boardMember: reads.wait("boardMember", null),
    seatUpdate: writes.wait("seatUpdate", { title: "Crew", totalSeats: 4 }),
    enqueue: writes.wait("enqueue", "joined:90"),
  });
  const result = add();
  await settle();
  assert.deepEqual(reads.started.sort(), ["boardMember", "membership"]);
  assert.deepEqual(calls.created, []);
  reads.open();
  await settle();
  assert.deepEqual(writes.started.sort(), ["enqueue", "seatUpdate"]);
  writes.open();
  assert.deepEqual(await result, { ok: true, outcome: "added", member: { id: 90, userId: 8, displayName: "B", email: null } });
  assert.deepEqual(calls.seatUpdates, [{ where: { id: "team" }, data: { totalSeats: { increment: 1 } } }]);
  assert.deepEqual(calls.logs, ['B joined Team "Crew"', 'Team "Crew" has now 4 active team members ']);
  assert.deepEqual([calls.processed, calls.syncs], [["joined:90"], [true]]);

  const pending = harness({ paid: true, membership: async () => ({ status: "Pending" }), boardMember: async () => ({ id: 44 }) });
  assert.equal((await pending.add()).status, 400);
  assert.deepEqual([pending.calls.errors, pending.calls.created], [["team_membership_not_accepted"], []]);

  const sibling = gate();
  const broken = harness({ paid: true, seatUpdate: fail("seat down"), enqueue: sibling.wait("enqueue", "joined:90") });
  assert.equal((await staysPendingUntilOpen(broken.add(), sibling)).value.status, 400);
  assert.deepEqual([broken.calls.errors, broken.calls.logs, broken.calls.processed, broken.calls.syncs], [["seat down"], [], [], [false]]);
});

test("a join without a new seat overlaps its checks, drains them on failure and leaves seats unchanged", async () => {
  const reads = gate();
  const joined = harness({ membership: reads.wait("membership", { status: "Accepted" }), boardMember: reads.wait("boardMember", null) });
  const result = joined.add();
  await settle();
  assert.deepEqual(reads.started.sort(), ["boardMember", "membership"]);
  reads.open();
  assert.equal((await result).outcome, "added");
  assert.deepEqual([joined.calls.seatUpdates, joined.calls.processed], [[], ["joined:90"]]);

  const sibling = gate();
  const broken = harness({ membership: fail("membership down"), boardMember: sibling.wait("boardMember", { id: 44 }) });
  assert.equal((await staysPendingUntilOpen(broken.add(), sibling)).error.message, "membership down");
  assert.deepEqual(broken.calls.created, []);

  const outsider = harness({ membership: async () => null, boardMember: async () => ({ id: 44 }) });
  assert.equal((await outsider.add()).status, 400);
  const owner = harness({ ownerId: 8, membership: async () => null });
  assert.equal((await owner.add()).outcome, "added");
});
