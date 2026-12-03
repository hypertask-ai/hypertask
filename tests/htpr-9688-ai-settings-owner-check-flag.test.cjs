const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("owner check fix ships as an Everyone bugfix", () => {
  const flag = loadModule("src/lib/flags/definitions/htpr-9688-ai-settings-owner-check.ts").default;
  assert.equal(flag.key, "htpr-9688-ai-settings-owner-check");
  assert.equal(flag.kind, "bugfix");
  assert.equal(flag.defaultMode, "EVERYONE");
});
