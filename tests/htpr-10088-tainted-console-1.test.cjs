const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { Linter } = require("eslint");

async function lint(source) {
  const { legacyStackGatesPlugin } = await import("../eslint-local-rules/legacy-stack-gates.mjs");
  return new Linter().verify(source, [{
    plugins: { "legacy-stack": legacyStackGatesPlugin },
    rules: { "legacy-stack/no-tainted-console-format": "error" },
  }], { filename: path.resolve(__dirname, "../src/pages/api/tainted-console-sample.js") });
}

test("sanitized console logging produces no errors", async () => {
  const messages = await lint(`
    const isInTeamAlready = true;
    console.error("[members/share] request failed");
    console.log("Team membership checked", { isInTeamAlready });
  `);
  assert.deepEqual(messages, []);
});

test("dynamic console formats are reported", async () => {
  const messages = await lint(`
    const req = { body: "untrusted %s" };
    console.log(req.body);
    console.error("Request failed: " + req.body);
  `);
  assert.equal(messages.length, 2);
  assert.ok(messages.every(({ ruleId, severity }) =>
    ruleId === "legacy-stack/no-tainted-console-format" && severity === 2));
});
