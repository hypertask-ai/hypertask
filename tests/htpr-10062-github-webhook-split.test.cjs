const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
test("webhook helpers preserve payload guards, repository normalization and escaping", () => {
  const { isRecord, repositoryParts, escapeHtml } = loadModule("src/app/api/webhooks/github/webhookHelpers.ts", { "@/lib/prisma": {}, "@/lib/realtime/server": {}, "@/utils/controllers/assignees/assign": {} });
  for (const value of [null, undefined, "payload", 42]) assert.equal(isRecord(value), false);
  assert.equal(isRecord({}), true);
  assert.deepEqual(repositoryParts("Owner/Repo"), { owner: "owner", repository: "repo" });
  for (const value of [null, 42, "repo", "/repo", "owner/", "a/b/c"]) assert.equal(repositoryParts(value), null);
  assert.equal(escapeHtml("<&> &amp;"), "&lt;&amp;&gt; &amp;amp;");
});
