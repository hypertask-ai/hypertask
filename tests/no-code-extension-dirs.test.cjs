const assert = require("node:assert/strict");
const test = require("node:test");
const { readdirSync } = require("node:fs");
const path = require("node:path");

const sourceRoot = path.join(__dirname, "..", "src");
const forbiddenSuffixes = [".ts", ".tsx", ".js", ".jsx"];

function directories(directory) {
  const entries = readdirSync(directory, { withFileTypes: true });
  const found = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(directory, entry.name));
  return found.flatMap((child) => [child, ...directories(child)]);
}

test("no folder under src/ is named like a code file", () => {
  const offenders = directories(sourceRoot)
    .filter((directory) => forbiddenSuffixes.some((suffix) => directory.endsWith(suffix)))
    .map((directory) => path.relative(sourceRoot, directory));
  assert.deepEqual(offenders, []);
});
