const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const modules = [
  "src/models/model.ts",
  "src/models/TaskActionModels.ts",
];

for (const filename of modules) {
  test(`${filename} loads as a type-only CommonJS module`, () => {
    const exports = load(filename);
    assert.ok(exports);
    assert.equal(typeof exports, "object");
    assert.equal(exports.__esModule, true);
    assert.deepEqual(Object.keys(exports), []);
    assert.deepEqual(load(filename), exports);
  });
}

test("the shared model retains its empty runtime export contract", () => {
  assert.deepEqual(load("src/models/model.ts"), {});
});
