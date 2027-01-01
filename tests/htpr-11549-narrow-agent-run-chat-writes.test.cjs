const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const ID_ONLY = { id: true };
const REPLAY_FIELDS = { sessionId: true, content: true, isDelivered: true, createdAt: true };
const NOW = new Date("2027-01-01T10:00:00.000Z");
const noop = async () => {};
const AGENT = { userId: 6, agentId: "agent-1", displayName: "Run agent", source: "agent" };
const BROWSER = { userId: 6, agentId: null, displayName: "Valentin", source: "browser" };
const RESPONSE = { type: "RESPONSE", text: "Chat answer", link: null, options: null, replyToMessageId: "human-1" };

function project(row, select) {
  if (!row || !select) return row;
  return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

function activityRow(overrides) {
  return {
    id: "activity-1", runId: "run-1", type: "RESPONSE", text: "Chat answer", link: null, options: null,
    selectedValue: null, selectedLabel: null, selectedAt: null, selectedById: null,
    responseCommentId: null, selectionCommentId: null, createdAt: NOW,
    ...overrides,
  };
}

function harness({ activity = null, reply = null, rebound = 1 } = {}) {
  const calls = { creates: [], updates: [], lookups: [], rebinds: [], prompted: [], published: [], broadcasts: [] };
  const run = {
    id: "run-1", agentId: "agent-1", taskId: null, task: null, chatSessionId: "chat-1",
    chatSession: { id: "chat-1", userId: 6 }, chatPromptMessageId: "human-1", trigger: "CHAT",
    status: "ACTIVE", createdAt: NOW, lastActivityAt: NOW, stoppedById: null,
  };
  let stored = activity;
  const prisma = {
    $transaction: async (callback) => callback(prisma),
    $queryRaw: async () => [{ id: "chat-1" }],
    agentRun: {
      findFirst: async ({ select }) => project(run, select),
      updateMany: async (query) => {
        if (!query.data.chatPromptMessageId) return { count: 1 };
        calls.rebinds.push(query.data.chatPromptMessageId);
        return { count: rebound };
      },
    },
    agentRunActivity: {
      findUnique: async () => stored,
      findFirst: async () => stored,
      create: async ({ data }) => (stored = activityRow(data)),
      updateMany: async ({ data }) => {
        stored = { ...stored, ...data };
        return { count: 1 };
      },
    },
    chatMessage: {
      findFirst: async ({ select }) => project({ id: "human-1", role: "human" }, select),
      findUnique: async (query) => {
        calls.lookups.push(query);
        return project(reply, query.select);
      },
      create: async (query) => {
        calls.creates.push(query);
        return project({ id: "message-2", ...query.data }, query.select);
      },
    },
    chatSession: {
      update: async (query) => {
        calls.updates.push(query);
        return project({ id: query.where.id, ...query.data }, query.select);
      },
    },
  };
  const service = loadModule("src/lib/agentRuns/service.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunStoppedWebhook: noop,
      persistAgentWebhookEvent: async (_tx, event) => {
        calls.prompted.push(event);
        return "delivery-1";
      },
      publishAgentWebhookDeliveries: async (ids) => { calls.published.push(...ids); },
    },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async (...args) => { calls.broadcasts.push(args); } },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}), chatAudienceWhere: () => ({}) },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/agentStatus/boardRefresh": { refreshBoardForAgentRun: noop },
    "@/lib/realtime/server": { AGENT_CHAT_EVENT: "agent-chat:changed", broadcast: noop, broadcastTaskComment: noop, userChannel: (id) => `user-${id}` },
    "@/lib/mcp/tasks/agentMutationFence": { lockAgentMutationFence: noop, lockTaskTeamScope: noop },
    "@/lib/mcp/auth": { validateMcpAuth: async () => null },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}), getProjectWhere: () => ({}) },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
  });
  return { calls, service };
}

const SESSION_TOUCH = { where: { id: "chat-1" }, data: { updatedAt: NOW }, select: ID_ONLY };

test("a chat response stores the reply and touches the session returning only ids", async () => {
  const { calls, service } = harness();
  const result = await service.createAgentRunActivity(AGENT, "run-1", RESPONSE, null, NOW);
  assert.equal(result.duplicate, false);
  assert.equal(result.activity.text, "Chat answer");
  assert.deepEqual(calls.creates, [{
    data: {
      sessionId: "chat-1",
      content: "Chat answer",
      role: "assistant",
      isDelivered: true,
      authorAgentId: "agent-1",
      replyToMessageId: "human-1",
      createdAt: NOW,
    },
    select: ID_ONLY,
  }]);
  assert.deepEqual(calls.updates, [SESSION_TOUCH]);
  assert.deepEqual(calls.broadcasts, [["chat-1", [6]]]);
});

const storedReply = { id: "message-2", sessionId: "chat-1", content: "Chat answer", isDelivered: true, createdAt: NOW };

test("a replayed chat response reads only the compared reply fields and writes nothing", async () => {
  const { calls, service } = harness({ activity: activityRow(), reply: storedReply });
  const result = await service.createAgentRunActivity(AGENT, "run-1", RESPONSE, "key-1", NOW);
  assert.equal(result.duplicate, true);
  assert.equal(result.activity.id, "activity-1");
  assert.deepEqual(calls.lookups, [{ where: { replyToMessageId: "human-1" }, select: REPLAY_FIELDS }]);
  assert.deepEqual(calls.creates, []);
  assert.deepEqual(calls.updates, []);
});

for (const [name, reply] of [
  ["is missing", null],
  ["belongs to another session", { ...storedReply, sessionId: "chat-2" }],
  ["has different content", { ...storedReply, content: "Other answer" }],
  ["is undelivered", { ...storedReply, isDelivered: false }],
  ["has another timestamp", { ...storedReply, createdAt: new Date("2030-01-01") }],
]) {
  test(`a replay is refused when the stored reply ${name}`, async () => {
    const { service } = harness({ activity: activityRow(), reply });
    await assert.rejects(
      service.createAgentRunActivity(AGENT, "run-1", RESPONSE, "key-1", NOW),
      /already used for another chat turn/,
    );
  });
}

const elicitation = () => activityRow({
  type: "ELICITATION", text: "Continue?", options: [{ value: "yes", label: "Yes" }],
});

test("a chat selection rebinds the run to the new message returning only ids", async () => {
  const { calls, service } = harness({ activity: elicitation() });
  const result = await service.selectAgentRunActivity(BROWSER, "run-1", "activity-1", "yes", NOW);
  assert.equal(result.duplicate, false);
  assert.deepEqual(result.activity.selectedOption, { value: "yes", label: "Yes" });
  assert.deepEqual(calls.creates, [{
    data: { sessionId: "chat-1", content: "Yes", role: "human", isDelivered: true, authorUserId: 6 },
    select: ID_ONLY,
  }]);
  assert.deepEqual(calls.rebinds, ["message-2"]);
  assert.deepEqual(calls.updates, [SESSION_TOUCH]);
  assert.deepEqual(calls.prompted.map(({ chat }) => chat), [
    { sessionId: "chat-1", messageId: "message-2", text: "Yes", userName: "Valentin" },
  ]);
  assert.deepEqual(calls.published, ["delivery-1"]);
});

test("a chat selection on an ended run leaves the session untouched", async () => {
  const { calls, service } = harness({ activity: elicitation(), rebound: 0 });
  await assert.rejects(
    service.selectAgentRunActivity(BROWSER, "run-1", "activity-1", "yes", NOW),
    /no longer active/,
  );
  assert.deepEqual(calls.updates, []);
  assert.deepEqual(calls.published, []);
});
