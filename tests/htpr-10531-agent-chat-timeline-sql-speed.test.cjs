const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const defer = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

const projectWhere = { OR: [{ ownerId: 6 }] };

function loadActivity(db) {
  return load("src/lib/agents/agentChatActivity.ts", {
    "@prisma/client": {
      Prisma: {
        sql: (strings, ...values) =>
          strings.join("?") + values.map((value) => String(value)).join(","),
      },
    },
    "@/lib/prisma": { default: db },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) },
    "@/lib/agentRuns/model": { serializeAgentRunActivity: (row) => row },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => projectWhere,
    },
  });
}

function baseDb(overrides = {}) {
  const calls = { runs: [], activities: [], comments: [], raw: [] };
  const db = {
    agentRun: {
      findMany: async (args) => {
        calls.runs.push(args);
        return [];
      },
    },
    agentRunActivity: {
      findMany: async (args) => {
        calls.activities.push(args);
        return [];
      },
    },
    comment: {
      findMany: async (args) => {
        calls.comments.push(args);
        return [];
      },
    },
    ...overrides,
  };
  return { db, calls };
}

test("timeline skips comment reads when the agent has no involved tasks and joins run relations", async () => {
  const { db, calls } = baseDb({
    $queryRaw: async (sql) => {
      calls.raw.push(sql);
      return [];
    },
  });
  const server = loadActivity(db);

  const rows = await server.listAgentChatActivity(
    { agentId: "agent-1", sessionId: "session-1", userId: 6, limit: 10 },
    db,
  );

  assert.deepEqual(rows, []);
  assert.equal(calls.raw.length, 1);
  assert.match(calls.raw[0], /"AgentRun"/);
  assert.match(calls.raw[0], /"TaskSession"/);
  assert.match(calls.raw[0], /"Comment"/);
  assert.equal(calls.comments.length, 0);
  assert.equal(calls.runs[0].relationLoadStrategy, "join");
  assert.equal(calls.activities[0].relationLoadStrategy, "join");
});

test("timeline filters comments by involved task ids and joins timeline relations", async () => {
  const { db, calls } = baseDb({
    $queryRaw: async (sql) => {
      calls.raw.push(sql);
      return [{ id: 42 }, { id: 99 }];
    },
  });
  const server = loadActivity(db);

  await server.listAgentChatActivity(
    { agentId: "agent-1", sessionId: "session-1", userId: 6, limit: 10 },
    db,
  );

  assert.equal(calls.raw.length, 1);
  assert.equal(calls.comments.length, 1);
  const query = calls.comments[0];
  assert.equal(query.relationLoadStrategy, "join");
  assert.deepEqual(query.where.taskId, { in: [42, 99] });
  assert.equal(query.where.task.OR, undefined);
});

test("timeline falls back to task relation scoping without raw query support", async () => {
  const { db, calls } = baseDb();
  const server = loadActivity(db);

  await server.listAgentChatActivity(
    { agentId: "agent-1", sessionId: "session-1", userId: 6, limit: 10 },
    db,
  );

  assert.equal(calls.raw.length, 0);
  assert.equal(calls.comments.length, 1);
  const query = calls.comments[0];
  assert.equal(query.relationLoadStrategy, "join");
  assert.ok(Array.isArray(query.where.task.OR));
  assert.equal(query.where.task.OR.length, 3);
});

test("agent chat route starts the feature flag query before turn reconcile finishes", async () => {
  const order = [];
  const turn = defer();
  const flag = defer();
  let flagKey = null;
  const prisma = {
    chatMessage: { findMany: async () => [], count: async () => 0 },
    chatSessionParticipant: { findMany: async () => [] },
    agentWebhookSubscription: { findUnique: async () => null },
  };
  const route = load("src/app/api/agent-chat/[sessionId]/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      ensureChatParticipant: async () => ({
        draft: null,
        lastReadAt: new Date(),
        joinedAt: new Date(),
      }),
      loadUserAgentChatSession: async () => ({
        ok: true,
        agentId: "agent-1",
        session: {
          id: "session-1",
          agentId: "agent-1",
          agent: { heartbeatAt: null },
        },
        sharedConversationEnabled: true,
      }),
      sidebarChatProjectId: () => undefined,
    },
    "@/lib/agents/agentChatActivity": {
      listAgentChatActivity: async () => [],
    },
    "@/lib/flags": {
      isFeatureEnabled: (key) => {
        flagKey = key;
        order.push("flag");
        return flag.promise;
      },
    },
    "@/lib/agents/chatTicketProposal": {
      chatTicketProposalSelect: {},
      serializeChatTicketProposal: () => null,
    },
    "@/lib/agentRuns/model": {
      AGENT_CHAT_PARKED_MESSAGE: "parked",
      isAgentChatSystemMessage: () => false,
    },
    "@/lib/agentRuns/service": {
      readAgentChatTurn: async () => {
        order.push("turn");
        await turn.promise;
      },
    },
    "@/lib/agents/chatAvailability": { agentChatDeliveryMode: () => "polling" },
    "@/lib/flags/definitions/htpr-7742-agent-chat-all": {
      HTPR_7742_AGENT_CHAT_ALL_FLAG: "htpr-7742-agent-chat-all",
    },
  });

  const pending = route.GET(
    new Request("https://app.hypertask.ai/api/agent-chat/session-1"),
    { params: Promise.resolve({ sessionId: "session-1" }) },
  );
  await flush();

  assert.deepEqual(order, ["flag", "turn"]);
  assert.equal(flagKey, "htpr-7742-agent-chat-all");
  assert.equal(
    await Promise.race([
      pending.then(() => "settled"),
      flush().then(() => "pending"),
    ]),
    "pending",
  );

  turn.resolve();
  flag.resolve(false);
  const response = await pending;
  assert.equal(response.status, 200);
});

test("agent room reads join all four relational queries", async () => {
  const queries = {};
  const prisma = {
    agentRoom: {
      findUnique: async (args) => {
        queries.room = args;
        return {
          id: "room-1",
          projectId: 15,
          dailyTurnBudget: 50,
          project: { id: 15, name: "QA board", title: "QA board" },
        };
      },
    },
    agentRoomMessage: {
      findMany: async (args) => {
        queries.messages = args;
        return [];
      },
      count: async () => 0,
    },
    member: {
      findMany: async (args) => {
        queries.members = args;
        return [];
      },
    },
    agentRoomDelivery: {
      findMany: async (args) => {
        queries.deliveries = args;
        return [];
      },
    },
  };
  const service = loadModule("src/lib/agents/roomService.ts", {
    "@/lib/prisma": { default: prisma },
  });

  await service.listAgentRoom("room-1");

  assert.equal(queries.room.relationLoadStrategy, "join");
  assert.equal(queries.messages.relationLoadStrategy, "join");
  assert.equal(queries.members.relationLoadStrategy, "join");
  assert.equal(queries.deliveries.relationLoadStrategy, "join");
});
