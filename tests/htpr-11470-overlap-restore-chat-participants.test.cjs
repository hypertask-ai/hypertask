const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const joinedAt = new Date("2026-12-28T10:00:00Z");
const allowed = { project: { id: 15 }, error: null };
const denied = { project: null, error: { status: 403, message: "Forbidden" } };

function restoreHarness({ task = { projectId: 15 }, access = async () => allowed, snapshot }) {
  const f = fixture();
  f.state.ctx.agentRole = "write";
  const events = [];
  const writes = [];
  f.prisma.task.findUnique = async () => task;
  f.prisma.docVersion = { findFirst: () => { events.push("snapshot"); return snapshot(); } };
  const { POST } = f.load("src/lib/mcp/operations/tasks/description-restore/operation.ts", {
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/tasks/services": { validateProjectAccess: () => { events.push("access"); return access(); } },
    "@/lib/mcp/tasks/resolveTask": { resolveTaskIdOnly: async () => 150, taskIdentifierErrorResponse: () => null },
    "@/utils/controllers/description/common-description-create": { default: async (data) => { writes.push(data.content); } },
  });
  const restore = async () => {
    const response = await POST(new NextRequest("https://app.example.test/api/mcp/tasks/description-restore", {
      method: "POST", body: JSON.stringify({ task_id: 150, version_id: 9 }),
    }));
    return [response.status, await response.json()];
  };
  return { events, writes, restore };
}

test("description restore overlaps the access check with the version read", async () => {
  const gate = Promise.withResolvers();
  const h = restoreHarness({ access: () => gate.promise, snapshot: async () => ({ contentHtml: "<p>Old</p>", version: 3 }) });
  const pending = h.restore();
  for (let i = 0; i < 5; i += 1) await flush();
  assert.deepEqual(h.events, ["access", "snapshot"]);
  assert.deepEqual(h.writes, []);
  gate.resolve(allowed);
  assert.deepEqual(await pending, [200, { ok: true, restored_from_version: 3 }]);
  assert.deepEqual(h.writes, ["<p>Old</p>"]);
});

test("description restore reports access before the version and skips the version for a missing task", async () => {
  const fail = () => { throw new Error("version read failed"); };
  const missing = async () => null;
  for (const [options, status, error, events] of [
    [{ access: async () => denied, snapshot: missing }, 404, "Task not found", ["access", "snapshot"]],
    [{ access: async () => denied, snapshot: fail }, 404, "Task not found", ["access", "snapshot"]],
    [{ task: null, snapshot: fail }, 404, "Task not found", []],
    [{ snapshot: missing }, 404, "Version not found for this task", ["access", "snapshot"]],
    [{ snapshot: fail }, 500, "Internal server error", ["access", "snapshot"]],
    [{ access: fail, snapshot: missing }, 500, "Internal server error", ["access", "snapshot"]],
  ]) {
    const h = restoreHarness(options);
    const [actualStatus, body] = await h.restore();
    assert.deepEqual([actualStatus, body.error, h.events, h.writes], [status, error, events, []]);
  }
});

function chatHarness(sharedConversationEnabled = true) {
  const events = [];
  const turn = Promise.withResolvers();
  const participant = Promise.withResolvers();
  const record = (name, value) => { events.push(name); return value; };
  const route = loadModule("src/app/api/agent-chat/[sessionId]/route.ts", {
    "@/lib/prisma": { default: {
      chatMessage: { findFirst: async () => ({ id: "m1" }), findMany: async () => [], count: async () => record("unread", 2) },
      chatSessionParticipant: { findMany: async () => record("participants", [{ userId: 6, joinedAt, user: { displayName: "Viewer", email: null } }]) },
      agentWebhookSubscription: { findUnique: async () => null },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      ensureChatParticipant: () => participant.promise,
      loadUserAgentChatSession: async () => ({
        ok: true, agentId: "agent-1", session: { id: "session-1", agentId: "agent-1", agent: null }, sharedConversationEnabled,
      }),
      sidebarChatProjectId: () => undefined,
    },
    "@/lib/agents/agentChatActivity": { listAgentChatActivity: async () => [] },
    "@/lib/agents/chatTicketProposal": { chatTicketProposalSelect: {}, serializeChatTicketProposal: () => null },
    "@/lib/agentRuns/model": { AGENT_CHAT_PARKED_MESSAGE: "parked", isAgentChatSystemMessage: () => false },
    "@/lib/agentRuns/service": { readAgentChatTurn: async () => { await turn.promise; record("turn-finished"); } },
    "@/lib/agents/chatAvailability": { agentChatDeliveryMode: () => null },
  });
  const get = async (query = "") => (await route.GET(
    new Request(`https://app.example.test/api/agent-chat/session-1${query}`),
    { params: Promise.resolve({ sessionId: "session-1" }) },
  )).json();
  return { events, turn, participant, get };
}

test("agent chat lists participants during the turn and counts unread after it", async () => {
  const h = chatHarness();
  const pending = h.get();
  await flush();
  assert.deepEqual(h.events, []);
  h.participant.resolve({ draft: null, lastReadAt: null, joinedAt });
  await flush();
  assert.deepEqual(h.events, ["participants"]);
  h.turn.resolve();
  const body = await pending;
  assert.deepEqual(h.events, ["participants", "turn-finished", "unread"]);
  assert.equal(body.viewer.unreadCount, 2);
  assert.deepEqual(body.participants, [{ userId: 6, displayName: "Viewer", joinedAt: joinedAt.toISOString() }]);
});

test("agent chat skips the participant list for private chats and older pages", async () => {
  for (const [shared, query, events] of [[false, "", ["turn-finished", "unread"]], [true, "?before=m1", ["turn-finished"]]]) {
    const h = chatHarness(shared);
    h.participant.resolve({ draft: null, lastReadAt: null, joinedAt });
    h.turn.resolve();
    assert.equal((await h.get(query)).participants, null);
    assert.deepEqual(h.events, events);
  }
});
