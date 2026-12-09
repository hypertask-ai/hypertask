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

test("sanitized console calls produce no errors", async () => {
  const messages = await lint(`
    console.error("[teams/byokKeys] request failed");
    console.log("Summary tasks loaded", { taskCount: 4 });
  `);
  assert.deepEqual(messages, []);
});

test("tainted console calls are reported", async () => {
  const messages = await lint(`
    const req = { body: "untrusted %s" };
    console.log(req.body);
    console.error("Request failed: " + req.body);
    console.error(\`Save failed for provider=\${req.body}\`);
  `);
  assert.equal(messages.length, 3);
  assert.ok(messages.every(({ ruleId, severity }) =>
    ruleId === "legacy-stack/no-tainted-console-format" && severity === 2));
});
