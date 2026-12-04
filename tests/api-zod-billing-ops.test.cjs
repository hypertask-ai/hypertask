const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const post = (handler, body) => handler(new Request("https://app.test/api/route", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
}));

const expect = async (response, status, body) =>
  assert.deepEqual({ status: response.status, body: await response.json() }, { status, body });

const expectAll = async (handler, bodies, status, body) => {
  for (const payload of bodies) await expect(await post(handler, payload), status, body);
};

test("reset-auth answers 200 only for the admin password", async () => {
  process.env.ADMIN_USER_RESET_PW = "s3cret";
  const { POST } = loadModule("src/app/api/admin/reset-auth/route.ts");
  await expect(await post(POST, { password: "s3cret" }), 200, { ok: true });
  await expectAll(POST, [{ password: "nope" }, { password: 42 }, {}, "{", "null"], 401, { ok: false });
});

test("subscription check keeps its 200 and refuses bodies without a team id", async () => {
  const calls = [];
  const { POST } = loadModule("src/app/api/subscription/check/route.ts", {
    "@/lib/subscription": { hasSubscription: async (teamId) => { calls.push(teamId); return { active: true }; } },
  });
  await expect(await post(POST, { teamId: "team-1" }), 200, { success: true, subscriptionStatus: { active: true } });
  await expectAll(POST, [{}, { teamId: "" }, { teamId: 0 }, "{", "[]"], 400, { error: "Team ID is required" });
  assert.deepEqual(calls, ["team-1"]);
});

test("ensure-customer keeps its teamId contract", async () => {
  const team = { id: "team-1", googleAccountId: "account-1", stripe_customer_id: "cus_1", googleAccount: { userId: 6 } };
  const { POST } = loadModule("src/app/api/stripe/ensure-customer/route.ts", {
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 6, accountId: "account-1", email: "owner@example.com" }) },
    "@/lib/prisma": { default: { team: { findFirst: async ({ where }) => (where.id === team.id ? team : null) } } },
    "@/utils/controllers/teams/hasTeamOwnerOrProjectAdminAccess": { default: async () => true },
    "@/lib/subscription": { createCustomerIfNull: async () => "cus_new" },
  });
  await expect(await post(POST, { teamId: "team-1" }), 200, { stripe_customer_id: "cus_1" });
  await expectAll(POST, [{ teamId: 7 }, {}, "{", "null"], 400, { error: "teamId is required" });
});

test("billing portal refuses bad bodies before reading the database", async () => {
  const { POST } = loadModule("src/app/api/stripe/billing-portal/route.ts", {
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 985, accountId: "account-1" }) },
    "@/lib/prisma": { default: { team: { findUnique: async () => assert.fail("team must not be read") } } },
    "@/lib/subscription": { generateCustomerPortalLink: async () => null },
    "@/lib/flags": { isFeatureEnabled: async () => false },
    "@/lib/stripeBillingPortal": { createConfiguredBillingPortalSession: async () => ({ url: null }), getValidatedBillingPortalConfigurationId: async () => "bpc_test" },
  });
  await expectAll(POST, [{ teamId: "team-1", intent: 42 }], 400, { message: "Invalid request" });
  await expectAll(POST, [[], "null", { teamId: 42 }, {}, "{"], 400, { message: "teamId required" });
});

test("settings webhooks reject non-object bodies and out-of-range board ids", async () => {
  class WorkspaceWebhookError extends Error {
    constructor(message, status = 400, field) { super(message); this.status = status; this.field = field; }
  }
  const { POST } = loadModule("src/app/api/settings/webhooks/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6, source: "cli-bearer" }) },
    "@/lib/mcp/webhooks/workspaceManagement": { WorkspaceWebhookError },
  });
  await expect(await post(POST, []), 400, { success: false, error: "Request body must be a JSON object" });
  await expect(await post(POST, { teamId: "team-1", projectId: 2147483648 }), 400, { success: false, error: "Select a valid board", field: "projectId" });
});
