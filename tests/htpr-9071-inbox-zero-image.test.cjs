const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const gateFile = "src/lib/inboxSplitTabs.ts";

function load(file) {
  assert.ok(fs.existsSync(path.join(root, file)), `${file} is missing on this commit`);
  return loadModule(file);
}

function gate(overrides) {
  const { hidesInboxZeroSplitTabs } = load(gateFile);
  return hidesInboxZeroSplitTabs({
    enabled: true,
    isInboxZero: true,
    splitLengths: [0, 0],
    unsavedCommentDrafts: 0,
    ...overrides,
  });
}

test("a fully empty inbox drops the split tabs", () => {
  assert.equal(gate({}), true);
  assert.equal(gate({ splitLengths: [0] }), true);
  assert.equal(gate({ splitLengths: [0, 0, 0, 0] }), true);
});

test("tabs stay when a split still has something, a draft remains, or the inbox is not empty", () => {
  assert.equal(gate({ splitLengths: [0, 2] }), false);
  assert.equal(gate({ unsavedCommentDrafts: 1 }), false);
  assert.equal(gate({ isInboxZero: false }), false);
  assert.equal(gate({ splitLengths: [4, 0] }), false);
});

test("tabs stay before the split lengths are known", () => {
  assert.equal(gate({ splitLengths: [] }), false);
});
