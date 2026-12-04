const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const gate = path.join(root, "scripts/check-assignee-agent-identity.mjs");
const load = () => import(pathToFileURL(gate).href);

const files = (entries) => Object.keys(entries);
const read = (entries) => (file) => entries[file];

test("assignee loops in the live repository keep agent and person ids apart", async () => {
  const { check } = await load();
  assert.deepEqual(check(), []);
});

test("an unguarded loop that takes userId as a person fails with the fix", async () => {
  const { problems } = await load();
  const seeded = {
    "src/lib/leak.ts": "for (const assignee of assignees) {\n  personIds.add(assignee.userId);\n}\n",
  };
  const found = problems(files(seeded), read(seeded));
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /^src\/lib\/leak\.ts reads assignee\.userId as a person inside an assignees loop\. /);
  assert.match(found[0], /`if \(assignee\.agentId\)`/);
});

test("a guarded loop passes the agent owner id to the agents", async () => {
  const { problems } = await load();
  const seeded = {
    "src/lib/guarded.ts": "for (const assignee of assignees) {\n  if (assignee.agentId) agentIds.add(assignee.agentId);\n  else personIds.add(assignee.userId);\n}\n",
  };
  assert.deepEqual(problems(files(seeded), read(seeded)), []);
});
