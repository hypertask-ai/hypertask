const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const ID_ONLY = { id: true };
const CLAIM = { userId: 42, eventType: "agent_connected_email" };

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({
  email = "fixture@example.test",
  choice = async () => ({ log: "onboarding_ai_choice:codex" }),
  board = async () => ({ id: 7 }),
  claim = async () => ({ id: "event-1" }),
} = {}) {
  const calls = { started: [], claims: [], updates: [], logs: [], sends: [] };
  const prisma = {
    logs: {
      findFirst: async ({ where }) => {
        if (where.OR) return { id: 1, log: "mcp_connected", createdAt: new Date(1000) };
        calls.started.push("choice");
        return choice();
      },
      create: async (query) => {
        calls.logs.push(query);
        return { id: 2 };
      },
    },
    user: { findUnique: async () => ({ email }) },
    project: {
      findFirst: async () => {
        calls.started.push("board");
        return board();
      },
    },
    webhookEvent: {
      create: async (query) => {
        calls.claims.push(query);
        return claim();
      },
      update: async (query) => {
        calls.updates.push(query);
        return { id: "event-1" };
      },
    },
  };
  const connection = loadModule("src/lib/onboarding/agentConnection.ts", {
    "@prisma/client": { LogType: { Signup: "Signup" }, Status: { Normal: "Normal" } },
    "@/lib/prisma": { default: prisma },
    "@/lib/email/sendEmail": { sendEmail: async (message) => { calls.sends.push(message); } },
    "@/lib/onboarding/emails/agentConnected": {
      renderAgentConnectedEmail: (client, boardId) => ({ subject: "Connected", html: `${client}:${boardId}` }),
    },
    "@/lib/telemetry/activationAnalytics": { trackActivation: async () => {} },
  });
  return { calls, connection };
}

test("the client and board reads overlap and both finish before the email is claimed", async () => {
  const choice = deferred();
  const board = deferred();
  const { calls, connection } = harness({ choice: () => choice.promise, board: () => board.promise });
  const sending = connection.sendFirstAgentConnectedEmail(42, 1);
  await settle();
  assert.deepEqual([...calls.started].sort(), ["board", "choice"]);
  board.resolve({ id: 7 });
  await settle();
  assert.equal(calls.claims.length, 0);
  choice.resolve({ log: "onboarding_ai_choice:codex" });
  await sending;
  assert.equal(calls.sends.length, 1);
  assert.equal(calls.sends[0].html, "Codex:7");
});

test("a user without an email starts neither read", async () => {
  const { calls, connection } = harness({ email: null });
  await connection.sendFirstAgentConnectedEmail(42, 1);
  assert.deepEqual(calls.started, []);
  assert.equal(calls.claims.length, 0);
  assert.equal(calls.sends.length, 0);
});

test("the email claim and its success update return only the id", async () => {
  const { calls, connection } = harness();
  await connection.sendFirstAgentConnectedEmail(42, 1);
  assert.deepEqual(calls.claims, [{ data: CLAIM, select: ID_ONLY }]);
  assert.deepEqual(calls.updates, [{
    where: { userId_eventType: CLAIM },
    data: { success: true },
    select: ID_ONLY,
  }]);
});

test("a duplicate claim sends nothing", async () => {
  const { calls, connection } = harness({
    claim: async () => { throw Object.assign(new Error("Duplicate"), { code: "P2002" }); },
  });
  await connection.sendFirstAgentConnectedEmail(42, 1);
  assert.equal(calls.claims.length, 1);
  assert.equal(calls.sends.length, 0);
  assert.equal(calls.updates.length, 0);
});

test("a failed board read neither claims nor sends", async (t) => {
  t.mock.method(console, "error", () => {});
  const { calls, connection } = harness({ board: async () => { throw new Error("Board read failed"); } });
  await assert.doesNotReject(connection.sendFirstAgentConnectedEmail(42, 1));
  assert.equal(calls.claims.length, 0);
  assert.equal(calls.sends.length, 0);
});

test("dismissing the card returns only the id", async () => {
  const { calls, connection } = harness();
  assert.equal(await connection.dismissAgentConnectCard(42), undefined);
  assert.deepEqual(calls.logs, [{
    data: { LoggedById: 42, log: "agent_connect_dismissed", type: "Signup", status: "Normal" },
    select: ID_ONLY,
  }]);
});
