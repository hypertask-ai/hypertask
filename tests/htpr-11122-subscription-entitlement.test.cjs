const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

process.env.STRIPE_SECRET_KEY ??= "sk_test_unused";

const FLAG_KEY = "htpr-11122-past-due-plan-continuity";
const PLAN_GUARDS_KEY = "htpr-9926-plan-state-guards";

const flagStub = (enabled) => ({
  HTPR_11122_PAST_DUE_PLAN_CONTINUITY_FLAG: FLAG_KEY,
  HTPR_9926_PLAN_STATE_GUARDS_FLAG: PLAN_GUARDS_KEY,
  ...stubFlags({ [FLAG_KEY]: enabled, [PLAN_GUARDS_KEY]: true }),
});
const passthrough = async (_teamId, run) => run(() => {});

function seatBilling({ status = "active", flag = false, resolverPrisma }) {
  const { resolveSeatQuantity } = loadModule("src/lib/resolveSeatQuantity.ts", { "@/lib/prisma": { default: resolverPrisma } });
  const billing = loadModule("src/lib/syncSeatBilling.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/subscription": { stripe: {} },
    "@/lib/clearStoredSubscriptionEntitlement": {},
    "@/lib/pendingStripeSubscriptionCancellation": {},
    "@/lib/teamComp": { isTeamComped: () => false },
    "@/lib/resolveSeatQuantity": { resolveSeatQuantity },
    "@/lib/stripeSubscriptionSnapshot": {},
    "@/lib/errors/reportError": {},
    "@/lib/flags": flagStub(flag),
  });
  const updates = [];
  const failures = [];
  const adapter = {
    findTeam: async () => ({
      totalSeats: 9,
      activeSubscriptionPlanId: "sub_1",
      activeSubscriptionPlanItemId: "si_1",
      stripe_customer_id: "cus_1",
      compedUntil: null,
      googleAccount: { userId: 6 },
      subscriptionPlan: [{ id: "plan_1", teamId: "team_1", subscriptionId: "sub_1", subscriptionItemId: "si_1", subscriptionStatus: status, priceId: "price_1", subscriptionObject: null }],
    }),
    resolveQuantity: resolveSeatQuantity,
    retrieveSubscriptionItem: async () => ({ id: "si_1", quantity: 2, priceId: "price_1", subscriptionId: "sub_1" }),
    updateSubscriptionItem: async (itemId, update) => { updates.push({ itemId, ...update }); },
    reportFailure: async (error) => { failures.push(error.message); },
  };
  return {
    updates,
    failures,
    join: () => billing.syncSeatBillingOnJoin("team_1", adapter, passthrough),
    reconcile: () => billing.reconcileSeatBillingForTeam("team_1", adapter, passthrough),
  };
}

const threeSeatPrisma = {
  team: {
    findUnique: async () => ({
      totalSeats: 9,
      googleAccount: { userId: 6 },
      members: [2, 3].map((userId) => ({ userId, user: { email: `member${userId}@example.com` } })),
      projects: [],
    }),
  },
  user: { findUnique: async () => ({ email: "owner@example.com" }) },
};
const databaseDown = async () => { throw new Error("database unavailable"); };

for (const [name, resolverPrisma] of [
  ["team", { ...threeSeatPrisma, team: { findUnique: databaseDown } }],
  ["owner", { ...threeSeatPrisma, user: { findUnique: databaseDown } }],
]) {
  test(`a failed ${name} read never bills the stored seat count`, async () => {
    for (const run of ["join", "reconcile"]) {
      const harness = seatBilling({ resolverPrisma });
      assert.equal(await harness[run](), "Error", run);
      assert.deepEqual(harness.updates, [], run);
      assert.deepEqual(harness.failures, ["database unavailable"], run);
    }
  });
}

test("a healthy read bills the counted seats, not the stored total", async () => {
  const harness = seatBilling({ resolverPrisma: threeSeatPrisma });
  assert.equal(await harness.reconcile(), "RECONCILED");
  assert.deepEqual(harness.updates, [{ itemId: "si_1", quantity: 3, proration_behavior: "always_invoice" }]);
});

test("past-due seat billing follows the flag and unpaid is never billed", async () => {
  for (const [status, flag, result, updateCount] of [
    ["past_due", false, "SKIPPED", 0],
    ["past_due", true, "SEATED", 1],
    ["unpaid", true, "SKIPPED", 0],
  ]) {
    const harness = seatBilling({ status, flag, resolverPrisma: threeSeatPrisma });
    assert.equal(await harness.join(), result, `${status} ${flag}`);
    assert.equal(harness.updates.length, updateCount, `${status} ${flag}`);
  }
});

function planCheck({ flag, statuses }) {
  const { hasSubscription } = loadModule("src/lib/subscription.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/flags": flagStub(flag),
    "@/lib/seatBillingLock": {},
  });
  const writes = [];
  const record = async (args) => { writes.push(args.data); return { count: 1 }; };
  const prisma = {
    team: {
      findFirst: async () => ({ id: "team_1", stripe_customer_id: "cus_1", activeSubscriptionPlanId: "sub_1", googleAccount: { userId: 6 }, subscriptionPlan: [{ id: "plan_1" }] }),
      updateMany: record,
    },
    subscriptionPlan: { updateMany: record },
    $transaction: async (run) => run(prisma),
  };
  const stripe = {
    subscriptions: {
      list: async () => ({
        data: statuses.map(([status, priceId]) => ({ id: `sub_${status}`, status, items: { data: [{ id: `si_${status}`, price: { id: priceId } }] } })),
      }),
    },
  };
  return hasSubscription("team_1", { prisma, stripe, withTeamSeatBillingLock: passthrough }).then((state) => ({ state, writes }));
}

const PRO_MONTH = "price_1TMlqDIhmcH60VccRZGW1xK3";
const UNKNOWN_PRICE = "price_unknown";

test("a plan check keeps a past-due plan with the flag on and expires it with the flag off", async () => {
  const kept = await planCheck({ flag: true, statuses: [["past_due", PRO_MONTH]] });
  assert.equal(kept.state.activeStorePlan, "Pro");
  assert.deepEqual(kept.writes, []);

  const expired = await planCheck({ flag: false, statuses: [["past_due", PRO_MONTH]] });
  assert.equal(expired.state.activeStorePlan, "Free");
  assert.equal(expired.writes[0].subscriptionStatus, "Expired");
});

test("a paid subscription wins over a past-due one listed first", async () => {
  const { state, writes } = await planCheck({ flag: true, statuses: [["past_due", UNKNOWN_PRICE], ["active", PRO_MONTH]] });
  assert.equal(state.activeStorePlan, "Pro");
  assert.deepEqual(writes, []);
});
