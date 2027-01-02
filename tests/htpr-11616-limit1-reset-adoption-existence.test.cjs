const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 41;
const OWNER_ID = 42;
const GUEST_ID = 50;
const ID_ONLY = { id: true };

function loadReset({ liveSubscription = null, remainingTeam = null } = {}) {
  const lookups = [];
  const planTransfers = [];
  let transactions = 0;
  const lookup = (name, row) => async (args) => {
    lookups.push({ name, args });
    return row;
  };
  const updated = async () => ({ count: 1 });
  const tx = {
    user: { update: async () => ({ id: USER_ID }) },
    project: { findMany: async () => [], updateMany: updated },
    googleCalendarConnection: { updateMany: updated },
    googleAccount: { findFirst: async ({ where }) => ({ id: `ga-${where.userId}` }) },
    team: {
      findMany: async () => [{ id: "team" }],
      updateMany: updated,
      findFirst: lookup("team", remainingTeam),
    },
    subscriptionPlan: {
      updateMany: async (args) => {
        planTransfers.push(args);
        return { count: 1 };
      },
    },
    userSetting: { upsert: async () => ({ id: "setting" }) },
    member: { deleteMany: updated },
    member_Team: { deleteMany: updated },
    assignees: { deleteMany: updated },
    follower: { deleteMany: updated },
    task: { updateMany: updated },
    notification: { updateMany: updated },
  };
  const { resetUserAccount } = loadModule("src/utils/controllers/users/resetUserAccount.ts", {
    "@/lib/prisma": {
      default: {
        user: { findUnique: async ({ where }) => ({ id: where.id }) },
        subscriptionPlan: { findFirst: lookup("subscriptionPlan", liveSubscription) },
        $transaction: async (run) => {
          transactions += 1;
          return run(tx);
        },
      },
    },
    "@/lib/configs/auth.config": {
      default: { onboarding: { skipOnboarding: false, shouldSkipInteractive: false } },
    },
    "@/lib/constants/constants": { companyRoleOptions: ["Role"], companySizeOptions: ["Size"] },
    "@/lib/googleCalendar/connection": { googleCalendarDisconnectData: () => ({}) },
    "@/utils/controllers/users/completeOnboardingStep": {
      CompleteOnboardingFirstStepProvisioning: async () => {},
    },
  });
  return { resetUserAccount, lookups, planTransfers, transactionCount: () => transactions };
}

function loadAdoption({ ownedBoard = null, membership = null } = {}) {
  const lookups = [];
  const errors = [];
  let transactions = 0;
  const lookup = (name, row) => async (args) => {
    lookups.push({ name, args });
    return row;
  };
  const table = { updateMany: async () => {}, deleteMany: async () => {}, update: async () => {} };
  const { adoptGuestBoards } = loadModule("src/utils/controllers/demo/adoptGuestBoards.ts", {
    "@prisma/client": { Status: { Normal: "Normal" } },
    "@/lib/auth/session": { verifySession: () => ({ id: GUEST_ID }) },
    "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
    "@/lib/demo/guest": { GUEST_UID_PREFIX: "guest_" },
    "@/lib/telemetry/savedWork": {
      enqueueBoardCreated: async () => "board-key",
      processAnalyticsIntentSoon: () => {},
    },
    "@/lib/prisma": {
      default: {
        user: {
          findUnique: async ({ where }) =>
            where.id === GUEST_ID ? { id: GUEST_ID, uid: "guest_local" } : { accountId: "account" },
        },
        project: { findFirst: lookup("project", ownedBoard), findMany: async () => [{ id: 7 }] },
        member: { findFirst: lookup("member", membership) },
        $transaction: async (run) => {
          transactions += 1;
          return run({
            team: table,
            project: table,
            member: table,
            member_Team: table,
            assignees: table,
            user: table,
          });
        },
      },
    },
  }, { globals: { console: { error: (...args) => errors.push(args) } } });
  return { adoptGuestBoards, lookups, errors, transactionCount: () => transactions };
}

const SUBSCRIPTION_LOOKUP = {
  name: "subscriptionPlan",
  args: {
    where: {
      owner: { userId: USER_ID },
      subscriptionStatus: { notIn: ["Free", "Expired", "canceled", "incomplete_expired"] },
    },
    select: ID_ONLY,
  },
};
const TEAM_LOOKUP = {
  name: "team",
  args: { where: { googleAccountId: `ga-${USER_ID}` }, select: ID_ONLY },
};
const ADOPTION_LOOKUPS = [
  { name: "project", args: { where: { ownerId: OWNER_ID, status: "Normal" }, select: ID_ONLY } },
  { name: "member", args: { where: { userId: OWNER_ID }, select: ID_ONLY } },
];

test("account deletion is refused when one live subscription exists", async () => {
  const h = loadReset({ liveSubscription: { id: "plan" } });
  assert.deepEqual(await h.resetUserAccount(USER_ID), {
    status: 400,
    json: { message: "Cancel your subscription before deleting your account." },
  });
  assert.deepEqual(h.lookups, [SUBSCRIPTION_LOOKUP]);
  assert.equal(h.transactionCount(), 0);
});

test("account deletion proceeds without a live subscription", async () => {
  const h = loadReset();
  assert.equal((await h.resetUserAccount(USER_ID)).status, 200);
  assert.deepEqual(h.lookups, [SUBSCRIPTION_LOOKUP]);
  assert.equal(h.transactionCount(), 1);
});

test("transfer moves plans only when no team remains on the old account", async () => {
  const moved = loadReset();
  assert.equal((await moved.resetUserAccount(USER_ID, OWNER_ID)).status, 200);
  assert.deepEqual(moved.lookups, [TEAM_LOOKUP]);
  assert.deepEqual(moved.planTransfers, [
    { where: { ownerId: `ga-${USER_ID}` }, data: { ownerId: `ga-${OWNER_ID}` } },
  ]);

  const kept = loadReset({ remainingTeam: { id: "late-team" } });
  assert.equal((await kept.resetUserAccount(USER_ID, OWNER_ID)).status, 200);
  assert.deepEqual(kept.lookups, [TEAM_LOOKUP]);
  assert.deepEqual(kept.planTransfers, []);
});

for (const [label, rows, adopted] of [
  ["an owned board", { ownedBoard: { id: 1 } }, 0],
  ["a membership", { membership: { id: 1 } }, 0],
  ["no boards or memberships", {}, 1],
]) {
  test(`guest adoption returns ${adopted} for a target with ${label}`, async () => {
    const h = loadAdoption(rows);
    assert.equal(await h.adoptGuestBoards("guest-session", OWNER_ID), adopted);
    assert.deepEqual(h.lookups, ADOPTION_LOOKUPS);
    assert.equal(h.transactionCount(), adopted);
    assert.deepEqual(h.errors, []);
  });
}
