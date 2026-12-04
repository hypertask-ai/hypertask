const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = async () => {};
const stubs = {
  "@/lib/prisma": { default: { $transaction: async () => null } },
  "@/lib/agentWebhooks/outbox": { persistAgentRunStoppedWebhook: async () => null, persistAgentWebhookEvent: noop, publishAgentWebhookDeliveries: noop },
  "@/lib/agents/chatBroadcast": { broadcastChatSession: noop },
  "@/lib/agentStatus/boardRefresh": { refreshBoardForAgentRun: noop },
  "@/lib/realtime/server": { AGENT_CHAT_EVENT: "agent-chat:changed", broadcast: () => {}, broadcastTaskComment: () => {}, userChannel: (id) => `user-${id}` },
  "@/lib/mcp/tasks/agentMutationFence": { lockAgentMutationFence: noop, lockTaskTeamScope: noop },
  "@/lib/mcp/auth": { validateMcpAuth: async () => null },
  "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
  "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) },
  "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
  "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
};

const cache = new Map();
const chatTurn = loadModule("src/lib/agentRuns/chatTurn.ts", stubs, { cache });
const service = loadModule("src/lib/agentRuns/service.ts", stubs, { cache });

test("service re-exports the chat turn helpers as the same functions", () => {
  assert.equal(service.readAgentChatTurn, chatTurn.readAgentChatTurn);
  assert.equal(service.stopAgentChatTurn, chatTurn.stopAgentChatTurn);
  assert.equal(service.sweepExpiredAgentChatTurns, chatTurn.sweepExpiredAgentChatTurns);
});
