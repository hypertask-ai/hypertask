const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = async () => { for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve)); };
const now = new Date("2026-12-31T12:00:00.000Z");

function harness({ exchangeTurns = 0, turnsUsed = 0, bot = { agentId: "product" }, failures = {}, taskId = 9 } = {}) {
  const calls = [];
  const waiting = [];
  const call = (name, value) => async () => {
    calls.push(name);
    await new Promise((resolve) => waiting.push(resolve));
    if (failures[name]) throw new Error(failures[name]);
    return value;
  };
  const immediate = (value) => async () => value;
  const createMessage = async ({ data }) => {
    const name = data.authorUserId || data.authorAgentId ? "message" : `notice:${data.content}`;
    return call(name, { id: "new", stoppedAt: null, ...data })();
  };
  const tx = {
    $queryRaw: immediate([{ id: "room", projectId: 15, dailyTurnBudget: 50 }]),
    agentRoomMessage: {
      findFirst: async ({ where }) => where.id ? { exchangeId: "exchange" } : null,
      count: ({ where }) => where.exchangeId ? call("exchangeTurns", exchangeTurns)() : call("turnsUsed", turnsUsed)(),
      create: createMessage,
      updateMany: immediate({ count: 1 }),
    },
    agentRoomDelivery: {
      findUnique: immediate({ id: "delivery", handledAt: null, message: { id: "parent", roomId: "room", exchangeId: "exchange", botTurnDepth: 0, stoppedAt: null, taskId } }),
      create: call("deliveryCreate"),
      update: call("deliveryUpdate"),
      updateMany: async ({ where }) => where.messageId ? { count: 1 } : call("closePending")(),
      createMany: call("route"),
    },
    task: { findFirst: call("task", { id: 9, ticketNumber: "HTPR-9", title: "Work" }) },
    member: {
      findFirst: call("productBot", bot),
      findMany: call("boardAgents", [{ agent: { id: "dev", displayName: "Dev 2" } }]),
    },
    agentRun: { create: call("run") },
    agentRoom: { update: call("room") },
  };
  const service = loadModule("src/lib/agents/roomService.ts", {
    "@/lib/prisma": { default: { $transaction: (run) => run(tx) } },
  });
  const waves = async (promise) => {
    const outcome = promise.then((value) => ({ value }), (error) => ({ error }));
    const seen = [];
    for (await settle(); waiting.length; await settle()) {
      seen.push(calls.splice(0).sort());
      waiting.splice(0).forEach((resolve) => resolve());
    }
    return { seen, ...(await outcome) };
  };
  return {
    human: () => waves(service.createHumanAgentRoomMessage({ roomId: "room", userId: 7, text: "Do HTPR-9", now })),
    reply: (text = "Dev 2, go") => waves(service.createAgentRoomReply({ roomId: "room", agentId: "product", text, replyToMessageId: "parent", now })),
    stop: () => waves(service.stopAgentRoomTurn({ roomId: "room", messageId: "parent", now })),
  };
}

const replyReads = ["exchangeTurns", "task", "turnsUsed"];

test("a human message overlaps its reads and then its delivery and room writes", async () => {
  const { seen, value } = await harness().human();
  assert.deepEqual(seen, [["productBot", "task", "turnsUsed"], ["message"], ["deliveryCreate", "room"]]);
  assert.equal(value.content, "Do HTPR-9");
});

test("a human message keeps its error precedence", async () => {
  const failures = { productBot: "bot", task: "task" };
  assert.equal((await harness({ turnsUsed: 50, bot: null, failures: { task: "task" } }).human()).error.status, 429);
  assert.equal((await harness({ turnsUsed: 50, failures }).human()).error.status, 429);
  assert.equal((await harness({ failures: { ...failures, turnsUsed: "turns" } }).human()).error.message, "turns");
  assert.equal((await harness({ failures }).human()).error.message, "bot");
  assert.equal((await harness({ bot: null, failures: { task: "task" } }).human()).error.status, 409);
  assert.equal((await harness({ failures: { deliveryCreate: "delivery", room: "room" } }).human()).error.message, "delivery");
});

test("a routed reply overlaps its reads, follow-up queries and final writes", async () => {
  const { seen, value } = await harness().reply();
  assert.deepEqual(seen, [replyReads, ["message"], ["boardAgents", "deliveryUpdate", "run"], ["room", "route"]]);
  assert.deepEqual(value.routedTo, ["dev"]);
  assert.deepEqual((await harness({ taskId: null }).reply("All done")).seen, [["exchangeTurns", "turnsUsed"], ["message"], ["boardAgents", "deliveryUpdate"], ["room"]]);
});

test("a reply that reaches a limit skips board agents and overlaps the closing writes", async () => {
  for (const [limits, notice] of [[{ exchangeTurns: 2 }, "Bot exchange limit reached. Continue this work on the ticket."], [{ turnsUsed: 49 }, "Daily room turn budget reached. Continue tomorrow."]]) {
    const { seen, value } = await harness(limits).reply();
    assert.deepEqual(seen, [replyReads, ["message"], ["deliveryUpdate", "run"], ["closePending", `notice:${notice}`, "room"]]);
    assert.deepEqual(value.routedTo, []);
  }
});

test("a reply keeps its error precedence", async () => {
  assert.equal((await harness({ exchangeTurns: 3, failures: { turnsUsed: "turns", task: "task" } }).reply()).error.status, 409);
  assert.equal((await harness({ turnsUsed: 50, failures: { task: "task" } }).reply()).error.status, 429);
  assert.equal((await harness({ failures: { turnsUsed: "turns", task: "task" } }).reply()).error.message, "turns");
  assert.equal((await harness({ failures: { run: "run", boardAgents: "agents" } }).reply()).error.message, "run");
});

test("stopping a turn overlaps the stopped message and room update", async () => {
  assert.deepEqual(await harness().stop(), { seen: [["notice:Turn stopped", "room"]], value: true });
});
