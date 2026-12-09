const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const stubs = {
  "@/lib/prisma": { __esModule: true, default: { featureFlag: { findMany: async () => [] }, featureFlagChange: { findMany: async () => [] } } },
  "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
};
const { FEATURE_FLAG_KEYS, listFeatureFlagModes } = loadModule("src/lib/flags.ts", stubs);
const { FEATURE_FLAG_RELEASE_RISKS: risks, RELEASE_RISK_REQUIRED_FROM } = loadModule("src/lib/flags/releaseRisk.ts", stubs);

function missingRiskEntries(definitions, risks) {
  return definitions.filter(flag => flag.shippedOn >= RELEASE_RISK_REQUIRED_FROM && !risks[flag.key]).map(flag => flag.key);
}

test(`every declared flag first shipped from ${RELEASE_RISK_REQUIRED_FROM} has a release-risk entry`, async () => {
  const definitions = await listFeatureFlagModes();
  assert.ok(definitions.length > 0);
  assert.deepEqual(new Set(definitions.map(flag => flag.key)), new Set(FEATURE_FLAG_KEYS));
  assert.deepEqual(missingRiskEntries(definitions, risks), []);
});

test("required-entry check rejects a new flag without metadata, not an older flag", () => {
  const fixtures = [{ key: "old", shippedOn: "2026-10-09" }, { key: "pending", shippedOn: "2026-10-10" }, { key: "new", shippedOn: RELEASE_RISK_REQUIRED_FROM }];
  assert.deepEqual(missingRiskEntries(fixtures, {}), ["new"]);
  assert.deepEqual(missingRiskEntries(fixtures, { new: { risk: "small", reason: "Changes an existing screen." } }), []);
});

test("release-risk metadata uses declared keys, the three labels and plain one-line reasons", async () => {
  const keys = new Set((await listFeatureFlagModes()).map(flag => flag.key));
  for (const [key, entry] of Object.entries(risks)) {
    assert.ok(keys.has(key), `Unknown flag ${key}`);
    assert.ok(["none", "small", "new"].includes(entry.risk), key);
    assert.equal(typeof entry.reason, "string", key);
    assert.ok(entry.reason.trim().length > 0, key);
    assert.doesNotMatch(entry.reason, /[\r\n\u2014]/, key);
  }
});

test("high-risk categories expose the fixed values and human labels", () => {
  const { HIGH_RISK_CATEGORIES, HIGH_RISK_LABELS } = loadModule("src/lib/flags/releaseRisk.ts", stubs);
  assert.deepEqual(HIGH_RISK_CATEGORIES, ["money", "access", "data-deletion", "customer-email"]);
  assert.deepEqual(HIGH_RISK_LABELS, {
    money: "Money", access: "Login and access", "data-deletion": "Data deletion", "customer-email": "Customer emails",
  });
  assert.deepEqual(Object.keys(HIGH_RISK_LABELS), HIGH_RISK_CATEGORIES);
});
