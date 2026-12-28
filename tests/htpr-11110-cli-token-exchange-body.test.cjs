const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function harness() {
  const lookups = [];
  const { POST } = loadModule("src/app/api/cli/token-exchange/route.ts", {
    "@/lib/redis": {
      getRedis: async () => ({
        incr: async () => 1,
        expire: async () => 1,
        eval: async (_script, _keyCount, key) => {
          lookups.push(key);
          return JSON.stringify({ userId: 123, email: "member@example.test" });
        },
      }),
    },
    "@/lib/mcp/auth": { createMcpToken: () => "cli-token" },
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/logs/createLog": { default: async () => {} },
    "@/lib/telemetry/analyticsIntents": { enqueueOutsideSaveAndProcessSoon: async () => {} },
    "@/lib/telemetry/activationOccurrences": { enqueueAgentConnection: async () => {} },
    "@prisma/client": { LogType: { Signup: "Signup" }, Status: { Normal: "Normal" } },
  });
  const exchange = (body) => POST(new NextRequest("https://app.hypertask.ai/api/cli/token-exchange", {
    method: "POST",
    body: JSON.stringify(body),
  }));
  return { exchange, lookups };
}

test("CLI login still trades a one-time code for a token", async () => {
  const { exchange, lookups } = harness();
  const response = await exchange({ code: "one-time-code" });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { token: "cli-token" });
  assert.deepEqual(lookups, ["cli_auth:one-time-code"]);
});

test("CLI login refuses a missing or malformed code before looking it up", async () => {
  const { exchange, lookups } = harness();

  for (const body of [{}, { code: "" }, { code: ["one-time-code"] }, { code: { value: "x" } }, null]) {
    const response = await exchange(body);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Code is required" });
  }
  assert.deepEqual(lookups, []);
});
