const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const ids = loadModule("src/lib/ids.ts");

const numericParsers = [
  ["UserId", ids.parseUserId],
  ["TeamId", ids.parseTeamId],
  ["ProjectId", ids.parseProjectId],
  ["TaskId", ids.parseTaskId],
  ["SectionId", ids.parseSectionId],
  ["CommentId", ids.parseCommentId],
];

test("positive integers parse for every numeric domain id", () => {
  for (const [name, parse] of numericParsers) {
    const result = parse(42);
    assert.deepEqual(result, { ok: true, value: 42 }, name);
  }
});

test("invalid numeric domain ids return errors without throwing", () => {
  const invalid = [0, -1, -42, 1.5, NaN, Infinity, "42", null, undefined];
  for (const [name, parse] of numericParsers) {
    for (const input of invalid) {
      const result = parse(input);
      assert.equal(result.ok, false, `${name} accepted ${String(input)}`);
      assert.equal(typeof result.error, "string");
    }
  }
});

test("agent ids accept non-empty strings and trim whitespace", () => {
  const uuid = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  for (const input of [uuid, `  ${uuid}  `]) {
    assert.deepEqual(ids.parseAgentId(input), { ok: true, value: uuid });
  }
});

test("agent ids reject empty, whitespace and non-string input", () => {
  for (const input of ["", "   ", 42, null, undefined]) {
    const result = ids.parseAgentId(input);
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, "string");
  }
});

test("ok and err build discriminated results", () => {
  const success = ids.ok("value");
  assert.deepEqual(success, { ok: true, value: "value" });

  const failure = ids.err("problem");
  assert.deepEqual(failure, { ok: false, error: "problem" });
});
