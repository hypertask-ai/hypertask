const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const gate = path.join(root, "scripts/check-assignee-agent-identity.mjs");
const load = () => import(pathToFileURL(gate).href);

test("assignee identity holds across the sources this branch changes", async () => {
  const { check } = await load();
  assert.deepEqual(check(), []);
});

test("every assignee iteration form fails until it guards the agent owner id", async () => {
  const { violationsIn } = await load();
  const hits = (source) => violationsIn("src/lib/leak.ts", source).length;
  const forms = {
    "for..of": [
      "for (const assignee of assignees) {\n  people.add(assignee.userId);\n}\n",
      "for (const assignee of assignees) {\n  if (assignee.agentId) agentIds.add(assignee.agentId);\n  else people.add(assignee.userId);\n}\n",
    ],
    indexed: [
      "for (var i = 0; i < assignees.length; i++) {\n  people.add(assignees[i].userId);\n}\n",
      "for (var i = 0; i < assignees.length; i++) {\n  if (assignees[i].agentId) agentIds.add(assignees[i].agentId);\n  else people.add(assignees[i].userId);\n}\n",
    ],
    callback: [
      "task.assignees.forEach((assignee) => people.add(assignee.userId));\n",
      "task.assignees.forEach((assignee) => assignee.agentId && agentIds.add(assignee.agentId));\n",
    ],
  };
  for (const [form, [unguarded, guarded]] of Object.entries(forms)) {
    assert.equal(hits(unguarded), 1, `${form} takes a person id from an agent assignee`);
    assert.deepEqual(violationsIn("src/lib/leak.ts", guarded), [], `${form} keeps agent and person ids apart`);
  }
});

test("newViolations passes an unchanged legacy loop and fails a newly added one", async () => {
  const { newViolations } = await load();
  const legacy = "for (const assignee of assignees) {\n  people.add(assignee.userId);\n}\n";
  const added = `${legacy}for (const member of assignees) {\n  others.add(member.userId);\n}\n`;
  assert.deepEqual(newViolations("src/lib/legacy.ts", legacy, legacy), []);
  assert.equal(newViolations("src/lib/legacy.ts", legacy, added).length, 1);
  assert.equal(newViolations("src/lib/legacy.ts", null, legacy).length, 1);
});
