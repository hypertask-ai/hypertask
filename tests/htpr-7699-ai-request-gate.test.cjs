const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");

const user = { id: 985, email: "member@example.test", displayName: "Member" };

test("AI request: desktop identity is allowed", async () => {
  const { getAiRequestUser } = load("src/app/api/ai/_lib/requestUser.ts", {
    "@/app/api/ai/_lib/editorAi": { getCurrentUserFromCookies: async () => ({ ...user, source: "cli-bearer" }) },
    "@/lib/flags": { isFeatureEnabled: async () => { throw new Error("Desktop login must not read a flag"); } },
    "@/lib/mcp/auth": { validateMcpAuth: async () => { throw new Error("No alternate credential allowed"); } },
  });
  const result = await getAiRequestUser(new NextRequest("https://app.example.test/api/ai/task-writer"));
  assert.deepEqual(result, { ...user, source: "cli-bearer" });
});

test("AI request: browser identity remains allowed", async () => {
  const { getAiRequestUser } = load("src/app/api/ai/_lib/requestUser.ts", {
    "@/app/api/ai/_lib/editorAi": { getCurrentUserFromCookies: async () => user },
    "@/lib/flags": { isFeatureEnabled: async () => { throw new Error("Browser login must not read a flag"); } },
    "@/lib/mcp/auth": { validateMcpAuth: async () => { throw new Error("Browser identity already selected"); } },
  });
  assert.deepEqual(await getAiRequestUser(new NextRequest("https://app.example.test/api/ai/task-writer")), user);
});
