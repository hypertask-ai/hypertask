const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");

test("the planned query mode and caller cap hold, and removing each guard breaks its property", () => {
  const expected = {
    "code-mode-sandbox-planned-query": ["holds", "ReadOnlyScope", "JournalComplete", "ParallelReadBound", "SerializedWrites", "LateCallDrop", "CallsWithinCap"],
    "code-mode-sandbox-planned-caller-cap": ["holds", "PerCallerConcurrencyBound", "OtherCallerNotStarved", "SlotsCoverRunning"],
    "code-mode-sandbox-bug-write-in-query": ["violated (recorded finding)", "ReadOnlyScope"],
    "code-mode-sandbox-bug-missing-journal": ["violated (recorded finding)", "JournalComplete"],
    "code-mode-sandbox-bug-unbounded-parallel": ["violated (recorded finding)", "ParallelReadBound", "SerializedWrites"],
    "code-mode-sandbox-bug-no-caller-cap": ["violated (recorded finding)", "PerCallerConcurrencyBound", "OtherCallerNotStarved"],
  };
  const checked = spawnSync(process.execPath, ["scripts/formal-verification/run.mjs", ...Object.keys(expected)], { cwd: root, encoding: "utf8" });
  assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
  const lines = checked.stdout.trim().split("\n");
  for (const [name, [state, ...properties]] of Object.entries(expected)) {
    const line = lines.find((candidate) => candidate.startsWith(`formal-verification: ok ${name} matches its record `));
    assert.ok(line?.endsWith(properties.map((property) => `${property} ${state}`).join(", ")), `${name}\n${checked.stdout}`);
  }
});
