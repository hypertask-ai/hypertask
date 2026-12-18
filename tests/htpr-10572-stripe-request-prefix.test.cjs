const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG_KEY = "htpr-10572-stripe-request-id-prefix";

function loadBilling(enabled) {
  return loadModule("src/lib/syncSeatBilling.ts", {
    "@/lib/prisma": { __esModule: true, default: {} },
    "@/lib/subscription": { stripe: {} },
    "@/lib/clearStoredSubscriptionEntitlement": { clearStoredSubscriptionEntitlement: async () => {} },
    "@/lib/pendingStripeSubscriptionCancellation": { completePendingStripeCancellation: async () => false },
    "@/lib/teamComp": { isTeamComped: () => false },
    "@/lib/resolveSeatQuantity": { resolveSeatQuantity: async (_teamId, seats) => seats },
    "@/lib/constants/constants": { isSubscriptionActive: () => true },
    "@/lib/stripeSubscriptionSnapshot": { refreshStripeSubscriptionSnapshotWithLockHeld: async () => null },
    "@/lib/seatBillingLock": {
      createMemorySeatBillingWrites: () => ({
        load: async () => null,
        begin: async () => true,
        clear: async () => {},
      }),
      seatBillingWrites: { load: async () => null, begin: async () => true, clear: async () => {} },
      withTeamSeatBillingLock: async (_teamId, run) => run(() => {}),
      SeatBillingWriteUnsettledError: class extends Error {},
    },
    "@/utils/controllers/stripe/webhook/subscriptionEntitlement": {
      shouldClearTeamSubscriptionEntitlement: () => false,
    },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/flags": {
      HTPR_10572_STRIPE_REQUEST_ID_PREFIX_FLAG: FLAG_KEY,
      ...stubFlags({ [FLAG_KEY]: enabled }),
    },
  });
}

const team = {
  totalSeats: 3,
  activeSubscriptionPlanId: "sub_1",
  activeSubscriptionPlanItemId: "si_P9J8BizWsFrcUF",
  stripe_customer_id: "cus_1",
  compedUntil: null,
  googleAccount: { userId: 6 },
  subscriptionPlan: [
    {
      id: "plan_1",
      teamId: "team_1",
      subscriptionId: "sub_1",
      subscriptionItemId: "si_P9J8BizWsFrcUF",
      subscriptionStatus: "active",
      priceId: "price_1",
      subscriptionObject: null,
    },
  ],
};

const prefixedError = {
  type: "StripeInvalidRequestError",
  rawType: "invalid_request_error",
  message:
    "[req_gvCXfDLlYJPglt] Invalid subscription_item id: si_P9J8BizWsFrcUF",
};
const passthrough = async (_teamId, run) => run(() => {});

function makeAdapter({ list, team: teamFixture = team }) {
  const calls = { repair: [], failures: [] };
  return {
    calls,
    adapter: {
      findTeam: async () => teamFixture,
      resolveQuantity: async (_teamId, seats) => seats,
      retrieveSubscriptionItem: async () => {
        throw prefixedError;
      },
      listSubscriptionItems: list,
      repairSubscriptionItemId: async (...args) => {
        calls.repair.push(args);
        return true;
      },
      updateSubscriptionItem: async () => {
        throw new Error("Unexpected seat update");
      },
      reportFailure: async (error, teamId) => {
        calls.failures.push({ error, teamId });
      },
    },
  };
}

test("flag on skips an orphaned subscription when Stripe prefixes the missing item error", async () => {
  const { reconcileSeatBillingForTeam } = loadBilling(true);
  const { adapter, calls } = makeAdapter({
    list: async () => {
      throw { code: "resource_missing" };
    },
  });

  assert.equal(
    await reconcileSeatBillingForTeam("team_1", adapter, passthrough),
    "SKIPPED",
  );
  assert.equal(calls.failures.length, 0);
});

test("flag on repairs the stored item pointer after a prefixed missing item error", async () => {
  const { reconcileSeatBillingForTeam } = loadBilling(true);
  const { adapter, calls } = makeAdapter({
    list: async () => [
      {
        id: "si_replacement",
        quantity: 3,
        priceId: "price_1",
        subscriptionId: "sub_1",
      },
    ],
  });

  assert.equal(
    await reconcileSeatBillingForTeam("team_1", adapter, passthrough),
    "OK",
  );
  assert.deepEqual(calls.repair, [
    ["team_1", "sub_1", "si_P9J8BizWsFrcUF", "si_P9J8BizWsFrcUF", "si_replacement"],
  ]);
  assert.equal(calls.failures.length, 0);
});

test("flag off keeps the legacy failure for prefixed missing item errors", async () => {
  const { reconcileSeatBillingForTeam } = loadBilling(false);
  const { adapter, calls } = makeAdapter({
    list: async () => [],
  });

  assert.equal(
    await reconcileSeatBillingForTeam("team_1", adapter, passthrough),
    "Error",
  );
  assert.equal(calls.failures.length, 1);
  assert.equal(calls.repair.length, 0);
});

test("flag scope follows the team's billing user rather than the owner id", async () => {
  const seenUserIds = [];
  const { reconcileSeatBillingForTeam } = loadBilling((_key, userId) => {
    seenUserIds.push(userId);
    return userId === 6;
  });
  const owned = makeAdapter({ list: async () => [] });
  assert.equal(
    await reconcileSeatBillingForTeam("team_1", owned.adapter, passthrough),
    "SKIPPED",
  );
  const customer = makeAdapter({
    list: async () => [],
    team: { ...team, googleAccount: { userId: 42 } },
  });
  assert.equal(
    await reconcileSeatBillingForTeam("team_2", customer.adapter, passthrough),
    "Error",
  );
  assert.deepEqual(seenUserIds, [6, 42]);
});
