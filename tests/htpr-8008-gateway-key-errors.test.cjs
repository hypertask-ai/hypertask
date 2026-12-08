const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadModule: load, root } = require("./helpers/loadModule.cjs");
const jiti = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: true });
const usage = jiti(path.join(root, "src/app/api/settings/ai-usage/gatewayUsage.ts"));
let source, statuses, user, allowed;
const { GET } = load("src/app/api/settings/ai-usage/route.ts", {
  "@/app/api/ai/_lib/planAllowancePolicy": { resolveTeamAllowancePolicy: async () => ({ mode: "legacy" }) },
  "@/app/api/ai/_lib/sharedAllowance": { billedCostEnabled: async () => false },
  "next/server": { NextResponse: { json: Response.json } },
  "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async () => ({ source, apiKey: "never-show-this-key" }) },
  "@/lib/auth/serverUser": { getServerCookieUser: async () => user },
  "@/lib/prisma": { __esModule: true, default: {
    team: { findUnique: async () => ({ googleAccount: { userId: 3412 }, googleAccountId: 1 }) },
    aiUsage: { groupBy: async () => [] },
    project: { findMany: async () => [] }, task: { findMany: async () => [] }, agent: { findMany: async () => [] },
  } },
  "@/utils/controllers/teams/hasTeamOwnerOrProjectAdminAccess": { __esModule: true, default: async () => allowed },
  "./gatewayUsage": usage,
  "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async () => "Pro" },
  "@/lib/aiAllowancePolicy": { teamAiAllowanceUsd: () => 5 },
});
const originalFetch = global.fetch;
const originalError = console.error;
test.beforeEach(() => {
  source = "customer"; statuses = [401, 401, 401];
  user = { id: 3412, accountId: 1 }; allowed = true;
  global.fetch = async () => Response.json({ results: [], secret: "never-show-this-key" }, { status: statuses.shift() });
  console.error = () => {};
});
test.afterEach(() => { global.fetch = originalFetch; console.error = originalError; });
const request = () => GET(new Request("https://app.hypertask.ai/api/settings/ai-usage?teamId=byok-team"));

for (const [status, message] of [
  [401, "Your team's AI Gateway key was rejected. Check it in Settings > Bring your own key."],
  [403, "Your team's AI Gateway key cannot read usage reports. Check its permissions with your provider."],
]) {
  test(`customer report ${status} has an actionable message without leaking the key`, async () => {
    statuses = [200, status, 200];
    const response = await request();
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { message: "Could not load AI Gateway usage", usageMessage: message });
  });
}
for (const funding of ["managed", "shared"]) {
  test(`${funding} report refusal never blames a customer key`, async () => {
    source = funding;
    const response = await request();
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.fundingSource, funding);
    assert.doesNotMatch(data.usageMessage, /Bring your own key|key was rejected|permissions with your provider/);
    assert.match(data.usageMessage, /AI usage totals are unavailable because the AI service could not authorize usage reporting/);
  });
}
test("an upstream outage is not labeled as a key rejection", async () => {
  statuses = [503, 503, 503];
  assert.deepEqual(await (await request()).json(), { message: "Could not load AI Gateway usage" });
});
test("successful customer reports still show their own-key usage", async () => {
  statuses = [200, 200, 200];
  const response = await request();
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.configured, true);
  assert.equal(data.fundingSource, "customer");
  assert.equal(data.allowance, null);
  assert.deepEqual(data.models, []);
  assert.match(data.usageMessage, /does not consume Hypertask's included allowance/);
});
test("non-members remain refused before fetching reports", async () => {
  allowed = false;
  const response = await request();
  assert.equal(response.status, 403);
  assert.equal(statuses.length, 3);
});
test("signed-out callers remain unauthorized", async () => {
  user = null;
  assert.equal((await request()).status, 401);
  assert.equal(statuses.length, 3);
});
