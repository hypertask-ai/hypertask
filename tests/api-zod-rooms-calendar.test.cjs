const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const routes = [
  "agent-chat/[sessionId]/participant",
  "agent-chat/[sessionId]/proposals/[proposalId]",
  "agent-rooms/[roomId]/messages",
  "agent-rooms",
  "calendar/views/[id]",
  "calendar/views",
];

for (const route of routes) {
  test(`${route} validates guarded JSON with Zod`, () => {
    const source = readFileSync(resolve(__dirname, "../src/app/api", route, "route.ts"), "utf8");
    assert.match(source, /import\s+\{\s*z\s*\}\s+from\s+["']zod["']/);
    assert.match(source, /bodySchema\.safeParse\(/);
    assert.match(source, /await request\.json\(\)\.catch\(\(\) => (?:null|\{[\s\S]*?return null;\s*\})\)/);
    assert.match(source, /if \(!parsed\.success\)/);
    assert.match(source, /status: 400/);
    assert.doesNotMatch(source, /\bas any\b/);
  });
}
