const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const shipSkill = path.join(root, ".claude/skills/ship/SKILL.md");

test("ship guidance stays within the trimmed size budget", () => {
  const contents = fs.readFileSync(shipSkill, "utf8");
  const lines = contents.trimEnd().split("\n").length;
  assert.ok(lines <= 135, `ship SKILL.md has ${lines} lines, budget is 135`);
  assert.ok(Buffer.byteLength(contents) <= 20000, `ship SKILL.md is ${Buffer.byteLength(contents)} bytes`);
});

test("ship guidance keeps every required script and gate reference", () => {
  const contents = fs.readFileSync(shipSkill, "utf8");
  for (const reference of [
    "ship-identity",
    "board-check",
    "ship-claim",
    "ship-gates",
    "ship-check",
    "ship-chores",
    "user-unit-check",
    "ci-wait",
    "ht-flag",
    "blocker-review",
    "open-pr.sh",
    "vcc",
    "verify-hypertask",
  ]) {
    assert.ok(contents.includes(reference), `ship SKILL.md lost ${reference}`);
  }
});
