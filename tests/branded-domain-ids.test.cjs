const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const ids = loadModule("src/lib/ids.ts");

const numericParsers = [
  ["UserId", ids.parseUserId],
  ["ProjectId", ids.parseProjectId],
  ["TaskId", ids.parseTaskId],
  ["SectionId", ids.parseSectionId],
  ["CommentId", ids.parseCommentId],
];

const stringParsers = [
  ["TeamId", ids.parseTeamId],
  ["AgentId", ids.parseAgentId],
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

test("string domain ids accept uuids and trim whitespace", () => {
  const uuid = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  for (const [name, parse] of stringParsers) {
    for (const input of [uuid, `  ${uuid}  `]) {
      assert.deepEqual(parse(input), { ok: true, value: uuid }, name);
    }
  }
  assert.equal(ids.teamIdSchema.parse(uuid), uuid);
});

test("string domain ids reject empty, whitespace and non-string input", () => {
  for (const [name, parse] of stringParsers) {
    for (const input of ["", "   ", 0, 42, null, undefined]) {
      const result = parse(input);
      assert.equal(result.ok, false, `${name} accepted ${String(input)}`);
      assert.equal(typeof result.error, "string");
    }
  }
  assert.equal(ids.teamIdSchema.safeParse(42).success, false);
});

test("every domain id parser matches its Prisma id column type", () => {
  const schema = fs.readFileSync(path.join(__dirname, "../src/prisma/schema.prisma"), "utf8");
  const expectations = [
    ...numericParsers.map(([name]) => [name, "Int"]),
    ...stringParsers.map(([name]) => [name, "String"]),
  ];
  for (const [name, expected] of expectations) {
    const model = name.replace(/Id$/, "");
    const body = schema.match(new RegExp(`^model ${model} \\{([\\s\\S]*?)^\\}`, "m"))?.[1] ?? "";
    assert.equal(body.match(/^\s*id\s+(\S+)\s+.*@id\b/m)?.[1], expected, model);
  }
});

test("ok and err build discriminated results", () => {
  const success = ids.ok("value");
  assert.deepEqual(success, { ok: true, value: "value" });

  const failure = ids.err("problem");
  assert.deepEqual(failure, { ok: false, error: "problem" });
});
