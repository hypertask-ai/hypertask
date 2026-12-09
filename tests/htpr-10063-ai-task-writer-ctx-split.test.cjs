const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { buildTaskWriterContext, buildConversationPrompt } = loadModule(
  "src/lib/contexts/TaskDetail/aiTaskWriterHelpers.ts",
);

test("project context preserves mode gating and exact property menus", () => {
  const options = { aiMode: "WriteWithAI", additionalContext: "Extra", projectLabels: [{ id: 7, value: "Bug" }] };
  assert.equal(buildTaskWriterContext({ aiMode: "WriteWithAI" }), undefined);
  assert.equal(buildTaskWriterContext(options), "Extra");
  const context = buildTaskWriterContext({ ...options, aiMode: "AiTaskWriter", projectSections: [{ id: 9 }], projectAssignees: [{ id: "agent-1" }] });
  assert.ok(context.startsWith("Output format:"));
  assert.ok(context.includes('[{id: "7", value: "Bug"}]'));
  assert.ok(context.includes('[{id: 9, section_title: ""}]'));
  assert.ok(context.includes('[{"id":"agent-1","displayName":""}]'));
  assert.ok(context.endsWith("\n\nExtra"));
});

test("conversation prompt keeps recent exchanges and the selected response", () => {
  const history = [1, 2, 3, 4].map((n) => ({ userPrompt: `prompt-${n}`, aiResponse: `reply-${n}`, attachments: n === 2 ? [{}] : [] }));
  assert.equal(buildConversationPrompt("New", [], -1, "Live", []), "New");
  const prompt = buildConversationPrompt("New", history, 0, "Live", [{}, {}]);
  assert.ok(!prompt.includes("User Input: prompt-1"));
  assert.ok(prompt.includes("User Input: prompt-2\n[1 image(s) attached]"));
  assert.ok(prompt.includes("[Exchange 4]"));
  assert.ok(prompt.includes("CURRENT ACTIVE RESPONSE [Exchange 1]:\n        reply-1"));
  assert.ok(prompt.endsWith("NEW USER REQUEST [Exchange 5]:\n        New\n[2 image(s) attached]"));
  assert.ok(buildConversationPrompt("New", history, -1, "Live", []).includes("CURRENT ACTIVE RESPONSE [Exchange 4]:\n        Live"));
});
