const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

process.env.STRIPE_SECRET_KEY ??= "sk_test_has_subscription";

const { HTPR_9926_SUBSCRIPTION_STATE_GUARDS_FLAG } = loadModule("src/lib/flags/definitions/htpr-9926-subscription-state-guards.ts");
let guardEnabled = true;
const { hasSubscription } = loadModule("src/lib/subscription.ts", {
  "@/lib/prisma": { default: {} },
  "@/lib/flags": { HTPR_9926_SUBSCRIPTION_STATE_GUARDS_FLAG, isFeatureEnabled: async (key) => key === HTPR_9926_SUBSCRIPTION_STATE_GUARDS_FLAG && guardEnabled },
  "@/lib/seatBillingLock": { withTeamSeatBillingLock: async () => { throw new Error("default seat-billing lock must not be used in tests"); } },
});

const customDealPrice = "price_1QCKkpIhmcH60Vcc2RqVACTc";
const stripeSubscription = (status, priceId) => ({ id: "sub_live", status, items: { data: [{ id: "si_live", price: { id: priceId } }] } });

function billingHarness({ stripeCustomerId = "cus_1", stripeReads = [[]] } = {}) {
  const events = [];
  const writes = [];
  const listed = [];
  let lockAcquisitions = 0;
  let team = { id: "team_1", stripe_customer_id: stripeCustomerId, activeSubscriptionPlanId: "sub_old", activeSubscriptionPlanItemId: "si_old", googleAccount: { userId: 6 } };
  let plans = [{ id: "plan_1", teamId: "team_1", subscriptionStatus: "active" }];

  const prisma = {
    team: {
      findFirst: async ({ where }) => (where.id === team.id ? { ...team, subscriptionPlan: plans.filter((plan) => plan.subscriptionStatus !== "Expired") } : null),
      updateMany: async (args) => {
        writes.push({ model: "team", ...args });
        if (args.where.id !== team.id || (args.where.stripe_customer_id !== undefined && args.where.stripe_customer_id !== team.stripe_customer_id)) return { count: 0 };
        team = { ...team, ...args.data };
        return { count: 1 };
      },
      update: async (args) => { writes.push({ model: "team", ...args }); team = { ...team, ...args.data }; return team; },
    },
    subscriptionPlan: {
      updateMany: async (args) => {
        writes.push({ model: "subscriptionPlan", ...args });
        const matching = plans.filter((plan) => plan.teamId === args.where.teamId && plan.subscriptionStatus !== args.where.subscriptionStatus?.not);
        plans = plans.map((plan) => (matching.includes(plan) ? { ...plan, ...args.data } : plan));
        return { count: matching.length };
      },
    },
    $transaction: async (callback) => { events.push("transaction started"); const result = await callback(prisma); events.push("transaction committed"); return result; },
  };
  const stripe = { subscriptions: { list: async (params) => { listed.push(params); return { data: stripeReads[Math.min(listed.length, stripeReads.length) - 1] }; } } };
  const withTeamSeatBillingLock = async (teamId, run) => {
    assert.equal(teamId, "team_1");
    lockAcquisitions += 1;
    events.push("lock acquired");
    try { return await run(() => {}); } finally { events.push("lock released"); }
  };

  return { deps: { prisma, stripe, withTeamSeatBillingLock }, events, writes, listed, lockAcquisitions: () => lockAcquisitions, team: () => team, plans: () => plans };
}

const freeState = { monthly: false, yearly: false, activeStorePlan: "Free", activeBillingInterval: null };

test("a team without a Stripe customer is Free without touching Stripe or the database", async () => {
  const harness = billingHarness({ stripeCustomerId: null });
  assert.deepEqual(await hasSubscription("team_1", harness.deps), freeState);
  assert.deepEqual(harness.listed, []);
  assert.deepEqual(harness.writes, []);
  assert.equal(harness.lockAcquisitions(), 0);
});

test("an active custom-price subscription keeps the team paid", async () => {
  const harness = billingHarness({ stripeReads: [[stripeSubscription("active", customDealPrice)]] });
  assert.deepEqual(await hasSubscription("team_1", harness.deps), { monthly: false, yearly: false, activeStorePlan: "Pro", activeBillingInterval: "month" });
  assert.deepEqual(harness.listed, [{ customer: "cus_1", status: "all" }]);
  assert.deepEqual(harness.writes, []);
  assert.equal(harness.lockAcquisitions(), 0);
  assert.equal(harness.team().activeSubscriptionPlanId, "sub_old");
  assert.equal(harness.plans()[0].subscriptionStatus, "active");
});

test("a team with no live Stripe subscription expires atomically under the billing lock", async () => {
  const harness = billingHarness({ stripeReads: [[stripeSubscription("canceled", "price_live")]] });
  assert.deepEqual(await hasSubscription("team_1", harness.deps), freeState);
  harness.events.push("hasSubscription resolved");
  assert.deepEqual(harness.events, ["lock acquired", "transaction started", "transaction committed", "lock released", "hasSubscription resolved"]);
  assert.equal(harness.lockAcquisitions(), 1);
  assert.equal(harness.listed.length, 2);
  assert.equal(harness.team().activeSubscriptionPlanId, null);
  assert.equal(harness.team().activeSubscriptionPlanItemId, null);
  assert.deepEqual(harness.plans().map((plan) => plan.subscriptionStatus), ["Expired"]);
});

test("a checkout that lands before the lock is acquired is never expired", async () => {
  const harness = billingHarness({ stripeReads: [[], [stripeSubscription("active", customDealPrice)]] });
  assert.deepEqual(await hasSubscription("team_1", harness.deps), { monthly: false, yearly: false, activeStorePlan: "Pro", activeBillingInterval: "month" });
  assert.equal(harness.lockAcquisitions(), 1);
  assert.equal(harness.listed.length, 2);
  assert.deepEqual(harness.events, ["lock acquired", "lock released"]);
  assert.deepEqual(harness.writes, []);
  assert.equal(harness.team().activeSubscriptionPlanId, "sub_old");
  assert.equal(harness.plans()[0].subscriptionStatus, "active");
});

test("with the guards flag Off an active custom-price plan follows unlocked legacy expiration", async () => {
  guardEnabled = false;
  const harness = billingHarness({ stripeReads: [[stripeSubscription("active", customDealPrice)]] });
  const state = await hasSubscription("team_1", harness.deps);
  guardEnabled = true;
  assert.deepEqual(state, freeState);
  assert.equal(harness.lockAcquisitions(), 0);
  assert.deepEqual(harness.events, []);
  assert.deepEqual(harness.writes.map((write) => write.model), ["subscriptionPlan", "team"]);
  assert.equal(harness.team().activeSubscriptionPlanId, null);
  assert.deepEqual(harness.plans().map((plan) => plan.subscriptionStatus), ["Expired"]);
});
