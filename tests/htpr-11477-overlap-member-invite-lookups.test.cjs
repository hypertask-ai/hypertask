const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-10125-atomic-board-join";
const flush = () => new Promise((resolve) => setImmediate(resolve));

function gate() {
  const started = [];
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const read = (name, value) => async () => {
    started.push(name);
    await opened;
    if (value instanceof Error) throw value;
    return value;
  };
  return { started, open, read };
}

function unexpectedCall() {
  throw new Error("unexpected call");
}

function loadInvite(prisma, { flag = false, mutate = unexpectedCall } = {}) {
  return loadModule("src/utils/controllers/members/invite.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": { HTPR_10125_ATOMIC_BOARD_JOIN_FLAG: FLAG, ...stubFlags({ [FLAG]: flag }) },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: unexpectedCall },
    "@/lib/telemetry/inviteAnalytics": { enqueueMemberJoined: unexpectedCall },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: unexpectedCall },
    "@/lib/syncSeatBilling": { mutateAndSyncSeatBilling: mutate },
    "@/lib/teamMembership": { ensureTeamMembership: unexpectedCall },
    "../logs/createLog": { default: unexpectedCall },
    "./updateTrial": { updateTrial: unexpectedCall },
  }).default;
}

test("membersInvite starts its initial lookups together and keeps response precedence", async () => {
  const failure = new Error("lookup failed");
  const user = { id: 6 };
  const project = { id: 15, ownerId: 7 };
  const cases = [
    { rows: [null, failure, failure, failure], status: 400, json: { message: "User not found" } },
    { rows: [user, null, failure, failure], status: 400, json: { message: "Project not valid" } },
    { rows: [user, { ...project, ownerId: 6 }, failure, failure], status: 400, json: { message: "Cannot invite project owner" } },
    { rows: [user, project, { id: 1 }, failure], status: 101, json: [] },
    { rows: [user, project, null, null], status: 101, json: [] },
    { rows: [user, project, null, failure], key: undefined, status: 101, json: [] },
    { rows: [failure, null, null, null], status: 500, json: { message: "{}" } },
  ];
  for (const { rows, status, json, ...rest } of cases) {
    const { started, open, read } = gate();
    const key = "key" in rest ? rest.key : "invite-1";
    const pending = loadInvite({
      user: { findUnique: read("user", rows[0]) },
      project: { findFirst: read("project", rows[1]) },
      member: { findFirst: read("member", rows[2]) },
      invite: { findFirst: read("invite", rows[3]) },
    })(6, 15, key);
    await flush();
    const startedTogether = [...started];
    open();
    assert.deepEqual(await pending, { status, json });
    assert.deepEqual(startedTogether, ["user", "project", "member", ...(key ? ["invite"] : [])]);
  }
});

test("membersInvite reuses the loaded team and overlaps the flag and atomic join reads", async () => {
  const lapsed = { id: "invite-1", projectId: 15, expired: false, uses: 1, expiresAt: new Date(0) };
  const cases = [
    { member: { id: 1 }, invite: { ...lapsed, expired: true }, kind: "already", status: 101 },
    { member: { id: 1 }, invite: new Error("invite read failed"), kind: "already", status: 101 },
    { member: null, invite: { ...lapsed, expired: true }, kind: "expired", status: 101 },
    { member: null, invite: lapsed, kind: "invalid", status: 403 },
  ];
  for (const { member, invite, kind, status } of cases) {
    const prechecks = gate();
    const joinReads = gate();
    let flagSubject;
    let outcome;
    const team = { id: "team", googleAccount: { userId: 9 }, subscriptionPlan: [] };
    const tx = {
      member: { findFirst: joinReads.read("member", member) },
      invite: { findFirst: joinReads.read("invite", invite), updateMany: unexpectedCall },
    };
    const pending = loadInvite({
      user: { findUnique: async () => ({ id: 6 }) },
      project: { findFirst: async () => ({ id: 15, ownerId: 7, teamId: "team", team }) },
      member: { findFirst: async () => null },
      invite: { findFirst: async () => ({ id: "invite-1", projectId: 15, expired: false }) },
      member_Team: { findFirst: prechecks.read("member_Team", null) },
      team: { findUnique: unexpectedCall },
      $transaction: async (run) => run(tx),
    }, {
      flag: (_key, subject) => {
        flagSubject = subject;
        return prechecks.read("flag", true)();
      },
      mutate: async (_teamId, run) => {
        const mutation = await run(() => {});
        outcome = mutation;
        return { value: mutation.value };
      },
    })(6, 15, "invite-1");
    await flush();
    const startedPrechecks = [...prechecks.started];
    prechecks.open();
    await flush();
    const startedJoinReads = [...joinReads.started];
    joinReads.open();
    assert.equal((await pending).status, status);
    assert.deepEqual(startedPrechecks, ["member_Team", "flag"]);
    assert.equal(flagSubject, 9);
    assert.deepEqual(startedJoinReads, ["member", "invite"]);
    assert.deepEqual(outcome, { value: { kind }, sync: false });
  }
});
