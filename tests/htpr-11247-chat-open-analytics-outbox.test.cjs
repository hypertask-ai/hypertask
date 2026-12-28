const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));

function loadChat({ accessOk = true } = {}) {
  const calls = { teams: 0, access: [], participants: [], created: [] };
  const { openAgentChat } = loadModule("src/lib/agents/chatService.ts", {
    "@/lib/prisma": { default: {
      agent: { findFirst: async () => ({ id: "agent", displayName: "Writer", userId: 6, crossTeamHomeTeamId: null }) },
      chatSession: {
        findUnique: async () => ({ id: "default-session" }),
        upsert: async ({ create }) => { calls.created.push(create); return { id: "new-session", teamId: create.teamId }; },
      },
    } },
    "@/lib/ids": {
      parseUserId: (value) => ({ ok: true, value }),
      parseAgentId: (value) => ({ ok: true, value }),
    },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/utils/controllers/agents/boardMembers": {
      getAgentTeamIds: async () => { calls.teams += 1; return new Map([["agent", "team"]]); },
    },
    "./chatAccess": {
      loadSidebarChatAgent: async () => ({ id: "agent" }),
      loadUserAgentChatSession: async ({ sessionId }) => { calls.access.push(sessionId); return { ok: accessOk, agentId: "agent" }; },
      ensureChatParticipant: async (...args) => { calls.participants.push(args); },
      userTeamIds: async () => [],
    },
  });
  return { calls, open: (options) => openAgentChat({ userId: 6, agentId: "agent", sidebarProjectId: 15, ...options }) };
}

test("opening an existing sidebar chat checks access once and creates nothing", async () => {
  const { calls, open } = loadChat();
  assert.deepEqual(await open(), { ok: true, session: { id: "default-session" } });
  assert.deepEqual(calls.access, ["default-session"]);
  assert.deepEqual(calls.participants, [["default-session", 6]]);
  assert.deepEqual(calls.created, []);
});

test("a new sidebar chat still checks the default session and keeps its team", async () => {
  const { calls, open } = loadChat();
  assert.deepEqual(await open({ newSession: true }), { ok: true, session: { id: "new-session" } });
  assert.deepEqual(calls.access, ["default-session", "new-session"]);
  assert.equal(calls.created.length, 1);
  assert.equal(calls.created[0].teamId, "team");
  assert.notEqual(calls.created[0].agentSessionKey, "default");
  assert.deepEqual(calls.participants, [["new-session", 6]]);
});

test("the owner opening a chosen session skips the team lookup but not the access check", async () => {
  const { calls, open } = loadChat();
  assert.deepEqual(await open({ sessionId: "chosen" }), { ok: true, session: { id: "chosen" } });
  assert.deepEqual([calls.teams, calls.access, calls.participants], [0, ["chosen"], [["chosen", 6]]]);
});

test("a refused session is denied without joining or creating a chat", async () => {
  for (const options of [{}, { newSession: true }, { sessionId: "chosen" }]) {
    const { calls, open } = loadChat({ accessOk: false });
    assert.equal((await open(options)).ok, false);
    assert.deepEqual([calls.participants, calls.created], [[], []]);
  }
});

for (const outboxEnabled of [true, false]) {
  test(`analytics lookups overlap and deliver through the ${outboxEnabled ? "outbox" : "direct"} path`, async () => {
    const started = [];
    const user = Promise.withResolvers();
    const eligible = Promise.withResolvers();
    const sent = { direct: [], outbox: [], logs: [] };
    const tx = {
      $executeRaw: async () => 1,
      logs: { findFirst: async () => null, create: async ({ data }) => { sent.logs.push(data.log); } },
      analyticsOutbox: { findUnique: async () => null, create: async ({ data }) => data },
    };
    const { captureAnalyticsOccurrence } = loadModule("src/lib/telemetry/analyticsOccurrences.ts", {
      "@prisma/client": { LogType: { Signup: "Signup" }, Status: { Normal: "Normal" }, Prisma: {} },
      "@/lib/prisma": { default: {
        user: { findUnique: () => { started.push("category"); return user.promise; } },
        $transaction: async (run) => run(tx),
      } },
      "./accountCategory": { accountCategory: () => "customer" },
      "./signupAnalytics": { postHogClient: () => ({ captureImmediate: async (row) => { sent.direct.push(row); } }) },
      "./analyticsOutbox": {
        isAnalyticsOutboxEnabled: () => { started.push("eligibility"); return eligible.promise; },
        deliverAnalyticsOutbox: async (row) => { sent.outbox.push(row); },
      },
    });
    const capture = captureAnalyticsOccurrence(6, "saved_work", "marker", { source: "server" });
    await tick();
    assert.deepEqual(started.sort(), ["category", "eligibility"]);
    assert.deepEqual(sent, { direct: [], outbox: [], logs: [] });
    user.resolve({ id: 6, uid: "u", email: "person@example.invalid" });
    eligible.resolve(outboxEnabled);
    await capture;
    const [used, unused] = outboxEnabled ? [sent.outbox, sent.direct] : [sent.direct, sent.outbox];
    assert.deepEqual([used.length, unused.length, sent.logs], [1, 0, ["marker"]]);
    assert.equal(used[0].event, "saved_work");
    assert.deepEqual(used[0].properties, { source: "server", account_category: "customer" });
  });
}
