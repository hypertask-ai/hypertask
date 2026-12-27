const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const TEAM_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const TICKET = { id: 42, userId: 7, ticketNumber: "HTPR-9", uniqueIndex: 9, projectId: 12057 };
const listParams = { findIdParamOutOfRange: () => null, idOutOfRangeMessage: () => "" };

function recordingRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return result;
    },
  };
}

function assertJoinedOnce(queries) {
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
}

function unexpectedCall() {
  throw new Error("unexpected call");
}

function jsonRequest(method, body) {
  return new NextRequest("https://app.example.test/api", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function feedbackHarness({ openComment = null, closedComment = null, repeatComments = [], repeatTasks = [] }) {
  const open = recordingRead(openComment);
  const closed = recordingRead(closedComment);
  const commentPages = recordingRead(repeatComments);
  const taskPages = recordingRead(repeatTasks);
  const updates = [];
  const db = {
    section: { findMany: async () => [{ id: 2, section_title: "Done" }] },
    project: { findFirst: async () => ({ uniqueIdentifier: "HTPR", section: [{ id: 1, section_title: "Bugs" }] }) },
    user: { findUnique: async () => ({ id: 7, email: "actor@example.test", displayName: "Actor" }) },
    task: { findFirst: async () => null, findMany: taskPages.read },
    comment: {
      findFirst: async (query) => {
        if (!query.where.task) return { id: 5, text: "<p>Seen 2 times</p>", activity: null };
        return query.where.task.OR ? closed.read(query) : open.read(query);
      },
      findMany: commentPages.read,
      update: async (query) => updates.push(query),
    },
    $queryRaw: async () => [{ locked: true }],
    $transaction: async (work) => work(db),
  };
  const { fileAiFeedback } = loadModule("src/lib/aiFeedback/report.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/flags": stubFlags({ "htpr-9367-feedback-reopen-friction": false }),
    "@/lib/telemetry/accountCategory": { accountCategory: () => "internal" },
    "@/lib/constants/constants": { PriorityConstants: [] },
    "@/utils/controllers/tasks/createTaskCore": { createProvisionedTaskCore: unexpectedCall },
    "@/utils/controllers/comments/createCommentService": { createCommentService: unexpectedCall },
    "@/lib/realtime/server": { broadcastTaskChange: async () => undefined },
    "./rateLimit": { reserveFeedbackAttempt: async () => true, reserveFeedbackQuota: async () => true },
  });
  return { fileAiFeedback, open, closed, commentPages, taskPages, updates };
}

const serverFailure = { surface: "mcp", tool: "hypertask_tasks", status: 500, errorCode: "internal_error" };
const repeatNote = (number) =>
  `Cursor session appended Co-authored-by trailer to bot commits; check-commit-identities failed on PR ${number}.`;
const repeatReport = {
  surface: "cli",
  tool: "git-commit",
  errorCode: "co-authored-by-injected",
  category: "other",
  kind: "friction",
  note: repeatNote(1200),
};
const storedNote = `<p>Note: ${repeatNote(1188)}</p>`;

test("a repeated failure joins the open ticket behind its logged comment", async () => {
  const { fileAiFeedback, open, updates } = feedbackHarness({ openComment: { task: TICKET } });

  const result = await fileAiFeedback(serverFailure, 7, { origin: "automatic" });

  assert.equal(result.ticketNumber, "HTPR-9");
  assert.equal(result.deduped, true);
  assert.equal(result.count, 3);
  assert.equal(updates.length, 1);
  assertJoinedOnce(open.queries);
});

test("a repeated note joins the ticket of the matching comment", async () => {
  const { fileAiFeedback, open, commentPages, taskPages } = feedbackHarness({
    repeatComments: [{ text: storedNote, task: TICKET }],
  });

  const result = await fileAiFeedback(repeatReport, 7, { origin: "agent" });

  assert.equal(result.ticketNumber, "HTPR-9");
  assert.equal(result.deduped, true);
  assertJoinedOnce(open.queries);
  assertJoinedOnce(commentPages.queries);
  assert.equal(commentPages.queries[0].take, 50);
  assert.deepEqual(taskPages.queries, []);
});

test("a repeated note joins the ticket whose description holds it", async () => {
  const { fileAiFeedback, commentPages, taskPages } = feedbackHarness({
    repeatTasks: [{ ...TICKET, description_: { content: storedNote } }],
  });

  const result = await fileAiFeedback(repeatReport, 7, { origin: "agent" });

  assert.equal(result.ticketNumber, "HTPR-9");
  assert.equal(result.deduped, true);
  assertJoinedOnce(commentPages.queries);
  assertJoinedOnce(taskPages.queries);
  assert.equal(taskPages.queries[0].take, 50);
});

test("a failure closed within the last day joins its ticket and writes nothing", async () => {
  const { fileAiFeedback, closed, updates } = feedbackHarness({
    closedComment: { task: { ...TICKET, createdAt: new Date() } },
  });

  const result = await fileAiFeedback(serverFailure, 7, { origin: "automatic" });

  assert.equal(result.ticketNumber, "HTPR-9");
  assert.equal(result.count, 0);
  assert.deepEqual(updates, []);
  assertJoinedOnce(closed.queries);
  assert.deepEqual(closed.queries[0].orderBy, { id: "desc" });
});

function gatewayHarness() {
  const teams = recordingRead([{ id: TEAM_ID, title: "Work", googleAccount: { userId: 7 } }]);
  const route = loadModule("src/app/api/mcp/admin/team-gateway-keys/route.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed" },
    "@/lib/crypto/byokCipher": { decryptByokSecret: unexpectedCall, encryptByokSecret: () => "sealed" },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      createUnauthorizedResponse: unexpectedCall,
      validateManagementOrSessionAuth: async () => ({ user: { id: 7, email: "owner@example.test" } }),
    },
    "@/lib/auth/platformGatewayAdmin": { isPlatformGatewayAdmin: () => true },
    "@/lib/prisma": {
      default: {
        team: { findMany: teams.read },
        user: {
          findMany: async () => [{ id: 7, email: "owner@example.test" }],
          findUnique: async () => ({ email: "owner@example.test" }),
        },
        teamByokApiKey: {
          findMany: async () => [{ teamId: TEAM_ID, enabled: true, ciphertext: "sealed" }],
          upsert: (query) => query,
        },
        $transaction: async (writes) => writes,
      },
    },
  });
  return { route, teams };
}

test("the gateway key list joins each team with its owner account", async () => {
  const { route, teams } = gatewayHarness();

  const response = await route.GET(jsonRequest("GET"));

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).keys, [
    { teamId: TEAM_ID, title: "Work", ownerEmail: "owner@example.test", enabled: true, configured: true },
  ]);
  assertJoinedOnce(teams.queries);
});

for (const [name, target, id] of [
  ["id", { teamId: TEAM_ID }, TEAM_ID],
  ["id prefix", { teamIdPrefix: "3f2504e0", ownerEmail: "owner@example.test" }, { startsWith: "3f2504e0" }],
]) {
  test(`provisioning a gateway key by team ${name} joins the owner account`, async () => {
    const { route, teams } = gatewayHarness();

    const response = await route.POST(
      jsonRequest("POST", { targets: [{ ...target, apiKey: "vck_example" }], removeMatchingLegacyRows: false }),
    );

    assert.equal(response.status, 200);
    const [key] = (await response.json()).keys;
    assert.equal(key.id, TEAM_ID);
    assert.equal(key.ownerEmail, "owner@example.test");
    assertJoinedOnce(teams.queries);
    assert.deepEqual(teams.queries[0].where.id, id);
  });
}

test("acting as an agent joins the board of a comment or decision", async () => {
  const comment = recordingRead({ task: { projectId: 15 } });
  const decision = recordingRead({ task: { projectId: 16 } });
  const { resolveActAsBoards } = loadModule("src/lib/mcp-server/utils/actAsAgent.ts", {
    "@/lib/prisma": { default: { comment: { findFirst: comment.read }, decisionRequest: { findFirst: decision.read } } },
    "@/lib/mcp/agents/actAs": { ActAsAgentError: class extends Error {}, actAsAgentContext: unexpectedCall },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/operationContext": {},
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: unexpectedCall },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "./normalize-task-input": { normalizeTaskInput: (input) => input },
  });

  assert.deepEqual(await resolveActAsBoards(7, { comment_id: 5 }), [15]);
  assert.deepEqual(await resolveActAsBoards(7, { decision_request_id: 6 }), [16]);

  assertJoinedOnce(comment.queries);
  assertJoinedOnce(decision.queries);
  const task = { status: { not: "Deleted" }, project: { ownerId: 7 } };
  assert.deepEqual(comment.queries[0].where, { id: 5, task });
  assert.deepEqual(decision.queries[0].where, { id: 6, task });
});

test("reacting to a comment joins the ticket it belongs to", async () => {
  const { queries, read } = recordingRead({
    id: 5,
    taskId: 42,
    creatorId: 7,
    text: "Hello",
    task: { projectId: 15, uniqueIndex: 9 },
  });
  const writes = [];
  const { POST } = loadModule("src/app/api/mcp/comments/[comment_id]/reactions/route.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({ user: { id: 7 }, agentId: null, teamScope: null }),
    },
    "@/lib/mcp/agents/scopes": { requireRole: unexpectedCall },
    "@/lib/mcp/listParams": listParams,
    "@/lib/prisma": { default: { comment: { findUnique: read }, $transaction: async (work) => work({}) } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/mcp/tasks/resolveTask": {
      findTaskByIdentifier: async () => ({ id: 42 }),
      taskIdentifierErrorResponse: () => null,
    },
    "@/lib/mcp/comments/reactionLock": { lockCommentReactions: async () => undefined },
    "@/lib/mcp/comments/reactionStore": {
      writeCommentReaction: async (_tx, write) => {
        writes.push(write);
        return { wasActive: false, reaction: null, reactions: [] };
      },
    },
    "@/lib/mcp/comments/reactionResponse": { mapReactionWriteResult: (result) => result },
    "@/lib/mcp/comments/visibleReactionAgents": { loadVisibleReactionAgents: unexpectedCall },
    "@/lib/agentWebhooks/commentReaction": {
      persistCommentReactionWebhook: unexpectedCall,
      prepareCommentReactionWebhook: async () => null,
    },
    "@/lib/agentWebhooks/outbox": { publishAgentWebhookDeliveries: async () => undefined },
    "@/lib/realtime/server": { broadcastTaskComment: async () => undefined },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: unexpectedCall },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: unexpectedCall },
  });

  const response = await POST(jsonRequest("POST", { emoji: "👍", active: true }), {
    params: Promise.resolve({ comment_id: "5" }),
  });

  assert.equal(response.status, 200);
  assert.equal((await response.json()).changed, true);
  assert.deepEqual(writes, [{ commentId: 5, taskId: 42, userId: 7, agent: null, emoji: "👍", active: true }]);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: 5, task: { project: { ownerId: 7 } } });
});

test("releasing a flag on a QA pass joins the comment with its ticket", async () => {
  const key = "htpr-9914-release-test";
  const createdAt = new Date("2026-12-03T10:00:00Z");
  const evidence = recordingRead({
    id: 123,
    taskId: 900,
    text: "QA pass: verified live",
    commentText: null,
    creatorId: 6,
    agentId: "runner",
    agentDisplayName: null,
    createdAt,
    editedAt: null,
    editedByUserId: null,
    editedByAgentId: null,
    task: { id: 900, section: "QA", blockerCommentId: null, waitingOnUserId: null, waitingOnAgentId: null },
  });
  const tx = {
    $queryRaw: async () => [{ id: 123 }],
    featureFlag: { findUnique: async () => ({ mode: "OWNER_AND_QA", updatedAt: new Date("2026-12-02T00:00:00Z") }) },
    featureFlagChange: { findFirst: async () => null },
    comment: {
      findFirst: async (query) => (query.select.task ? evidence.read(query) : { taskId: 900 }),
      findMany: async () => [],
    },
  };
  const { PATCH } = loadModule("src/app/api/mcp/flags/route.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => undefined },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/flags": {
      ...stubFlags(),
      FEATURE_FLAG_KEYS: [key],
      FEATURE_FLAG_MODES: ["OFF", "OWNER_ONLY", "OWNER_AND_QA", "EVERYONE"],
      FEATURE_FLAG_OWNER_USER_ID: 6,
      FeatureFlagInputError: class extends Error {},
      FeatureFlagApprovalError: class extends Error {},
      defaultFeatureFlagMode: () => "OWNER_AND_QA",
      setFeatureFlagMode: async (flagKey, mode, _actor, verify) => {
        await verify(tx);
        return { key: flagKey, mode, lastChange: { oldMode: "OWNER_AND_QA" } };
      },
    },
    "@/lib/flags/definitions": {
      FEATURE_FLAG_DEFINITIONS: [{ key, shippedOn: "2026-12-01", releaseRisk: { risk: "small", reason: "Small change" } }],
    },
    "@/lib/flags/managerLease": {
      MANAGER_GRANT_HEADER: "x-manager-grant",
      isManagerClassAgentName: () => false,
      requireCurrentManagerGrant: unexpectedCall,
    },
    "@/lib/flags/agentOffUndo": { undoesAgentOff: unexpectedCall },
    "@/lib/flags/agentAuthorization": { authorize: async () => ({ user: { id: 6 }, agentId: "runner" }) },
    "@/lib/mcp/comments/reactionLock": { lockCommentReactions: async () => undefined },
    "@/lib/prisma": { default: { agent: { findUniqueOrThrow: async () => ({ displayName: "Runner" }) } } },
    "@/lib/realtime/server": { broadcastFeatureFlagsChange: async () => undefined },
  });

  const response = await PATCH(
    jsonRequest("PATCH", {
      key,
      mode: "EVERYONE",
      qaPass: "https://app.hypertask.ai/detail/project-15/9914#comment-123",
    }),
  );

  assert.equal(response.status, 200);
  assert.equal((await response.json()).flag.mode, "EVERYONE");
  assertJoinedOnce(evidence.queries);
  assert.equal(evidence.queries[0].where.id, 123);
  assert.equal(evidence.queries[0].where.editedAt, null);
});

test("pinning a comment joins the ticket board it saves against", async () => {
  const { queries, read } = recordingRead({ id: 5, taskId: 42, task: { projectId: 15 } });
  const saves = [];
  const { POST } = loadModule("src/lib/mcp/operations/comments/[comment_id]/pin/operation.ts", {
    "@/lib/mcp/listParams": listParams,
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/prisma": { default: { comment: { findFirst: read } } },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/utils/controllers/savedContent/toggleSavedContent": {
      toggleSavedContent: async (save) => {
        saves.push(save);
        return { status: 200 };
      },
    },
  });

  const response = await POST(jsonRequest("POST"), { params: Promise.resolve({ comment_id: "5" }) });

  assert.deepEqual(await response.json(), { success: true, state: "pinned" });
  assert.deepEqual(saves, [{ commentId: 5, taskId: 42, projectId: 15, userId: 7, agentId: null, type: "Public" }]);
  assertJoinedOnce(queries);
});

test("marking a room message handled joins the message room", async () => {
  const { queries, read } = recordingRead({ message: { roomId: "room-1", taskId: null } });
  const rooms = [];
  const handled = [];
  const { POST } = loadModule("src/app/api/mcp/chat/rooms/messages/[messageId]/handled/route.ts", {
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: "agent-1", teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/prisma": { default: { agentRoomDelivery: { findUnique: read } } },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: unexpectedCall },
    "@/lib/agents/roomAccess": {
      loadAgentTokenRoom: async (roomId) => {
        rooms.push(roomId);
        return { id: roomId };
      },
    },
    "@/lib/agents/roomService": { markAgentRoomMessageHandled: async ({ messageId }) => handled.push(messageId) },
  });

  const response = await POST(jsonRequest("POST"), { params: Promise.resolve({ messageId: "message-1" }) });

  assert.deepEqual(await response.json(), { success: true });
  assert.deepEqual(rooms, ["room-1"]);
  assert.deepEqual(handled, ["message-1"]);
  assertJoinedOnce(queries);
});

test("personal AI usage joins each team with its owner and members", async () => {
  const { queries, read } = recordingRead([
    { id: "team-1", title: "Work", googleAccountId: "account-1", googleAccount: { userId: 8 }, members: [{ userId: 7 }] },
    { id: "team-2", title: "Other", googleAccountId: "account-2", googleAccount: { userId: 9 }, members: [] },
  ]);
  const { GET } = loadModule("src/app/api/settings/ai-usage/personal/all/route.ts", {
    "@/app/api/ai/_lib/planAllowancePolicy": { resolveTeamAllowancePolicy: async () => ({ mode: "plan", monthlyUsd: 10 }) },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async () => ({ source: "managed", apiKey: "key" }) },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 7, accountId: null }) },
    "@/lib/prisma": { default: { team: { findMany: read } } },
    "../../gatewayUsage": {
      computePersonalTeamSharePct: async ({ memberIds }) => ({ memberCount: memberIds.length, userSharePct: 25 }),
    },
    "@/app/api/ai/_lib/planGate": { storePlanIdForProject: unexpectedCall },
    "@/lib/aiAllowancePolicy": { teamAiAllowanceUsd: unexpectedCall },
  });

  const { teams } = await (await GET()).json();

  assert.deepEqual(
    teams.map(({ teamId, memberCount, userSharePct }) => ({ teamId, memberCount, userSharePct })),
    [{ teamId: "team-1", memberCount: 2, userSharePct: 25 }],
  );
  assertJoinedOnce(queries);
});

test("creating a ticket from Slack joins the install with its team settings", async () => {
  const { queries, read } = recordingRead({
    id: "install-1",
    teamId: "team-1",
    defaultProjectId: 15,
    encryptedBotToken: "sealed",
    team: { aiProviderSettings: {} },
  });
  const replies = [];
  const { createSlackTaskFromThread } = loadModule("src/lib/slack/taskCreate.ts", {
    ai: {},
    "@/lib/planLimits": {},
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/lib/crypto/byokCipher": { decryptSecret: (value) => `open-${value}` },
    "@/lib/mcp/tasks/services": { createTask: unexpectedCall },
    "@/lib/mcp-server/utils/task-link": {},
    "@/lib/prisma": { default: { slackInstall: { findUnique: read } } },
    "@/lib/slack/api": { postSlackThreadReply: async (...args) => replies.push(args) },
    "@/lib/slack/idle": {},
    "@/lib/slack/rateLimit": { claimSlackActionCapacity: async () => false },
    "@/lib/slack/taskCreateIntent": {},
    "@/lib/slack/threadSummary": {},
    "@/lib/slack/userLink": { resolveSlackActor: unexpectedCall },
    "@/lib/systemModelLadder": {},
    "@/utils/helperFunctions/escapeHtml": {},
    "@/utils/controllers/projects/getAllIncludes": {},
  });

  await createSlackTaskFromThread({ channelId: "C1", slackTeamId: "T1", slackUserId: "U1", threadTs: "1.0" });

  assert.deepEqual(replies, [["open-sealed", "C1", "1.0", "Too many Slack actions. Try again in a minute."]]);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { slackTeamId: "T1" });
});

test("seat quantity joins owner, members and invites and counts each person once", async () => {
  const { queries, read } = recordingRead({
    totalSeats: 1,
    googleAccount: { userId: 7 },
    members: [
      { userId: 7, user: { email: "owner@example.test" } },
      { userId: 8, user: { email: "anna@example.test" } },
    ],
    projects: [{ invites: [{ emails: ["new@example.test"] }, { emails: ["Anna@example.test"] }] }],
  });
  const { resolveSeatQuantity } = loadModule("src/lib/resolveSeatQuantity.ts", {
    "@/lib/prisma": {
      default: { team: { findUnique: read }, user: { findUnique: async () => ({ email: "owner@example.test" }) } },
    },
  });

  assert.equal(await resolveSeatQuantity("team-1", 99), 3);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: "team-1" });
});
