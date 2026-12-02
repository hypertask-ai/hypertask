const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const yaml = require("js-yaml");

const workflows = ".github/workflows";
const read = name => yaml.load(readFileSync(`${workflows}/${name}`, "utf8"));

test("the UX signoff gate runs only on manual dispatch", () => {
  const gate = read("ux-signoff-gate.yml");

  assert.deepEqual(Object.keys(gate.on), ["workflow_dispatch"]);
});

test("the UX signoff gate keeps its own concurrency group", () => {
  const gate = read("ux-signoff-gate.yml");

  assert.equal(gate.concurrency.group, "ux-signoff-gate-${{ github.ref }}");
  assert.equal(gate.concurrency.queue, undefined);
  assert.equal(gate.concurrency["cancel-in-progress"], true);
});
