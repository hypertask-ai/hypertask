const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("htpr-10317 guest cleanup flag ships as Owner + QA data-deletion bugfix", () => {
  const definition = loadModule(
    "src/lib/flags/definitions/htpr-10317-guest-cleanup-trashed-rows.ts",
  ).default;
  assert.equal(definition.key, "htpr-10317-guest-cleanup-trashed-rows");
  assert.equal(definition.kind, "bugfix");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.releaseRisk.highRisk, "data-deletion");
});
