const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));

const subscribedTeam = {
  id: "team-1",
  title: "Team",
  activeSubscriptionPlanId: "sub-1",
  subscriptionPlan: [
    { subscriptionId: "sub-old", subscriptionStatus: "canceled" },
    { subscriptionId: "sub-1", subscriptionStatus: "active" },
  ],
};

function resetTrial(context, { user, teams }) {
  context.mock.method(console, "log", () => {});
  const started = [];
  const teamQueries = [];
  const userQueries = [];
  const writes = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { POST } = loadModule("src/app/api/users/reset-trial/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/constants/constants": { isSubscriptionActive: (status) => status === "active" },
    "@/lib/prisma": {
      default: {
        team: {
          findMany: async (query) => {
            started.push("teams");
            teamQueries.push(query);
            await gate;
            return teams;
          },
        },
        user: {
          findUnique: async (query) => {
            started.push("user");
            userQueries.push(query);
            await gate;
            return user;
          },
          update: async (query) => {
            writes.push({ model: "user", query });
            return { id: query.where.id, ...query.data };
          },
        },
        userSetting: {
          upsert: async (query) => {
            writes.push({ model: "userSetting", query });
            return { userId: query.where.userId, ...query.update };
          },
        },
        $transaction: (operations) => Promise.all(operations),
      },
    },
  });
  const post = (body = {}) => POST(
    new NextRequest("https://example.invalid/api/users/reset-trial", {
      method: "POST",
      body: JSON.stringify({ userId: 7, ...body }),
    }),
  );
  return { post, release, started, teamQueries, userQueries, writes };
}

test("trial reset starts both narrowed reads before either finishes", async (context) => {
  const h = resetTrial(context, { user: { id: 7 }, teams: [] });
  const pending = h.post();
  await flush();
  const startedBeforeRelease = [...h.started].sort();
  h.release();
  const response = await pending;

  assert.equal(response.status, 200);
  assert.deepEqual(startedBeforeRelease, ["teams", "user"]);
  assert.deepEqual(h.teamQueries, [
    {
      relationLoadStrategy: "join",
      where: { OR: [{ googleAccount: { userId: 7 } }, { members: { some: { userId: 7 } } }] },
      select: {
        id: true,
        title: true,
        activeSubscriptionPlanId: true,
        subscriptionPlan: { select: { subscriptionId: true, subscriptionStatus: true } },
      },
    },
  ]);
  assert.deepEqual(h.userQueries, [{ where: { id: 7 }, select: { id: true } }]);
});

test("an active subscription is reported ahead of a missing user", async (context) => {
  const h = resetTrial(context, { user: null, teams: [subscribedTeam] });
  h.release();
  const response = await h.post();

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    success: false,
    error: "Cannot reset trial period: user has active subscription(s)",
    suggestion: "Cancel the subscription(s) first, or use force=true to override",
  });
  assert.deepEqual(h.writes, []);
});

test("a forced reset still rejects a missing user without writing", async (context) => {
  const h = resetTrial(context, { user: null, teams: [subscribedTeam] });
  h.release();
  const response = await h.post({ force: true });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { success: false, error: "User with id 7 not found" });
  assert.deepEqual(h.writes, []);
});

for (const { name, teams, body } of [
  { name: "without an active subscription", teams: [], body: {} },
  { name: "when forced past an active subscription", teams: [subscribedTeam], body: { force: true } },
]) {
  test(`trial reset writes the setting and join date ${name}`, async (context) => {
    const h = resetTrial(context, { user: { id: 7 }, teams });
    h.release();
    const response = await h.post(body);

    assert.equal(response.status, 200);
    assert.deepEqual(h.writes.map(({ model }) => model), ["userSetting", "user"]);
    const [{ query: settingWrite }, { query: userWrite }] = h.writes;
    assert.deepEqual(settingWrite, {
      where: { userId: 7 },
      update: { trialStatus: false },
      create: {
        userId: 7,
        trialStatus: false,
        onboardingTourStatus: false,
        onboardingTutorialStatus: false,
        notification: false,
      },
    });
    assert.deepEqual(userWrite.where, { id: 7 });
    assert.ok(userWrite.data.joinedAt instanceof Date);
    assert.deepEqual(await response.json(), {
      success: true,
      message: "Trial period reset successfully",
      data: { userId: 7, trialStatus: false, joinedAt: userWrite.data.joinedAt.toISOString() },
    });
  });
}
