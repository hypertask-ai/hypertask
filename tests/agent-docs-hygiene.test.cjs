const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const gate = path.join(root, "scripts/check-agent-docs-hygiene.mjs");
const load = () => import(pathToFileURL(gate).href);

const files = (entries) => Object.keys(entries);
const read = (entries) => (file) => entries[file];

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

test("a restored retired stub is reported", async () => {
  const { problems } = await load();
  const seeded = { ".claude/reference/previews.md": "# Previews\n" };
  assert.match(problems(files(seeded), read(seeded), (file) => file === ".claude/reference/previews.md")[0], /^\.claude\/reference\/previews\.md is retired and must stay deleted\. /);
  const retired = { ".claude/skills/RULE-MAP.md": "# Map\n" };
  assert.match(problems(files(retired), read(retired), (file) => file === ".claude/skills/RULE-MAP.md")[0], /^\.claude\/skills\/RULE-MAP\.md is retired and must stay deleted\. /);
});

test("a root scratch doc is reported", async () => {
  const { problems } = await load();
  const seeded = { "MCP_SERVER_PLAN.md": "# Plan\n" };
  assert.match(problems(files(seeded), read(seeded), () => false)[0], /^MCP_SERVER_PLAN\.md is a root scratch doc and must not be added\. /);
});
