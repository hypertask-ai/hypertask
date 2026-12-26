const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const gate = path.join(root, "scripts/check-agent-docs-hygiene.mjs");
const load = () => import(pathToFileURL(gate).href);

const files = (entries) => Object.keys(entries);
const read = (entries) => (file) => entries[file];
const nothing = () => false;

test("the live startup map fits its budget with live links and no retired stubs", async () => {
  const { check } = await load();
  assert.deepEqual(check(), []);
});

test("an oversized map, a broken link and a phantom gate path are reported", async () => {
  const { AGENTS_MAX_BYTES, problems } = await load();
  const seeded = {
    "AGENTS.md": `# Map\n${"x".repeat(AGENTS_MAX_BYTES)}\n[Missing](.claude/reference/gone.md)\n`,
    ".claude/reference/foo.md": "Run `.claude/hooks/preview-guard.sh` before a preview.\n",
  };
  const found = problems(files(seeded), read(seeded), (file) => file === "AGENTS.md");
  assert.equal(found.length, 3, found.join("\n"));
  assert.match(found[0], /^AGENTS\.md is \d+ bytes, over the 3400-byte budget\. /);
  assert.match(found[1], /^AGENTS\.md links to \.claude\/reference\/gone\.md, which does not exist\. /);
  assert.match(found[2], /^\.claude\/reference\/foo\.md names the gate \.claude\/hooks\/preview-guard\.sh, which does not exist\. /);
});

test("a dead backticked repo path is reported once per doc", async () => {
  const { problems } = await load();
  const seeded = {
    ".claude/skills/foo/SKILL.md": "Run `scripts/gone.mjs`, then `scripts/gone.mjs` again, then `tests/gone.test.cjs`.\n",
    "docs/bar.md": "See `docs/deleted-note.md`.\n",
  };
  const found = problems(files(seeded), read(seeded), nothing);
  assert.deepEqual(found, [
    ".claude/skills/foo/SKILL.md cites scripts/gone.mjs, which does not exist. Update the doc or delete the stale section.",
    ".claude/skills/foo/SKILL.md cites tests/gone.test.cjs, which does not exist. Update the doc or delete the stale section.",
    "docs/bar.md cites docs/deleted-note.md, which does not exist. Update the doc or delete the stale section.",
  ]);
});

test("a live backticked repo path, a glob and a placeholder are all accepted", async () => {
  const { problems } = await load();
  const seeded = {
    "docs/live.md": "Read `scripts/kept.mjs`, `docs/stars-*.md`, `tests/<name>.test.cjs`, `config/example.yml`.\n",
  };
  assert.deepEqual(problems(files(seeded), read(seeded), (file) => file === "scripts/kept.mjs"), []);
});

test("archived and CODEOWNERS-owned docs are not citation checked", async () => {
  const { problems } = await load();
  const seeded = {
    "docs/ci.md": "See `docs/gone-one.md`.\n",
    "docs/ci/44-no-comments-in-github-folders.md": "See `docs/gone-two.md`.\n",
    "docs/source-text-audit/report.md": "See `tests/gone-three.test.cjs`.\n",
    ".claude/skills/verify-qa/reference/archive/e2b-fleet.md": "See `scripts/gone-four.sh`.\n",
    ".claude/skills/update-docs/SKILL.md": "See `scripts/gone-five.mjs`.\n",
  };
  assert.deepEqual(problems(files(seeded), read(seeded), nothing), []);
});

test("a restored retired stub is reported", async () => {
  const { problems } = await load();
  const seeded = { ".claude/reference/previews.md": "# Previews\n" };
  assert.match(problems(files(seeded), read(seeded), (file) => file === ".claude/reference/previews.md")[0], /^\.claude\/reference\/previews\.md is retired and must stay deleted\. /);
  const retired = { ".claude/skills/RULE-MAP.md": "# Map\n" };
  assert.match(problems(files(retired), read(retired), (file) => file === ".claude/skills/RULE-MAP.md")[0], /^\.claude\/skills\/RULE-MAP\.md is retired and must stay deleted\. /);
  const dropped = { ".claude/agents/comment-sicko.md": "# Sicko\n" };
  assert.match(problems(files(dropped), read(dropped), (file) => file === ".claude/agents/comment-sicko.md")[0], /^\.claude\/agents\/comment-sicko\.md is retired and must stay deleted\. /);
  const frozen = { "docs/standalone-pages-rollout.md": "# Runbook\n" };
  assert.match(problems(files(frozen), read(frozen), (file) => file === "docs/standalone-pages-rollout.md")[0], /^docs\/standalone-pages-rollout\.md is retired and must stay deleted\. /);
});

test("a root scratch doc is reported and a nested plan is not", async () => {
  const { problems } = await load();
  const seeded = { "MCP_SERVER_PLAN.md": "# Plan\n" };
  assert.match(problems(files(seeded), read(seeded), nothing)[0], /^MCP_SERVER_PLAN\.md is a root scratch doc and must not be added\. /);
  const nested = { "docs/MCP_SERVER_PLAN.md": "# Plan\n" };
  assert.deepEqual(problems(files(nested), read(nested), nothing), []);
});
