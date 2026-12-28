const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

process.env.STRIPE_SECRET_KEY ??= "sk_test_trial_portal";

const HTPR_9926_PLAN_STATE_GUARDS_FLAG = "htpr-9926-plan-state-guards";
const VIEWER_ID = 99;
const VICTIM_ID = 42;
const victimParams = {
  teamId: "team_victim",
  teamTitle: "Victim team",
  totalSeats: "50",
  googleAccountId: "account_victim",
  stripe_customer_id: "cus_victim",
};
const teamRow = (id, ownerId, customerId) => ({
  id: `team_${id}`,
  title: `${id} team`,
  totalSeats: 3,
  stripe_customer_id: customerId,
  googleAccountId: `account_${id}`,
  googleAccount: { userId: ownerId },
  activeSubscriptionPlanId: null,
  subscriptionPlan: [],
});
const victimTeam = () => teamRow("victim", VICTIM_ID, "cus_victim");

function matches(team, where) {
  return (where.id === undefined || where.id === team.id) &&
    (where.stripe_customer_id === undefined || where.stripe_customer_id === team.stripe_customer_id) &&
    (where.googleAccount?.userId === undefined || where.googleAccount.userId === team.googleAccount.userId);
}

function harness(teams, checkoutCustomerId = "cus_viewer_personal", { viewerCustomerId = "cus_viewer_personal", stripeDown = false } = {}) {
  const calls = { teamIdsRead: [], customersCreated: [], subscriptionsListed: [], portals: [] };
  const prisma = {
    team: {
      findFirst: async ({ where }) => {
        if (where.id !== undefined) calls.teamIdsRead.push(where.id);
        const team = teams.find((row) => matches(row, where));
        return team ? { ...team } : null;
      },
      updateMany: async ({ where, data }) => {
        const matching = teams.filter((row) => matches(row, where));
        for (const row of matching) Object.assign(row, data);
        return { count: matching.length };
      },
    },
  };
  const stripeClient = {
    customers: {
      create: async ({ metadata }) => {
        calls.customersCreated.push(metadata.teamId);
        return { id: "cus_provisioned" };
      },
      retrieve: async (id) => ({ id }),
    },
    checkout: { sessions: { retrieve: async (id) => ({ id, customer: checkoutCustomerId }) } },
    subscriptions: {
      list: async ({ customer }) => {
        calls.subscriptionsListed.push(customer);
        if (stripeDown) throw new Error("stripe unavailable");
        return { data: [] };
      },
    },
    billingPortal: {
      sessions: {
        create: async ({ customer }) => {
          calls.portals.push(customer);
          return { url: `https://billing.stripe.test/${customer}` };
        },
      },
    },
  };
  class Stripe {
    static createFetchHttpClient() { return {}; }
    constructor() { return stripeClient; }
  }
  const TrialPlan = () => null;
  const Success = () => null;
  const NoTrial = () => null;
  const { default: Page } = loadModule("src/app/trial-plan-confirmation/page.tsx", {
    stripe: { default: Stripe },
    "./TrialPlan": { default: TrialPlan },
    "./SuccessPage": { default: Success },
    "./NoTrial": { default: NoTrial },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": { ...stubFlags({ [HTPR_9926_PLAN_STATE_GUARDS_FLAG]: true }), HTPR_9926_PLAN_STATE_GUARDS_FLAG },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: async () => assert.fail("no plan state may change") },
    "@/lib/auth/serverUser": {
      requireServerCookieUser: async () => ({
        id: VIEWER_ID,
        accountId: "account_viewer",
        email: "viewer@example.test",
        stripe_customer_id: viewerCustomerId,
      }),
    },
  });
  return { calls, TrialPlan, Success, NoTrial, render: (params = {}) => Page({ searchParams: Promise.resolve(params) }) };
}

const untouched = { teamIdsRead: [], customersCreated: [], subscriptionsListed: [], portals: [] };

test("a viewer who owns no team gets no billing portal link from URL values", async () => {
  const page = harness([victimTeam()]);
  const element = await page.render(victimParams);
  assert.equal(element.type, page.NoTrial);
  assert.doesNotMatch(JSON.stringify(element), /billing\.stripe\.test|cus_victim/);
  assert.deepEqual(page.calls, untouched);
});

test("a viewer who owns no team cannot provision a customer for the team in the URL", async () => {
  const teams = [teamRow("victim", VICTIM_ID, null)];
  const page = harness(teams);
  await page.render(victimParams);
  assert.deepEqual(page.calls, untouched);
  assert.equal(teams[0].stripe_customer_id, null);
});

test("an owner who edits the URL still sees only their own team and portal", async () => {
  const page = harness([victimTeam(), teamRow("viewer", VIEWER_ID, "cus_viewer_team")]);
  const element = await page.render(victimParams);
  assert.equal(element.type, page.TrialPlan);
  assert.equal(element.props.manageLink, "https://billing.stripe.test/cus_viewer_team");
  assert.deepEqual(element.props.teamInfo, {
    teamTitle: "viewer team",
    teamId: "team_viewer",
    totalSeats: 3,
    stripe_customer_id: "cus_viewer_team",
    googleAccountId: "account_viewer",
  });
  assert.deepEqual(page.calls, {
    teamIdsRead: ["team_viewer"],
    customersCreated: [],
    subscriptionsListed: ["cus_viewer_team"],
    portals: ["cus_viewer_team"],
  });
});

test("an owner without a billing customer opens the portal for the one just provisioned", async () => {
  const page = harness([teamRow("viewer", VIEWER_ID, null)]);
  const element = await page.render();
  assert.equal(element.type, page.TrialPlan);
  assert.equal(element.props.teamInfo.stripe_customer_id, "cus_provisioned");
  assert.deepEqual(page.calls.customersCreated, ["team_viewer"]);
  assert.deepEqual(page.calls.portals, ["cus_provisioned"]);
});

test("a viewer who cannot start a trial is answered without waiting on Stripe", async () => {
  const teams = [teamRow("viewer", VIEWER_ID, null)];
  const page = harness(teams, undefined, { viewerCustomerId: null });
  const element = await page.render(victimParams);
  assert.equal(element.type, page.NoTrial);
  assert.deepEqual(page.calls, untouched);
  assert.equal(teams[0].stripe_customer_id, null);
});

test("a Stripe failure shows the error text instead of crashing the page", async () => {
  const page = harness([teamRow("viewer", VIEWER_ID, "cus_viewer_team")], undefined, { stripeDown: true });
  const element = await page.render();
  assert.equal(element.props.children, "Something Went Wrong");
  assert.deepEqual(page.calls.portals, []);
});

test("a finished checkout shows success only to the customer who paid", async () => {
  const params = { success: "1", session_id: "cs_test" };
  const payer = harness([]);
  assert.equal((await payer.render(params)).type, payer.Success);
  const stranger = harness([], "cus_victim");
  assert.notEqual((await stranger.render(params)).type, stranger.Success);
});
