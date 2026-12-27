const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const TASK_RUN = { taskId: 42, task: { id: 42, userId: 6, projectId: 15 }, chatSessionId: null, chatSession: null, trigger: "RUNTIME" };
const CHAT_RUN = { taskId: null, task: null, chatSessionId: "chat-1", chatSession: { id: "chat-1", userId: 6 }, trigger: "CHAT" };

function storedActivity(data) {
  return {
    link: null,
    options: null,
    idempotencyKey: null,
    selectedValue: null,
    selectedLabel: null,
    selectedAt: null,
    selectedById: null,
    responseCommentId: null,
    commentAgentWebhookDeliveryIds: [],
    commentBoardWebhookDeliveryIds: [],
    commentNotificationsCompletedAt: null,
    ...data,
  };
}

function world({ role, context = TASK_RUN, activities = [] }) {
  const noop = async () => {};
  const comments = [];
  const chatMessages = [];
  const run = {
    id: "run-1",
    agentId: "agent-1",
    status: "ACTIVE",
    lastActivityAt: new Date(0),
    agent: { user: { id: 6, email: "owner@example.invalid", displayName: "Owner", photoURL: null } },
    ...context,
  };
  const db = {
    agent: { findUnique: async () => ({ permissions: role ? { role } : {} }) },
    agentRun: { findFirst: async () => run, updateMany: async () => ({ count: 1 }) },
    agentRunActivity: {
      findUnique: async ({ where }) =>
        activities.find((row) => where.id ? row.id === where.id : row.idempotencyKey === where.runId_idempotencyKey.idempotencyKey) ?? null,
      create: async ({ data }) => {
        const row = storedActivity(data);
        activities.push(row);
        return row;
      },
    },
    chatMessage: {
      findFirst: async () => ({ id: "human-1", role: "human" }),
      create: async ({ data }) => chatMessages.push(data),
    },
    chatSession: { update: noop },
    $queryRaw: async () => [],
  };
  db.$transaction = async (save) => save(db);

  const route = loadModule("src/app/api/mcp/agents/runs/[id]/activities/route.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/flags": {},
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({ user: { id: 6, displayName: "Owner" }, agentId: "agent-1", teamScope: null }),
    },
    "@/lib/mcp/idempotency/idempotencyStore": { normalizeIdempotencyKey: (key) => key },
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: class extends Error {}, lockAgentMutationFence: noop, lockTaskTeamScope: noop },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) },
    "@/lib/agents/teamChat": { sharedTeamAgentChatRunWhere: () => null },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: noop },
    "@/lib/agentStatus/boardRefresh": { refreshBoardForAgentRun: noop },
    "@/lib/agentWebhooks/outbox": {},
    "@/lib/realtime/server": { AGENT_CHAT_EVENT: "agent-chat:changed", broadcast: noop, broadcastTaskComment: noop, userChannel: (id) => `user-${id}` },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => `<p>${text}</p>` },
    "@/utils/controllers/comments/createCommentService": {
      createCommentService: async (input) => {
        comments.push(input);
        if (input.agentRunActivity) {
          const { id, runId, type, text, idempotencyKey, createdAt } = input.agentRunActivity;
          activities.push(storedActivity({ id, runId, type, text, idempotencyKey, createdAt, responseCommentId: comments.length }));
        }
        return { id: comments.length };
      },
    },
  });

  const post = (body, idempotencyKey) =>
    route.POST(
      new Request("https://app.hypertask.ai/api/mcp/agents/runs/run-1/activities", {
        method: "POST",
        headers: { Authorization: "Bearer fixture", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: "run-1" }) },
    );
  return { post, comments, activities, chatMessages };
}

const RESPONSE = { type: "response", text: "Done" };

async function assertWriteRoleRefusal(response) {
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    success: false,
    error: "This agent's role ('read') does not permit this action; requires 'write' or higher.",
    code: "insufficient_scope",
  });
}

test("a read-role agent cannot post a ticket comment through a task run response", async () => {
  const { post, comments, activities } = world({ role: "read" });
  await assertWriteRoleRefusal(await post(RESPONSE));
  assert.deepEqual(comments, []);
  assert.deepEqual(activities, []);
});

test("an agent demoted to read cannot replay an earlier task run response", async () => {
  const earlier = storedActivity({ id: "activity-1", runId: "run-1", type: "RESPONSE", text: "Done", idempotencyKey: "retry-1", responseCommentId: 7, createdAt: new Date(0) });
  const { post, comments, activities } = world({ role: "read", activities: [earlier] });
  await assertWriteRoleRefusal(await post(RESPONSE, "retry-1"));
  assert.deepEqual(comments, []);
  assert.equal(activities.length, 1);
});

for (const role of ["write", "admin", undefined]) {
  test(`an agent with ${role ?? "no stored"} role still answers a task run with one comment`, async () => {
    const { post, comments } = world({ role });
    const response = await post(RESPONSE);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.success, true);
    assert.equal(body.duplicate, false);
    assert.equal(body.activity.type, "response");
    assert.equal(comments.length, 1);
    assert.equal(comments[0].text, "<p>Done</p>");
    assert.equal(comments[0].taskId, 42);
    assert.equal(comments[0].agentId, "agent-1");
  });
}

test("a read-role agent still logs thoughts on its own task run", async () => {
  const { post, comments, activities } = world({ role: "read" });
  const response = await post({ type: "thought", text: "Reading the ticket" });
  assert.equal(response.status, 200);
  assert.equal(activities.length, 1);
  assert.deepEqual(comments, []);
});

test("a read-role agent still answers in its own chat run", async () => {
  const { post, comments, chatMessages } = world({ role: "read", context: CHAT_RUN });
  const response = await post({ ...RESPONSE, replyToMessageId: "human-1" });
  assert.equal(response.status, 200);
  assert.equal(chatMessages.length, 1);
  assert.deepEqual(comments, []);
});
