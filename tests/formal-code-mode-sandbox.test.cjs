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
