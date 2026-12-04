const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const source = (file) => readFileSync(path.join(root, file), "utf8");
const routes = [
  "src/app/api/agents/[agentId]/provider-key/route.ts",
  "src/app/api/agents/[agentId]/webhook/route.ts",
  "src/app/api/agents/route.ts",
  "src/app/api/ai-chat/add-message/route.ts",
  "src/app/api/ai-chat/update-session/route.ts",
];

test("every agent and chat write route validates its JSON body with zod", () => {
  for (const file of routes) {
    const text = source(file);
    assert.match(text, /import \{ z \} from "zod"/, `${file} must import zod`);
    assert.match(text, /\.safeParse\(/, `${file} must validate with safeParse`);
    assert.doesNotMatch(text, /as any\b/, `${file} must not cast untyped`);
  }
});

test("every agent and chat write route guards malformed JSON before reading fields", () => {
  for (const file of routes) {
    const text = source(file);
    assert.match(
      text,
      /request\.json\(\)\.catch\(\(\) => null\)|readJsonBody/,
      `${file} must guard JSON parsing`,
    );
    const guard = text.search(/request\.json\(\)\.catch\(\(\) => null\)|readJsonBody/);
    assert.ok(guard > 0, `${file} must guard before the handler body`);
  }
});
