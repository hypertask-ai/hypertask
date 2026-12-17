const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const policy = {
  AGENT_ROOM_BOT_TURN_LIMIT: 10,
  mentionedRoomAgents: () => [],
  nextRoomBotDepth: (depth) => depth + 1,
  roomBudgetWindow: () => ({ start: new Date(0), end: new Date(1) }),
};
const load = (prisma) => loadModule("src/lib/agents/roomService.ts", {
  "@/lib/prisma": { default: prisma },
  "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  "@/lib/agents/roomPolicy": policy,
});

test("listAgentRoom joins all relational reads", async () => {
  const calls = {};
  const record = (name) => async (args) => {
    calls[name] = args;
    if (name === "room") return { id: "room-1", projectId: 15, dailyTurnBudget: 50, project: { id: 15, name: "Board", title: null } };
    if (name === "count") return 0;
    return [];
  };
  const { listAgentRoom } = load({
    agentRoom: { findUnique: record("room") },
    agentRoomMessage: { findMany: record("messages"), count: record("count") },
    member: { findMany: record("members") },
    agentRoomDelivery: { findMany: record("deliveries") },
  });
  const result = await listAgentRoom("room-1", new Date("2026-10-01T12:00:00.000Z"));
  assert.equal(result.room.id, "room-1");
  for (const name of ["room", "messages", "members", "deliveries"]) assert.equal(calls[name].relationLoadStrategy, "join", name);
});

test("createAgentRoomReply joins its relational reads and create", async () => {
  const calls = { create: [] };
  const tx = {
    $queryRaw: async () => [{ id: "room-1", projectId: 15, dailyTurnBudget: 50 }],
    agentRoomMessage: {
      findFirst: async (args) => { calls.existing = args; return null; },
      count: async () => 0,
      create: async (args) => {
        calls.create.push(args);
        return {
          id: "m2", createdAt: new Date("2026-10-01T12:00:00.000Z"), stoppedAt: null, replyToMessageId: "m1",
          authorUserId: null, authorAgentId: "a1", exchangeId: "e1", botTurnDepth: 1, role: "assistant",
          content: args.data.content, roomId: "room-1", taskId: null, authorUser: null,
          authorAgent: { id: "a1", displayName: "Agent", photoURL: null }, task: null,
        };
      },
    },
    agentRoomDelivery: {
      findUnique: async (args) => {
        calls.delivery = args;
        return { id: "d1", handledAt: null, message: { id: "m1", roomId: "room-1", stoppedAt: null, botTurnDepth: 0, exchangeId: "e1", taskId: null } };
      },
      update: async () => ({}),
    },
    member: { findMany: async (args) => { calls.boardAgents = args; return []; } },
    agentRoom: { update: async () => ({}) },
  };
  const { createAgentRoomReply } = load({ $transaction: async (fn) => fn(tx) });
  const result = await createAgentRoomReply({ roomId: "room-1", agentId: "a1", text: "hello", replyToMessageId: "m1", now: new Date("2026-10-01T12:00:00.000Z") });
  assert.equal(result.duplicate, false);
  for (const name of ["existing", "delivery", "boardAgents"]) assert.equal(calls[name].relationLoadStrategy, "join", name);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].relationLoadStrategy, "join");
});
