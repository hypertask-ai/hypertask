const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-10125-atomic-board-join";
const flush = () => new Promise((resolve) => setImmediate(resolve));
const invite = { id: "invite-1", userId: 7, projectId: 15, expired: false, uses: 1, project: { title: "Board" } };
const created = { id: 99, userId: 6, projectId: 15, user: { displayName: "Joiner" } };
const memberInclude = { user: true, project: { include: { team: true } } };

function harness({ atomic, recheck = null }) {
  const events = [];
  const calls = {};
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const assertHeld = () => { events.push("held"); };
  const record = (name, result, wait) => async (args) => {
    events.push(name);
    calls[name] = args;
    if (wait) await opened;
    return result;
  };
  const team = { id: "team", title: "Team", googleAccount: { userId: 9 }, subscriptionPlan: [] };
  const acceptedTeam = { findFirst: async () => ({ id: "seat" }), findUnique: async () => ({ status: "Accepted" }) };
  const tx = {
    member: { findFirst: async () => null, create: record("create", created) },
    invite: { findFirst: async () => invite, updateMany: async () => ({ count: 1 }) },
    member_Team: acceptedTeam,
    notification: { updateMany: async () => ({ count: 1 }) },
  };
  const prisma = {
    user: { findUnique: async () => ({ email: "joiner@example.test" }) },
    project: {
      findFirst: async () => ({ id: 15, ownerId: 7, title: "Board", teamId: "team", team }),
      findMany: async () => [],
    },
    member: {
      findFirst: (args) => events.includes("invite") ? record("recheck", recheck, true)(args) : Promise.resolve(null),
    },
    invite: { findFirst: async () => invite, update: record("invite", invite) },
    member_Team: acceptedTeam,
    notification: { updateMany: record("notification", { count: 1 }, true) },
    $transaction: async (run) => {
      events.push("transaction");
      return run(tx);
    },
  };
  const membersInvite = loadModule("src/utils/controllers/members/invite.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": { HTPR_10125_ATOMIC_BOARD_JOIN_FLAG: FLAG, ...stubFlags({ [FLAG]: atomic }) },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {} },
    "@/lib/telemetry/inviteAnalytics": { enqueueMemberJoined: async () => "analytics" },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: async (_teamId, run) => run(assertHeld) },
    "@/lib/syncSeatBilling": { mutateAndSyncSeatBilling: async (_teamId, run) => run(assertHeld) },
    "@/lib/teamMembership": { ensureTeamMembership: async () => { throw new Error("unexpected seat"); } },
    "../logs/createLog": { default: () => {} },
    "./updateTrial": { updateTrial: async () => {} },
  }).default;
  return { events, calls, open, accept: () => membersInvite(6, 15, "invite-1") };
}

test("the atomic join creates the member with joined relations", async () => {
  const { calls, accept } = harness({ atomic: true });

  assert.deepEqual(await accept(), { status: 200, json: { member: created, trialStatus: false } });
  assert.equal(calls.create.relationLoadStrategy, "join");
  assert.deepEqual(calls.create.include, memberInclude);
});

test("the fallback join overlaps the notification write with the member recheck", async () => {
  const { events, calls, open, accept } = harness({ atomic: false });
  const pending = accept();
  await flush();
  const startedTogether = events.slice(events.indexOf("invite"));
  open();

  assert.deepEqual(await pending, { status: 200, json: { member: created, trialStatus: true } });
  assert.deepEqual(startedTogether, ["invite", "held", "notification", "recheck"]);
  assert.deepEqual(events.slice(events.indexOf("recheck") + 1, events.indexOf("transaction")), ["held"]);
  assert.deepEqual(calls.notification, {
    where: { notification_invite: { inviteId: "invite-1" } },
    data: { seen: true },
  });
  assert.deepEqual(calls.recheck, {
    where: { projectId: 15, userId: 6, agentId: null },
    select: { id: true },
  });
  assert.equal(calls.create.relationLoadStrategy, "join");
  assert.deepEqual(calls.create.include, memberInclude);
});

test("the fallback join skips member creation when the recheck finds a member", async () => {
  const { events, open, accept } = harness({ atomic: false, recheck: { id: 5 } });
  open();

  assert.deepEqual(await accept(), { status: 200, json: { member: null, trialStatus: false } });
  assert.equal(events.includes("transaction"), false);
});
