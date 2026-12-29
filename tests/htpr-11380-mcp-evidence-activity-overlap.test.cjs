const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const down = new Error("lookup down");
const context = { user: { id: 6 }, agentId: "agent-1", teamScope: null };
const routeWrapper = {
  wrapMcpRoute: (handler) => handler,
  checkMcpRouteRateLimit: async () => null,
  validateMcpRouteAuth: async () => context,
};

function evidenceRoute(t) {
  t.mock.method(console, "error", () => {});
  const lookups = [];
  const evidenceReads = [];
  const created = [];
  const route = loadModule("src/app/api/mcp/tasks/evidence/route.ts", {
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": routeWrapper,
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: async (_options, run) => run() },
    "@/lib/mcp/tasks/resolveTask": {
      findTaskByIdentifier: (_user, options) => {
        const gate = Promise.withResolvers();
        lookups.push({ options, gate });
        return gate.promise;
      },
      taskIdentifierErrorResponse: (error) => (error.refusal ? Response.json({ error: error.refusal }, { status: 400 }) : null),
    },
    "@/lib/prisma": { default: { taskEvidence: {
      findMany: async ({ where }) => { evidenceReads.push(where.taskId); return []; },
      create: async ({ data }) => { created.push(data.taskId); return { id: 1 }; },
    } } },
  });
  const url = "http://mcp.test/api/mcp/tasks/evidence";
  const get = (query) => route.GET({ nextUrl: new URL(`${url}?${query}`) });
  const post = (body) => route.POST({ nextUrl: new URL(url), json: async () => body });
  return { get, post, lookups, evidenceReads, created };
}

const byId = { task_id: 42, ticket_number: null, unique_index: null, project_id: 15 };
const byBoardNumber = { unique_index: 42, project_id: 15 };

for (const [method, status] of [["get", 200], ["post", 201]]) {
  test(`evidence ${method} starts both lookups together and falls back to the board number`, async (t) => {
    const f = evidenceRoute(t);
    const pending = f[method](method === "get" ? "task_id=42&project_id=15" : { task_id: 42, project_id: 15, summary: "proof" });
    await tick();
    assert.deepEqual(f.lookups.map(({ options }) => options), [byId, byBoardNumber]);
    f.lookups[1].gate.resolve({ id: 900, projectId: 15 });
    await tick();
    assert.deepEqual([f.evidenceReads, f.created], [[], []]);
    f.lookups[0].gate.resolve(null);
    assert.equal((await pending).status, status);
    assert.deepEqual(method === "get" ? f.evidenceReads : f.created, [900]);
  });
}

test("evidence keeps the ambiguity, match and not found outcomes", async (t) => {
  for (const [task, boardTask, status, reads] of [
    [{ id: 42 }, { id: 900 }, 400, []],
    [{ id: 42 }, { id: 42 }, 200, [42]],
    [{ id: 42 }, null, 200, [42]],
    [null, null, 404, []],
  ]) {
    const f = evidenceRoute(t);
    const pending = f.get("task_id=42&project_id=15");
    await tick();
    f.lookups[0].gate.resolve(task);
    f.lookups[1].gate.resolve(boardTask);
    const response = await pending;
    assert.equal(response.status, status);
    assert.deepEqual(f.evidenceReads, reads);
    if (status === 400) assert.match((await response.json()).error, /different task id and board number/);
  }
});

test("evidence reports the task id lookup error before the board number error", async (t) => {
  const f = evidenceRoute(t);
  const pending = f.get("task_id=42&project_id=15");
  await tick();
  f.lookups[1].gate.reject(down);
  await tick();
  f.lookups[0].gate.reject(Object.assign(new Error("refused"), { refusal: "task_id refused" }));
  const response = await pending;
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "task_id refused" });
});

test("evidence runs one lookup for every other identifier", async (t) => {
  for (const query of [
    "task_id=42",
    "ticket_number=HTPR-1",
    "unique_index=9&project_id=15",
    "task_id=42&project_id=15&ticket_number=HTPR-1",
    "task_id=42&project_id=15&unique_index=9",
  ]) {
    const f = evidenceRoute(t);
    const pending = f.get(query);
    await tick();
    assert.equal(f.lookups.length, 1, query);
    f.lookups[0].gate.resolve({ id: 42 });
    assert.equal((await pending).status, 200);
    assert.equal(f.lookups.length, 1, query);
  }
});

function activityRoute(t) {
  t.mock.method(console, "error", () => {});
  const started = [];
  const sessionReads = [];
  const gates = { agent: Promise.withResolvers(), scope: Promise.withResolvers() };
  const start = (name) => { started.push(name); return gates[name].promise; };
  const { POST } = loadModule("src/app/api/mcp/chat/activity/route.ts", {
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: class extends Error {} },
    "@/lib/mcp/routeWrapper": routeWrapper,
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: () => start("scope") },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
    "@/lib/prisma": { default: {
      agent: { findFirst: () => start("agent") },
      chatSession: {
        findFirst: async ({ where }) => { sessionReads.push(where); return { id: "session-1" }; },
        update: async () => ({}),
      },
      chatMessage: { createMany: async () => ({ count: 1 }) },
    } },
  });
  const send = (body = { text: "Quiet tick", clientMessageId: "20261229T000000Z" }) => POST({ json: async () => body });
  return { send, started, gates, sessionReads };
}

test("activity starts the agent and scope lookups together and reads the session after both", async (t) => {
  const f = activityRoute(t);
  const pending = f.send();
  await tick();
  assert.deepEqual(f.started, ["agent", "scope"]);
  f.gates.agent.resolve({ id: "agent-1", userId: 6 });
  await tick();
  assert.deepEqual(f.sessionReads, []);
  f.gates.scope.resolve({ teamId: 3 });
  assert.equal((await pending).status, 200);
  assert.deepEqual(f.sessionReads, [{ userId: 6, agentId: "agent-1", teamId: 3 }]);
});

test("activity returns the agent 404 first and never reads a session without scope", async (t) => {
  for (const [agent, status, error] of [
    [null, 404, "Agent not found"],
    [{ id: "agent-1", userId: 6 }, 500, "Failed to add chat activity"],
  ]) {
    const f = activityRoute(t);
    const pending = f.send();
    await tick();
    f.gates.scope.reject(down);
    f.gates.agent.resolve(agent);
    const response = await pending;
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { success: false, error });
    assert.deepEqual(f.sessionReads, []);
  }
});
