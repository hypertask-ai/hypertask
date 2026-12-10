const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { PROMPTS } = load("src/lib/ai/prompts/definitions.ts");
const { renderPrompt } = load("src/lib/ai/prompts/registry.ts");

const cases = [
  [10, 3, "Keep all links from the input intact."],
  [11, 3, "You are ONLY rewriting the selected content."],
  [12, 3, "Output only the draft HTML."],
  [13, 1, "light copy-editing only"],
  [14, 2, "NEVER invent facts"],
  [15, 1, "Format all responses in semantic HTML."],
  [16, 2, "LINK REFERENCING FOR OPENAI MODELS ONLY"],
  [17, 5, "TASK PRIORITY RELEVANCE"],
  [18, 3, "CURRENT TASK CONTEXT"],
  [19, 2, "<UPLOADED_DOCUMENTS>"],
];

for (const [number, partCount, expected] of cases) {
  test(`editor prompt ${number} remains available through definitions`, () => {
    const id = `editor-ai-prompts-context-${number}`;
    const prompt = PROMPTS[id];
    assert.equal(prompt.id, id);
    assert.equal(prompt.version, "1");
    assert.equal(prompt.parts.length, partCount);
    assert.ok(prompt.parts.every((part) => typeof part === "string"));
    assert.ok(prompt.parts.join("").includes(expected));
    const values = Array.from({ length: partCount - 1 }, (_, i) => `VALUE_${i}`);
    const rendered = renderPrompt(id, ...values);
    assert.ok(rendered.includes(expected));
    for (const value of values) assert.ok(rendered.includes(value));
  });
}
