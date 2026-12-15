const test = require("node:test");
const assert = require("node:assert/strict");
require("tsx/cjs");
const { notStaleFilterHint } = require("../src/lib/staleness.ts");

test("not stale hint uses the board warn days", () => {
  assert.equal(
    notStaleFilterHint(21),
    "No comment and no column move in 21 days hides a card."
  );
  assert.equal(
    notStaleFilterHint(3),
    "No comment and no column move in 3 days hides a card."
  );
});

test("not stale hint falls back to the board default of 7 days", () => {
  assert.equal(
    notStaleFilterHint(),
    "No comment and no column move in 7 days hides a card."
  );
  assert.equal(
    notStaleFilterHint(null),
    "No comment and no column move in 7 days hides a card."
  );
  assert.equal(
    notStaleFilterHint(undefined),
    "No comment and no column move in 7 days hides a card."
  );
});
