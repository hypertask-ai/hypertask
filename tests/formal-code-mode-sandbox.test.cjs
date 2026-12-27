const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const covered = [
  "src/lib/mcp-server/code-mode.ts",
  "src/lib/mcp-server/code-sandbox.ts",
  "src/lib/mcp-server/code-sandbox-host.ts",
  "src/lib/mcp-server/code-sandbox-worker.ts",
  "verification/formal/checks.json",
  "verification/formal/code-mode-sandbox/CodeModeSandbox.tla",
  "verification/formal/code-mode-sandbox/CodeModeSandbox.cfg",
  "verification/formal/code-mode-sandbox/BugNoRecursionOrDeadlineGuard.cfg",
  "verification/formal/code-mode-sandbox/PlannedQueryMode.cfg",
  "verification/formal/code-mode-sandbox/PlannedCallerCap.cfg",
  "verification/formal/code-mode-sandbox/BugWriteInQuery.cfg",
  "verification/formal/code-mode-sandbox/BugMissingJournal.cfg",
  "verification/formal/code-mode-sandbox/BugUnboundedParallel.cfg",
  "verification/formal/code-mode-sandbox/BugNoCallerCap.cfg",
  ".claude/skills/formal-verification/SKILL.md",
];

test("the Code Mode sandbox model covers the files its record names", () => {
  for (const file of covered) {
    assert.ok(existsSync(path.join(root, file)), `${file} is named in the record and missing`);
  }
});

test("the Code Mode sandbox model holds on the fixed code and raises the disabled-guard replay", () => {
  const checked = spawnSync(
    process.execPath,
    ["scripts/formal-verification/run.mjs", "code-mode-sandbox", "code-mode-sandbox-bug"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(checked.status, 0, `${checked.stdout}\n${checked.stderr}`);
  assert.match(
    checked.stdout,
    /formal-verification: ok code-mode-sandbox matches its record .*NoRecursiveCodeMode holds, CallsWithinCap holds, CallerScopeOnly holds, NoPostDeadlineDispatch holds, LateCallDrop holds, SerializedWrites holds, ReadOnlyScope holds, JournalComplete holds/,
  );
  assert.match(
    checked.stdout,
    /formal-verification: ok code-mode-sandbox-bug matches its record .*NoRecursiveCodeMode violated \(recorded finding\), NoPostDeadlineDispatch violated \(recorded finding\), LateCallDrop violated \(recorded finding\)/,
  );
});

test("the planned query mode and caller cap hold, and removing each guard breaks its property", () => {
  const expected = {
    "code-mode-sandbox-planned-query": ["holds", "ReadOnlyScope", "JournalComplete", "ParallelReadBound", "SerializedWrites", "LateCallDrop", "CallsWithinCap"],
    "code-mode-sandbox-planned-caller-cap": ["holds", "PerCallerConcurrencyBound", "OtherCallerNotStarved"],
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
