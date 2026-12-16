const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-10374-cancel-all-plans";
class SeatBillingLockLostError extends Error {
  constructor() { super("Seat-billing lock ownership was lost"); this.name = "SeatBillingLockLostError"; }
}
const createRes = () => ({
  statusCode: 200, body: undefined, ended: false,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; },
  end() { this.ended = true; return this; },
});
const createReq = ({ method = "POST", body = { stripe_customer_id: "cus_1" }, headers = {} } = {}) => ({ method, body, headers });
const sub = (id, status, priceId, customer = "cus_1") => ({ id, customer, status, items: { data: [{ id: `si_${id}`, price: { id: priceId } }] } });
const planRow = (id, subscriptionId, subscriptionStatus) => ({ id, teamId: "team_1", subscriptionId, subscriptionStatus });

function harness({
  session = { userId: 6 }, flagEnabled = true,
  team: initialTeam = { id: "team_1", stripe_customer_id: "cus_1", ownerUserId: 6, activeSubscriptionPlanId: "sub_pro", activeSubscriptionPlanItemId: "si_pro" },
  plans: initialPlans = [planRow("p1", "sub_pro", "active")],
  pagesByStatus = {}, byId = {}, cancelImpl, lockImpl,
} = {}) {
  let team = initialTeam ? { ...initialTeam } : null;
  let plans = initialPlans.map((plan) => ({ ...plan }));
  const calls = { list: [], retrieve: [], cancel: [], lockTeams: [], assertHeld: 0 };
  const prisma = {
    team: {
      findFirst: async ({ where }) => {
        if (!team || (where.id !== undefined && where.id !== team.id) || (where.stripe_customer_id !== undefined && where.stripe_customer_id !== team.stripe_customer_id) || (where.googleAccount?.userId !== undefined && where.googleAccount.userId !== team.ownerUserId)) return null;
        return { ...team, subscriptionPlan: plans.map((plan) => ({ ...plan })) };
      },
      updateMany: async ({ where, data }) => {
        if (!team || where.id !== team.id || (where.activeSubscriptionPlanId !== undefined && where.activeSubscriptionPlanId !== team.activeSubscriptionPlanId)) return { count: 0 };
        team = { ...team, ...data };
        return { count: 1 };
      },
    },
    subscriptionPlan: {
      updateMany: async ({ where, data }) => {
        let count = 0;
        plans = plans.map((plan) => (plan.subscriptionId === where.subscriptionId ? ((count += 1), { ...plan, ...data }) : plan));
        return { count };
      },
    },
    $transaction: async (callback) => callback(prisma),
  };
  const stripe = {
    subscriptions: {
      list: async (params) => {
        calls.list.push(params);
        const pages = pagesByStatus[params.status] ?? [{ data: [], has_more: false }];
        if (!params.starting_after) return pages[0];
        const index = pages.findIndex((page) => page.data.some((item) => item.id === params.starting_after));
        return pages[index + 1] ?? { data: [], has_more: false };
      },
      retrieve: async (subscriptionId) => {
        calls.retrieve.push(subscriptionId);
        if (byId[subscriptionId]) return byId[subscriptionId];
        throw Object.assign(new Error(`No such subscription: '${subscriptionId}'`), { code: "resource_missing" });
      },
      cancel: async (subscriptionId) => {
        calls.cancel.push(subscriptionId);
        return cancelImpl ? cancelImpl(subscriptionId) : { id: subscriptionId, status: "canceled" };
      },
    },
  };
  const withTeamSeatBillingLock = async (teamId, run) => {
    calls.lockTeams.push(teamId);
    return lockImpl ? lockImpl(teamId, run) : run(() => { calls.assertHeld += 1; }, "locked");
  };
  const handler = loadModule("src/pages/api/stripe/cancelSubscription.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
    "@/lib/flags": { HTPR_10374_CANCEL_ALL_PLANS_FLAG: FLAG, ...stubFlags({ [FLAG]: flagEnabled }) },
    "@/lib/prisma": { default: prisma },
    "@/lib/seatBillingLock": { SeatBillingLockLostError, withTeamSeatBillingLock },
    "@/lib/subscription": { stripe },
  }).default;
  return { handler, calls, team: () => team, plans: () => plans };
}

test("htpr-10374 flag ships as Owner + QA money bugfix", () => {
  const def = loadModule("src/lib/flags/definitions/htpr-10374-cancel-all-plans.ts").default;
  assert.deepEqual([def.key, def.kind, def.defaultMode, def.releaseRisk.highRisk, def.releaseRisk.harmEvidence.harm], [FLAG, "bugfix", "OWNER_AND_QA", "money", "charge"]);
});

test("cancels Pro, BYOK, AI, and seat plans across active, trialing, and past_due", async () => {
  const h = harness({
    plans: [planRow("p1", "sub_pro", "active"), planRow("p2", "sub_byok", "trialing"), planRow("p3", "sub_ai", "past_due")],
    pagesByStatus: {
      active: [{ data: [sub("sub_pro", "active", "price_pro_month"), sub("sub_seat", "active", "price_1TMlqDIhmcH60VccRZGW1xK3")], has_more: false }],
      trialing: [{ data: [sub("sub_byok", "trialing", "price_byok_year")], has_more: false }],
      past_due: [{ data: [sub("sub_ai", "past_due", "price_ai_month")], has_more: false }],
    },
  });
  const res = createRes();
  await h.handler(createReq(), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { message: "Success", canceledSubscriptionIds: ["sub_pro", "sub_seat", "sub_byok", "sub_ai"] });
  assert.deepEqual(h.calls.list.map((p) => [p.customer, p.status, "price" in p]), [["cus_1", "active", false], ["cus_1", "trialing", false], ["cus_1", "past_due", false]]);
  assert.deepEqual(h.calls.cancel, ["sub_pro", "sub_seat", "sub_byok", "sub_ai"]);
  assert.deepEqual(h.calls.lockTeams, ["team_1"]);
  assert.ok(h.calls.assertHeld >= 8);
  assert.equal(h.team().activeSubscriptionPlanId, null);
  assert.equal(h.team().activeSubscriptionPlanItemId, null);
  assert.deepEqual(h.plans().map((p) => p.subscriptionStatus), ["canceled", "canceled", "canceled"]);
});

test("returns 404 when zero cancelable subscriptions exist", async () => {
  const h = harness({
    team: { id: "team_1", stripe_customer_id: "cus_1", ownerUserId: 6, activeSubscriptionPlanId: null, activeSubscriptionPlanItemId: null },
    plans: [planRow("p1", "sub_old", "canceled")],
  });
  const res = createRes();
  await h.handler(createReq(), res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.message, "No active paid plan or trial found to cancel");
  assert.deepEqual(h.calls.cancel, []);
});

test("cancels DB-tracked team subscriptions, skips foreign customers, paginates, and handles already-canceled idempotently", async () => {
  const h = harness({
    team: { id: "team_1", stripe_customer_id: "cus_1", ownerUserId: 6, activeSubscriptionPlanId: "sub_db", activeSubscriptionPlanItemId: "si_db" },
    plans: [planRow("p1", "sub_db", "active"), planRow("p2", "sub_foreign", "active"), planRow("p3", "sub_missing", "trialing")],
    pagesByStatus: {
      active: [{ data: [sub("sub_1", "active", "price_pro_month")], has_more: true }, { data: [sub("sub_2", "active", "price_byok_year")], has_more: false }],
      trialing: [{ data: [sub("sub_1", "trialing", "price_pro_month"), sub("sub_missing", "trialing", "price_byok_month")], has_more: false }],
    },
    byId: { sub_db: sub("sub_db", "past_due", "price_pro_year", "cus_1"), sub_foreign: sub("sub_foreign", "active", "price_pro_month", "cus_other") },
    cancelImpl: async (id) => {
      if (id === "sub_1") throw Object.assign(new Error("This subscription is already canceled."), { type: "StripeInvalidRequestError" });
      if (id === "sub_missing") throw Object.assign(new Error(`No such subscription: '${id}'`), { code: "resource_missing" });
      return { id, status: "canceled" };
    },
  });
  const res = createRes();
  await h.handler(createReq(), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(h.calls.retrieve, ["sub_db", "sub_foreign"]);
  assert.deepEqual(h.calls.cancel, ["sub_1", "sub_2", "sub_missing", "sub_db"]);
  assert.equal(h.team().activeSubscriptionPlanId, null);
});

test("returns 409 on lock loss or contention and 500 without clearing DB on unexpected Stripe errors", async () => {
  const lost = harness({
    pagesByStatus: { active: [{ data: [sub("sub_pro", "active", "price_pro_month")], has_more: false }] },
    lockImpl: async (_teamId, run) => { let n = 0; return run(() => { if ((n += 1) >= 5) throw new SeatBillingLockLostError(); }, "locked"); },
  });
  const lostRes = createRes();
  await lost.handler(createReq(), lostRes);
  assert.deepEqual([lostRes.statusCode, lost.calls.cancel, lost.team().activeSubscriptionPlanId], [409, [], "sub_pro"]);

  const busy = harness({ lockImpl: async () => { throw new Error("Another seat-billing update is still in progress"); } });
  const busyRes = createRes();
  await busy.handler(createReq(), busyRes);
  assert.deepEqual([busyRes.statusCode, busy.calls.list], [409, []]);

  const err = harness({
    pagesByStatus: { active: [{ data: [sub("sub_pro", "active", "price_pro_month")], has_more: false }] },
    cancelImpl: async () => { throw new Error("Stripe API unavailable"); },
  });
  const errRes = createRes();
  await err.handler(createReq(), errRes);
  assert.deepEqual([errRes.statusCode, errRes.ended, err.team().activeSubscriptionPlanId], [500, true, "sub_pro"]);
});

test("enforces auth, ownership, method boundaries, and flag-off legacy behavior", async (t) => {
  for (const [opts, req, expected] of [
    [{ session: null }, createReq(), 401], [{ session: { userId: 999 } }, createReq(), 403],
    [{}, createReq({ body: { stripe_customer_id: "   " } }), 403], [{}, createReq({ method: "GET" }), 405],
  ]) {
    const h = harness(opts);
    const res = createRes();
    await h.handler(req, res);
    assert.deepEqual([res.statusCode, h.calls.lockTeams], [expected, []]);
  }
  const prev = [process.env.NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID, process.env.NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID];
  process.env.NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID = "price_legacy_month";
  process.env.NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID = "price_legacy_year";
  t.after(() => {
    if (prev[0] === undefined) delete process.env.NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID; else process.env.NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID = prev[0];
    if (prev[1] === undefined) delete process.env.NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID; else process.env.NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID = prev[1];
  });
  const legacy = harness({ flagEnabled: false });
  const res = createRes();
  await legacy.handler(createReq(), res);
  assert.deepEqual([res.statusCode, res.body, legacy.calls.lockTeams], [200, { message: "Success" }, []]);
  assert.deepEqual(legacy.calls.list, [{ customer: "cus_1", price: "price_legacy_month", status: "active" }, { customer: "cus_1", price: "price_legacy_year", status: "active" }]);
});
