const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const NOW = new Date("2027-01-02T10:00:00.000Z");
const noop = async () => {};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const AGENT = { userId: 6, agentId: "agent-1", displayName: "Run agent", source: "agent" };
const RESPONSE = { type: "RESPONSE", text: "Chat answer", link: null, options: null, replyToMessageId: "human-1" };
const HUMAN_TURN = { id: "human-1", role: "human" };

function activityRow(overrides) {
  return {
    id: "activity-1", runId: "run-1", type: "THOUGHT", text: "Thinking", link: null, options: null,
    selectedValue: null, selectedLabel: null, selectedAt: null, selectedById: null,
    responseCommentId: null, selectionCommentId: null, createdAt: NOW,
    ...overrides,
  };
}

function harness({ activities = [], runExists = true, boundRun = { id: "run-1" }, target = HUMAN_TURN } = {}) {
  const events = [];
  const queries = { runs: [], bound: [], targets: [], creates: [] };
  const run = {
    id: "run-1", agentId: "agent-1", taskId: null, task: null, chatSessionId: "chat-1",
    chatSession: { id: "chat-1", userId: 6 }, chatPromptMessageId: "human-1", trigger: "CHAT",
    status: "ACTIVE", createdAt: NOW, lastActivityAt: NOW, stoppedById: null, activities,
  };
  const timed = async (name, result) => {
    events.push(`${name}:start`);
    await tick();
    events.push(`${name}:end`);
    return result;
  };
  const prisma = {
    $transaction: async (callback) => callback(prisma),
    $queryRaw: () => timed("lock", [{ id: "chat-1" }]),
    agentRun: {
      findFirst: async (query) => {
        if (query.where.chatPromptMessageId) {
          queries.bound.push(query);
          return timed("boundRun", boundRun);
        }
        queries.runs.push(query);
        return runExists ? run : null;
      },
      updateMany: async () => ({ count: 1 }),
    },
    agentRunActivity: {
      findUnique: async () => null,
      create: async ({ data }) => activityRow(data),
    },
    chatMessage: {
      findFirst: (query) => {
        queries.targets.push(query);
        return timed("target", target);
      },
      create: async (query) => {
        events.push("create");
        queries.creates.push(query);
        return { id: "message-2" };
      },
    },
    chatSession: { update: async () => ({ id: "chat-1" }) },
  };
  const service = loadModule("src/lib/agentRuns/service.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunStoppedWebhook: noop,
      persistAgentWebhookEvent: noop,
      publishAgentWebhookDeliveries: noop,
    },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: noop },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}), chatAudienceWhere: () => ({}) },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/agentStatus/boardRefresh": { refreshBoardForAgentRun: noop },
    "@/lib/realtime/server": { AGENT_CHAT_EVENT: "agent-chat:changed", broadcast: noop, broadcastTaskComment: noop, userChannel: (id) => `user-${id}` },
    "@/lib/mcp/tasks/agentMutationFence": { lockAgentMutationFence: noop, lockTaskTeamScope: noop },
    "@/lib/mcp/auth": { validateMcpAuth: async () => null },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
  });
  return { events, queries, service };
}

test("run activities load in one joined read and return oldest first", async () => {
  const { queries, service } = harness({
    activities: [activityRow({ id: "newer" }), activityRow({ id: "older" })],
  });
  const listed = await service.listAgentRunActivities(AGENT, "run-1");
  assert.deepEqual(listed.map(({ id }) => id), ["older", "newer"]);
  assert.equal(queries.runs.length, 1);
  assert.equal(queries.runs[0].relationLoadStrategy, "join");
});

test("run activities stay null when the run is not accessible", async () => {
  const { queries, service } = harness({ runExists: false });
  assert.equal(await service.listAgentRunActivities(AGENT, "run-1"), null);
  assert.ok(queries.runs.every(({ relationLoadStrategy }) => relationLoadStrategy === "join"));
});

test("a chat response overlaps both turn checks after the lock and before the reply", async () => {
  const { events, queries, service } = harness();
  const result = await service.createAgentRunActivity(AGENT, "run-1", RESPONSE, null, NOW);
  assert.equal(result.duplicate, false);
  assert.deepEqual(events, [
    "lock:start", "lock:end",
    "boundRun:start", "target:start",
    "boundRun:end", "target:end",
    "create",
  ]);
  assert.equal(queries.bound[0].where.id, "run-1");
  assert.equal(queries.bound[0].where.chatPromptMessageId, "human-1");
  assert.deepEqual(queries.targets, [{
    where: { sessionId: "chat-1" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, role: true },
  }]);
  assert.equal(queries.creates[0].data.replyToMessageId, "human-1");
});

for (const [name, options] of [
  ["the run is bound to another turn", { boundRun: null }],
  ["the chat has no messages", { target: null }],
  ["the latest message is not human", { target: { id: "human-1", role: "assistant" } }],
  ["a newer human message arrived", { target: { id: "human-2", role: "human" } }],
]) {
  test(`a chat response is refused when ${name}`, async () => {
    const { queries, service } = harness(options);
    await assert.rejects(
      service.createAgentRunActivity(AGENT, "run-1", RESPONSE, null, NOW),
      /does not target the current turn/,
    );
    assert.deepEqual(queries.creates, []);
  });
}
