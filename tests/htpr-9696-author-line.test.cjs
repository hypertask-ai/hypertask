const assert = require("node:assert/strict");
const test = require("node:test");
const load = () => import("../scripts/pstack-verifier.mjs");

test("both author lines are read, and family/model maps to the family", async () => {
  const { authorGate, authorFamilies } = await load();
  assert.deepEqual(authorGate("Author-Model: deepseek (deepseek-v4.1-flash)").author, ["deepseek"]);
  assert.deepEqual(authorGate("Author model: deepseek/deepseek-v4.1-flash").author, ["deepseek"]);
  assert.deepEqual(authorGate("author model: claude/claude-opus-5").author, ["claude"]);
  assert.deepEqual(authorGate("author-model: codex/gpt-6.1-sol").author, ["codex"]);
  for (const family of ["claude", "deepseek", "grok", "codex", "glm"]) {
    for (const key of ["AUTHOR-MODEL", "aUtHoR mOdEl"]) {
      assert.deepEqual(authorGate(`${key}: ${family.toUpperCase()}`).author, [family]);
    }
  }
  assert.equal(authorGate("Author  model: grok").notes, "author model unknown");
  assert.equal(authorGate("Author model: mystery/whatever").notes, "author model unknown");
  assert.deepEqual(authorGate("Author model: openai/gpt-6.1-sol").author, ["codex"]);
  assert.deepEqual(authorGate("Author model: anthropic/claude-opus-5-5").author, ["claude"]);
  assert.equal(authorGate("Author model: nonsense").notes, "author model unknown");
  assert.deepEqual(authorGate("Author model: claude/claude-opus-5\n\nAuthor-Model: codex").author, ["claude", "codex"]);
  const commit = { author: { login: "hypertask-runners[bot]" }, committer: { login: "hypertask-runners[bot]" }, commit: { message: "Fix the chat\n\nAuthor model: codex/gpt-6.1-sol" } };
  assert.deepEqual(authorFamilies("", [commit], "hypertask-runners[bot]"), ["codex"]);
  assert.deepEqual(authorFamilies("Author model: deepseek/deepseek-v4.1-flash", [commit], "hypertask-runners[bot]"), ["codex", "deepseek"]);
});

