const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

async function generateKey(revokedAt) {
  const requests = [];
  let agent = { id: "agent-1", revokedAt, mcpToken: null, hasMcpToken: false };
  const fetch = async (url, init) => {
    requests.push([init.method, url, init.body ? JSON.parse(init.body) : null]);
    return { ok: true, status: 200, json: async () => ({ success: true, token: "new-key" }) };
  };
  const { useAgentDetailLifecycle } = loadModule("src/app/agents/[agentId]/useAgentDetailLifecycle.ts", {
    "react-hot-toast": { default: { success: () => {} } },
    "@/lib/errors/userError": { notifyError: (error) => { throw error; } },
  }, { globals: { fetch } });
  await useAgentDetailLifecycle({
    agent, agentId: "agent-1", tokenBusy: false, setTokenBusy: () => {},
    setAgent: (update) => { agent = typeof update === "function" ? update(agent) : update; },
  }).handleGenerateToken();
  return { requests, agent };
}

test("generating a key for a turned-off agent turns it on instead of rotating", async () => {
  const { requests, agent } = await generateKey("2026-12-01T00:00:00.000Z");
  assert.deepEqual(requests, [["PATCH", "/api/agents/agent-1", { revoked: false }]]);
  assert.deepEqual([agent.revokedAt, agent.mcpToken, agent.hasMcpToken], [null, "new-key", true]);
});

test("generating a key for a running agent rotates it", async () => {
  const { requests, agent } = await generateKey(null);
  assert.deepEqual(requests, [["POST", "/api/agents/agent-1/mcp-token", null]]);
  assert.deepEqual([agent.revokedAt, agent.mcpToken, agent.hasMcpToken], [null, "new-key", true]);
});
