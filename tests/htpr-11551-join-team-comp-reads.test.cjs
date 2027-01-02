const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const TEAM_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR_ID = 6;
const team = {
  id: TEAM_ID,
  title: "Partner",
  compedUntil: null,
  compedPlan: null,
  activeSubscriptionPlanId: null,
  subscriptionPlan: { subscriptionId: "sub_1", subscriptionStatus: "active", priceId: "price_1" },
};
const teamSelect = {
  id: true,
  title: true,
  compedUntil: true,
  compedPlan: true,
  activeSubscriptionPlanId: true,
  subscriptionPlan: {
    select: { subscriptionId: true, subscriptionStatus: true, priceId: true },
  },
};

function setup() {
  const calls = [];
  const record = (name, respond) => async (query) => {
    calls.push({ name, query });
    return respond(query);
  };
  const tx = {
    $queryRaw: async (strings, id) => {
      calls.push({ name: "tx.lock", query: { sql: strings.join("?"), id } });
      return [{ id }];
    },
    team: {
      findUniqueOrThrow: record("tx.team.findUniqueOrThrow", () => ({ ...team })),
      update: record("tx.team.update", ({ data }) => ({ ...team, ...data })),
    },
    logs: { create: record("tx.logs.create", () => ({ id: 1 })) },
  };
  const db = {
    user: { findMany: record("user.findMany", () => [{ id: 50 }]) },
    team: {
      findUnique: record("team.findUnique", () => ({ ...team })),
      findMany: record("team.findMany", () => [{ ...team }]),
    },
    $transaction: async (run) => run(tx),
  };
  const admin = loadModule("src/lib/teamCompAdmin.ts", {
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
    "@/lib/prisma": { default: db },
    "@/lib/teamComp": { teamCompPlan: () => null },
    "@/app/api/ai/_lib/planGate": { storePlanIdForTeam: () => "Free" },
  });
  return { admin, calls };
}

test("searching teams joins the subscription plan and keeps the filter, order and limit", async () => {
  const { admin, calls } = setup();
  assert.deepEqual(await admin.searchTeamsForComp("part"), [team]);
  assert.deepEqual(calls, [{
    name: "team.findMany",
    query: {
      relationLoadStrategy: "join",
      where: { title: { contains: "part", mode: "insensitive" } },
      select: teamSelect,
      orderBy: [{ title: "asc" }, { id: "asc" }],
      take: 20,
    },
  }]);
});

test("looking up a team by id joins the subscription plan", async () => {
  const { admin, calls } = setup();
  assert.deepEqual(await admin.findTeamForComp({ teamId: TEAM_ID }), team);
  assert.deepEqual(calls, [{
    name: "team.findUnique",
    query: { relationLoadStrategy: "join", where: { id: TEAM_ID }, select: teamSelect },
  }]);
});

test("looking up a team by email joins the subscription plan and keeps the membership filter", async () => {
  const { admin, calls } = setup();
  assert.deepEqual(await admin.findTeamForComp({ email: " Member@Example.test " }), team);
  assert.deepEqual(calls.map(({ name }) => name), ["user.findMany", "team.findMany"]);
  assert.equal(calls[0].query.where.email.equals, "member@example.test");
  assert.deepEqual(calls[1].query, {
    relationLoadStrategy: "join",
    where: {
      OR: [
        { googleAccount: { userId: { in: [50] } } },
        { members: { some: { userId: { in: [50] }, status: "Accepted" } } },
      ],
    },
    select: teamSelect,
    take: 20,
  });
});

test("setting a comp reads only audited fields, joins the update, returns only the audit id and resolves to the updated team", async () => {
  const { admin, calls } = setup();
  const until = new Date("2030-01-01T00:00:00.000Z");
  const updated = await admin.setTeamComp({ id: TEAM_ID }, { plan: "Pro", until }, ACTOR_ID);
  assert.deepEqual(updated, { ...team, compedPlan: "Pro", compedUntil: until });
  assert.deepEqual(calls, [
    { name: "tx.lock", query: { sql: 'SELECT "id" FROM "Team" WHERE "id" = ? FOR UPDATE', id: TEAM_ID } },
    {
      name: "tx.team.findUniqueOrThrow",
      query: { where: { id: TEAM_ID }, select: { id: true, title: true, compedPlan: true, compedUntil: true } },
    },
    {
      name: "tx.team.update",
      query: {
        relationLoadStrategy: "join",
        where: { id: TEAM_ID },
        data: { compedPlan: "Pro", compedUntil: until },
        select: teamSelect,
      },
    },
    {
      name: "tx.logs.create",
      query: {
        data: {
          log: `Team comp changed for team ${TEAM_ID} (Partner): none -> Pro until 2030-01-01T00:00:00.000Z`,
          type: "Team",
          status: "Normal",
          LoggedById: ACTOR_ID,
        },
        select: { id: true },
      },
    },
  ]);
});
