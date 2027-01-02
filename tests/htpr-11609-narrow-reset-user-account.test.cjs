const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 41;
const OWNER_ID = 42;
const ID_ONLY = { id: true };

function project(row, select) {
  if (!row || !select) return row;
  return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

function setup({ ownerHasGoogleAccount = true, ownerExists = true } = {}) {
  const calls = [];
  const onboarded = [];
  const users = new Map([[USER_ID, { id: USER_ID, email: "reset@example.com", displayName: "Reset" }]]);
  if (ownerExists) users.set(OWNER_ID, { id: OWNER_ID, email: "owner@example.com", displayName: "Owner" });
  const googleAccounts = new Map([[USER_ID, { id: "ga-reset", userId: USER_ID, stripe_customer_id: "cus_reset" }]]);
  if (ownerHasGoogleAccount) {
    googleAccounts.set(OWNER_ID, { id: "ga-owner", userId: OWNER_ID, stripe_customer_id: "cus_owner" });
  }

  const record = (name, result) => async (args) => {
    calls.push({ name, args });
    return project(result(args), args.select);
  };
  const many = (name, count) => record(name, () => ({ count }));

  const tx = {
    user: { update: record("user.update", ({ where }) => users.get(where.id)) },
    project: {
      findMany: async () => [{ id: 7 }],
      updateMany: many("project.updateMany", 1),
    },
    googleCalendarConnection: { updateMany: many("googleCalendarConnection.updateMany", 0) },
    googleAccount: {
      findFirst: record("googleAccount.findFirst", ({ where }) => googleAccounts.get(where.userId) ?? null),
      update: record("googleAccount.update", ({ data }) => ({ ...googleAccounts.get(USER_ID), ...data })),
    },
    team: {
      findMany: async () => [{ id: 5 }],
      updateMany: many("team.updateMany", 1),
      findFirst: async () => null,
    },
    subscriptionPlan: { updateMany: many("subscriptionPlan.updateMany", 1) },
    userSetting: { upsert: record("userSetting.upsert", () => ({ id: "setting", userId: USER_ID })) },
    member: { deleteMany: many("member.deleteMany", 2) },
    member_Team: { deleteMany: many("member_Team.deleteMany", 3) },
    assignees: { deleteMany: many("assignees.deleteMany", 0) },
    follower: { deleteMany: many("follower.deleteMany", 0) },
    task: { updateMany: many("task.updateMany", 4) },
    notification: { updateMany: many("notification.updateMany", 0) },
  };
  const prisma = {
    user: { findUnique: record("user.findUnique", ({ where }) => users.get(where.id) ?? null) },
    subscriptionPlan: { findFirst: async () => null },
    $transaction: async (run) => run(tx),
  };

  const { resetUserAccount } = loadModule("src/utils/controllers/users/resetUserAccount.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/configs/auth.config": {
      default: { onboarding: { skipOnboarding: false, shouldSkipInteractive: false } },
    },
    "@/lib/constants/constants": { companyRoleOptions: ["Role"], companySizeOptions: ["Size"] },
    "@/lib/googleCalendar/connection": { googleCalendarDisconnectData: () => ({ cleanupPending: true }) },
    "@/utils/controllers/users/completeOnboardingStep": {
      CompleteOnboardingFirstStepProvisioning: async (user) => {
        onboarded.push(user);
      },
    },
  });

  return {
    resetUserAccount,
    onboarded,
    fullUser: users.get(USER_ID),
    argsOf: (name) => calls.filter((call) => call.name === name).map((call) => call.args),
  };
}

function assertSelects(harness, name, expected) {
  assert.deepEqual(harness.argsOf(name).map(({ select }) => select), expected, name);
}

function assertSharedReset(harness) {
  assertSelects(harness, "user.update", [ID_ONLY]);
  assertSelects(harness, "userSetting.upsert", [ID_ONLY]);
  assert.deepEqual(harness.onboarded, [harness.fullUser]);
}

test("account deletion reads and writes only ids while onboarding gets the full user", async () => {
  const harness = setup();
  const result = await harness.resetUserAccount(USER_ID);

  assert.deepEqual(result, {
    status: 200,
    json: {
      message: "User reset successfully",
      details: {
        transferredProjects: 1,
        transferredTeams: 0,
        deletedMembers: 2,
        deletedTeamMembers: 3,
        transferredTasks: 0,
      },
    },
  });
  assertSharedReset(harness);
  assertSelects(harness, "user.findUnique", [undefined]);
  assertSelects(harness, "googleAccount.findFirst", [ID_ONLY]);
  assertSelects(harness, "googleAccount.update", []);
});

test("transfer moves teams and plans to the new owner's account using only ids", async () => {
  const harness = setup();
  const result = await harness.resetUserAccount(USER_ID, OWNER_ID);

  assert.equal(result.status, 200);
  assert.deepEqual(result.json.details, {
    transferredProjects: 1,
    transferredTeams: 1,
    deletedMembers: 2,
    deletedTeamMembers: 3,
    transferredTasks: 4,
  });
  assertSharedReset(harness);
  assertSelects(harness, "user.findUnique", [undefined, ID_ONLY]);
  assertSelects(harness, "googleAccount.findFirst", [ID_ONLY, ID_ONLY]);
  assertSelects(harness, "googleAccount.update", []);
  assert.deepEqual(harness.argsOf("team.updateMany"), [
    { where: { googleAccountId: "ga-reset" }, data: { googleAccountId: "ga-owner" } },
  ]);
  assert.deepEqual(harness.argsOf("subscriptionPlan.updateMany"), [
    { where: { ownerId: "ga-reset" }, data: { ownerId: "ga-owner" } },
  ]);
});

test("transfer hands over the account when the new owner has none", async () => {
  const harness = setup({ ownerHasGoogleAccount: false });
  const result = await harness.resetUserAccount(USER_ID, OWNER_ID);

  assert.equal(result.status, 200);
  assert.equal(result.json.details.transferredTeams, 1);
  assertSharedReset(harness);
  assertSelects(harness, "googleAccount.findFirst", [ID_ONLY, ID_ONLY]);
  assert.deepEqual(harness.argsOf("googleAccount.update"), [
    { where: { id: "ga-reset" }, data: { userId: OWNER_ID }, select: ID_ONLY },
  ]);
  assert.deepEqual(harness.argsOf("team.updateMany"), []);
});

test("transfer to a missing owner is refused before any write", async () => {
  const harness = setup({ ownerExists: false });

  assert.deepEqual(await harness.resetUserAccount(USER_ID, OWNER_ID), {
    status: 400,
    json: { message: "One or both users not found" },
  });
  assertSelects(harness, "user.findUnique", [undefined, ID_ONLY]);
  assertSelects(harness, "user.update", []);
  assert.deepEqual(harness.onboarded, []);
});
