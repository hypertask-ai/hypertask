const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function guardWithFunding(fundingFor) {
  return loadModule("src/lib/ai/modelFundingGuard.ts", {
    "@/app/api/ai/_lib/modelProvider": { gatewayFundingSourceForApiKey: fundingFor },
  });
}

test("a fallback paid by our own shared gateway key is refused", () => {
  const guard = guardWithFunding((apiKey) => apiKey === "vck_shared_platform_key" ? "shared" : "customer");
  assert.equal(guard.fallbackRunsOnOurOwnGatewayKey("vck_shared_platform_key"), true);
});

test("a team's own key keeps its fallback", () => {
  const guard = guardWithFunding((apiKey) => {
    if (apiKey === "vck_shared_platform_key") return "shared";
    if (apiKey === "vck_managed_team_key") return "managed";
    return "customer";
  });
  assert.equal(guard.fallbackRunsOnOurOwnGatewayKey("vck_managed_team_key"), false);
  assert.equal(guard.fallbackRunsOnOurOwnGatewayKey("sk-team-own-key"), false);
  assert.equal(guard.fallbackRunsOnOurOwnGatewayKey({ kind: "baseten", apiKey: "x", modelKey: "y" }), false);
  assert.equal(guard.fallbackRunsOnOurOwnGatewayKey(undefined), false);
});
