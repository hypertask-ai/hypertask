const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("htpr-10572 stripe request prefix flag ships as Owner + QA money bugfix", () => {
  const definition = loadModule(
    "src/lib/flags/definitions/htpr-10572-stripe-request-id-prefix.ts",
  ).default;
  assert.equal(definition.key, "htpr-10572-stripe-request-id-prefix");
  assert.equal(definition.kind, "bugfix");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.releaseRisk.highRisk, "money");
});
