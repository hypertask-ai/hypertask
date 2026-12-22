const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, readFileSync, readdirSync } = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
const skillsDir = path.join(root, ".claude/skills");
const canonical = ".claude/skills/verify-hypertask/SKILL.md";
const mapFolder = ".claude/skills/verify-qa/reference/feature-map";

test("verify-hypertask stays the app verification entry point beside verify-mcp-api", () => {
  assert.ok(existsSync(path.join(root, canonical)));
  assert.match(read(canonical), /^---\nname: verify-hypertask\ndescription: .+\n---/);
  for (const retired of ["verify-qa", "verify-design", "verify-on-phone", "verify-visual"]) {
    assert.equal(existsSync(path.join(skillsDir, retired, "SKILL.md")), false, retired);
  }
  const candidates = readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("verify"))
    .filter((entry) => existsSync(path.join(skillsDir, entry.name, "SKILL.md")))
    .map((entry) => entry.name);
  assert.deepEqual(candidates, ["verify-hypertask", "verify-mcp-api"]);
});

test("INDEX, AGENTS and the hygiene gate point at the one skill", () => {
  const rows = read(".claude/skills/INDEX.md").split("\n").filter((line) => /^\| verify-/.test(line));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /^\| verify-hypertask \| .+ \| \.claude\/skills\/verify-hypertask\/SKILL\.md \|$/);
  const agents = read("AGENTS.md");
  assert.match(agents, /\[verify-hypertask\]\(\.claude\/skills\/verify-hypertask\/SKILL\.md\)/);
  assert.doesNotMatch(agents, /verify-qa|verify-design|verify-on-phone|verify-visual/);
  const hygiene = read("scripts/check-agent-docs-hygiene.mjs");
  for (const retired of [".claude/skills/verify-qa/SKILL.md", ".claude/skills/verify-design/SKILL.md"]) {
    assert.ok(hygiene.includes(`"${retired}"`), retired);
  }
  const skill = read(canonical);
  assert.doesNotMatch(skill, /verify-qa\/SKILL\.md|verify-design\/SKILL\.md/);
  assert.ok(skill.includes(`${mapFolder}/INDEX.md`));
});

test("ship-check and feature-map contracts keep the stable asset path", () => {
  const shipCheck = read(".claude/skills/ship/scripts/ship-check");
  assert.ok(shipCheck.includes("Feature map: .claude/skills/verify-qa/reference/feature-map/"));
  assert.ok(shipCheck.includes("Follow .claude/skills/verify-hypertask/SKILL.md first."));
  assert.match(read(".claude/skills/maintain-verification-skill/scripts/feature-map-check.mjs"), /mapPath = '\.claude\/skills\/verify-qa\/reference\/feature-map'/);
  assert.match(read(".github/scripts/feature-map-change-guard.mjs"), /mapFolder = "\.claude\/skills\/verify-qa\/reference\/feature-map"/);
  const evals = spawnSync("bash", [".claude/skills/evals/run-evals.sh"], { cwd: root, encoding: "utf8" });
  assert.equal(evals.status, 0, evals.stdout + evals.stderr);
  const map = spawnSync(process.execPath, [".claude/skills/maintain-verification-skill/scripts/feature-map-check.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(map.status, 0, map.stdout + map.stderr);
  assert.match(map.stdout, /Feature map check: clean/);
});
