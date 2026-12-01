const assert = require("node:assert/strict");
const test = require("node:test");
const load = () => import("../scripts/pstack-verifier.mjs");
const base = "https://app.hypertask.ai";

for (const [name, actual, expected, matches] of [
  ["default board view", "/project?id=42&view=board", "/project?id=42", true],
  ["multiple router defaults", "/project?id=42&view=table&tab=all", "/project?id=42", true],
  ["exact match", "/project?id=42", "/project?id=42", true],
  ["wrong board id", "/project?id=99&view=board", "/project?id=42", false],
  ["missing board id", "/project?view=board", "/project?id=42", false],
  ["wrong pathname", "/my-tasks?id=42", "/project?id=42", false],
  ["contradicted view", "/project?id=42&view=table", "/project?id=42&view=board", false],
  ["wrong chat deep link", "/chat?session=1", "/agents/chat?session=1", false],
  ["reordered keys", "/project?view=board&id=42", "/project?id=42&view=board", true],
  ["empty required value", "/project?id=42&tab=", "/project?id=42&tab=", true],
  ["missing empty value", "/project?id=42", "/project?id=42&tab=", false],
  ["extra layout", "/project?id=42&layout=compact", "/project?id=42", true],
  ["no required query", "/project?view=board", "/project", true],
  ["equivalent encoded value", "/project?id=%34%32&view=board", "/project?id=42", true],
  ["pathname prefix is not exact", "/project/extra?id=42", "/project?id=42", false],
]) {
  test(`URL matching: ${name}`, async () => {
    const { matchesExpectedUrl } = await load();
    assert.equal(matchesExpectedUrl(`${base}${actual}`, expected), matches);
    assert.equal(matchesExpectedUrl(new URL(actual, base), expected), matches);
  });
}

for (const [actual, expected, matches] of [
  ["id=42&id=42", "id=42", false],
  ["id=42&id=99", "id=42", false],
  ["id=42", "id=42&id=42", false],
  ["id=42&id=42&view=board", "id=42&id=42", true],
  ["id=99&id=42&tab=all", "id=42&id=99", true],
  ["id=42&id=42", "id=42&id=99", false],
  ["id=42&id=99&id=99", "id=42&id=42&id=99", false],
]) {
  test(`URL matching preserves value counts: ${actual} against ${expected}`, async () => {
    const { matchesExpectedUrl } = await load();
    assert.equal(matchesExpectedUrl(`${base}/project?${actual}`, `/project?${expected}`), matches);
  });
}

test("runPlan accepts router defaults but still reports wrong destinations", async () => {
  const { runPlan } = await load();
  for (const [actual, expected, matches] of [
    ["/project?id=42&view=board&tab=all", "/project?id={id}", true],
    ["/project?id=99&view=board", "/project?id={id}", false],
    ["/project?id=42&view=table", "/project?id={id}&view=board", false],
    ["/chat?session=1", "/agents/chat?session=1", false],
  ]) {
    const page = {
      async waitForURL(match, options) {
        assert.equal(options.timeout, 8000);
        if (!match(new URL(actual, base))) throw new Error("timeout");
      },
      async screenshot() {},
    };
    const result = await runPlan({
      page, base, projectId: "42", shotsDir: "/tmp", navigations: [],
      plan: { actions: [{ op: "shot", name: "board" }], expect: [{ path: expected }] },
      settle: async () => ({ settled: true, label: "" }),
    });
    assert.equal(result.expects[0].ok, matches, actual);
    assert.equal(result.expects[0].error, matches ? "" : "url did not match");
  }
});
