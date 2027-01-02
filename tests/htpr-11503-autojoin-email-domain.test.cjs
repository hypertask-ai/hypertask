const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 7;

function team(id, overrides = {}) {
  return {
    id,
    title: `Team ${id}`,
    stripe_customer_id: `customer-${id}`,
    googleAccountId: `account-${id}`,
    googleAccount: { userId: 99 },
    subscriptionPlan: [],
    projects: [],
    ...overrides,
  };
}

function fixture({ teams, acceptedTeamIds = [], joinedProjectIds = [], created = true, lockedStatus = "Accepted" }) {
  const events = [];
  const logs = [];
  const record = (name, respond) => async (args) => {
    events.push([name, args]);
    return respond(args);
  };
  const prisma = {
    team: {
      findMany: record("teams", () => teams),
      update: record("seats", () => ({ title: "Renamed", totalSeats: 4 })),
    },
    member_Team: {
      findMany: record("team-memberships", ({ where }) =>
        acceptedTeamIds.filter((id) => where.teamId.in.includes(id)).map((teamId) => ({ teamId }))),
      findUnique: record("locked-membership", () => ({ status: lockedStatus })),
    },
    member: {
      findMany: record("board-memberships", ({ where }) =>
        joinedProjectIds.filter((id) => where.projectId.in.includes(id)).map((projectId) => ({ projectId }))),
      createMany: record("board-joins", ({ data }) => ({ count: data.length })),
    },
  };
  const autoJoin = loadModule("src/utils/controllers/users/autoJoinByEmailDomain.ts", {
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/emailDomain": { domainOfEmail: (email) => email.split("@")[1] },
    "@/lib/constants/constants": { isSubscriptionActive: (status) => status === "Active" },
    "@/lib/teamMembership": {
      ensureTeamMembership: async ({ teamId }) => {
        events.push(["join-team", teamId]);
        return { created, member: { user: { displayName: "Sam" } } };
      },
    },
    "@/lib/syncSeatBilling": {
      mutateAndSyncSeatBilling: async (teamId, run) => {
        const { sync } = await run(() => events.push(["billing-held", teamId]));
        events.push(["billing-sync", sync]);
      },
    },
    "@/lib/seatBillingLock": {
      withTeamSeatBillingLock: async (teamId, run) => {
        events.push(["lock", teamId]);
        await run(() => events.push(["held", teamId]));
        events.push(["unlock", teamId]);
      },
    },
    "../logs/createLog": { default: (input) => logs.push(input.log) },
  }).default;
  return {
    logs,
    run: () => autoJoin(USER_ID, "sam@example.com"),
    calls: (name) => events.filter(([event]) => event === name).map(([, args]) => args),
    boardLock: () => events.slice(events.findIndex(([event]) => event === "lock")),
  };
}

const lockedMembership = (teamId) => ["locked-membership", {
  where: { userId_teamId: { userId: USER_ID, teamId } },
  select: { status: true },
}];

const boardMemberships = (projectIds) => ["board-memberships", {
  where: { userId: USER_ID, projectId: { in: projectIds }, agentId: null },
  select: { projectId: true },
}];

test("matching teams load with a join and accepted memberships load once for all candidates", async () => {
  const fx = fixture({
    teams: [
      team("no-customer", { stripe_customer_id: null }),
      team("owned", { googleAccount: { userId: USER_ID } }),
      team("accepted"),
      team("first"),
      team("second"),
    ],
    acceptedTeamIds: ["accepted"],
  });

  await fx.run();

  const [teamQuery] = fx.calls("teams");
  assert.equal(teamQuery.relationLoadStrategy, "join");
  assert.deepEqual(teamQuery.where, { allowedEmailDomains: { has: "example.com" } });
  assert.deepEqual(fx.calls("team-memberships"), [{
    where: { userId: USER_ID, teamId: { in: ["accepted", "first", "second"] }, status: "Accepted" },
    select: { teamId: true },
  }]);
  assert.deepEqual(fx.calls("join-team"), ["first", "second"]);
  assert.deepEqual(fx.calls("lock"), ["first", "second"]);
});

test("no membership lookup runs without a candidate team", async () => {
  const fx = fixture({ teams: [team("owned", { googleAccount: { userId: USER_ID } })] });

  await fx.run();

  assert.deepEqual(fx.calls("team-memberships"), []);
  assert.deepEqual(fx.calls("join-team"), []);
});

test("a new member adds one seat and reads back only the logged fields", async () => {
  const fx = fixture({ teams: [team("first")] });

  await fx.run();

  assert.deepEqual(fx.calls("seats"), [{
    where: { id: "first" },
    data: { totalSeats: { increment: 1 } },
    select: { title: true, totalSeats: true },
  }]);
  assert.deepEqual(fx.calls("billing-held"), ["first", "first"]);
  assert.deepEqual(fx.calls("billing-sync"), [true]);
  assert.deepEqual(fx.logs, [
    'Sam auto-joined Team "Team first" via email domain',
    'Team "Renamed" has now 4 active team members',
  ]);
});

test("an existing membership adds no seat and skips the billing sync", async () => {
  const fx = fixture({ teams: [team("first")], created: false });

  await fx.run();

  assert.deepEqual(fx.calls("seats"), []);
  assert.deepEqual(fx.calls("billing-sync"), [false]);
  assert.deepEqual(fx.logs, []);
});

test("only an active plan with a billable item allows a paid team join", async () => {
  const fx = fixture({
    teams: [
      team("lapsed", { subscriptionPlan: [{ subscriptionStatus: "Paused", subscriptionItemId: "item" }] }),
      team("unbilled", { subscriptionPlan: [{ subscriptionStatus: "Active", subscriptionItemId: null }] }),
      team("paid", { subscriptionPlan: [{ subscriptionStatus: "Active", subscriptionItemId: "item" }] }),
    ],
  });

  await fx.run();

  assert.deepEqual(fx.calls("join-team"), ["paid"]);
});

test("missing boards are joined in one write while the lock is held", async () => {
  const fx = fixture({
    teams: [team("first", { projects: [{ id: 1 }, { id: 2 }, { id: 3 }] })],
    joinedProjectIds: [2],
  });

  await fx.run();

  assert.deepEqual(fx.boardLock(), [
    ["lock", "first"],
    ["held", "first"],
    lockedMembership("first"),
    ["held", "first"],
    boardMemberships([1, 2, 3]),
    ["held", "first"],
    ["board-joins", {
      data: [{ userId: USER_ID, projectId: 1 }, { userId: USER_ID, projectId: 3 }],
      skipDuplicates: true,
    }],
    ["held", "first"],
    ["unlock", "first"],
  ]);
});

test("no board write runs when every board is already joined", async () => {
  const fx = fixture({
    teams: [team("first", { projects: [{ id: 1 }, { id: 2 }] })],
    joinedProjectIds: [1, 2],
  });

  await fx.run();

  assert.deepEqual(fx.boardLock(), [
    ["lock", "first"],
    ["held", "first"],
    lockedMembership("first"),
    ["held", "first"],
    boardMemberships([1, 2]),
    ["unlock", "first"],
  ]);
});

for (const [label, options] of [
  ["the team has no boards", { teams: [team("first")] }],
  ["the membership is no longer accepted", {
    teams: [team("first", { projects: [{ id: 1 }] })],
    lockedStatus: "Invited",
  }],
]) test(`board memberships are not read when ${label}`, async () => {
  const fx = fixture(options);

  await fx.run();

  assert.deepEqual(fx.boardLock(), [
    ["lock", "first"],
    ["held", "first"],
    lockedMembership("first"),
    ["held", "first"],
    ["unlock", "first"],
  ]);
});
