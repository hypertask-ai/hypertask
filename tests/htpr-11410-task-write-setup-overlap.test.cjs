const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const human = { userId: 7, teamScope: null, source: "better-auth" };
const agent = { ...human, agentId: "agent-a" };

function harness({ scopeGate, prepareGate, sessionUser = null } = {}) {
  const events = [];
  const scopeCalls = [];
  const operations = [];
  const logged = [];
  const { taskWriteHandler, taskWriteRoute } = load("src/lib/api/task-writes/route.ts", {
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (_request, run) => run(),
      prepareAgentScope: async (...args) => {
        scopeCalls.push(args);
        events.push("scope");
        await scopeGate?.promise;
      },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => sessionUser },
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliAuthorization: (...args) => logged.push(args) },
  });
  const route = (options = {}) => taskWriteRoute({
    schema: { safeParse: (data) => ({ success: true, data }) },
    validationMessage: "Invalid",
    prepare: async (session) => {
      events.push("prepare");
      await prepareGate?.promise;
      return { actorFor: session.userId };
    },
    operation: async (_body, actor) => {
      operations.push(actor);
      return Response.json({ ok: true });
    },
    ...options,
  });
  return { taskWriteHandler, route, events, scopeCalls, operations, logged };
}

const request = (body) => ({ headers: new Headers(), json: async () => body });

function pagesResponse() {
  return {
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

for (const first of ["auth", "route"]) {
  test(`the handler starts auth and route loading together when ${first} finishes first`, async () => {
    const { taskWriteHandler } = harness();
    const gates = { auth: Promise.withResolvers(), route: Promise.withResolvers() };
    const started = [];
    const sessions = [];
    const handler = taskWriteHandler({ POST: () => { started.push("route"); return gates.route.promise; } }, {
      authenticate: () => { started.push("auth"); return gates.auth.promise; },
    });
    const res = pagesResponse();
    const pending = handler({ method: "POST", headers: {}, body: {} }, res);
    await settle();
    assert.deepEqual(started.sort(), ["auth", "route"]);
    const finish = {
      auth: () => gates.auth.resolve(human),
      route: () => gates.route.resolve(async (_request, session) => { sessions.push(session); return Response.json({ ok: true }); }),
    };
    finish[first]();
    await settle();
    assert.deepEqual(sessions, []);
    finish[first === "auth" ? "route" : "auth"]();
    await pending;
    assert.deepEqual(sessions, [human]);
    assert.deepEqual([res.statusCode, res.body], [200, { ok: true }]);
  });
}

test("a route load failure still surfaces and logs the CLI session as a 500", async () => {
  const { taskWriteHandler, logged } = harness();
  const auth = Promise.withResolvers();
  const failure = new Error("route load failed");
  const session = { ...human, source: "cli-bearer" };
  const handler = taskWriteHandler({ POST: async () => { throw failure; } }, { authenticate: () => auth.promise });
  const rejected = assert.rejects(handler({ method: "POST", headers: {}, url: "/api/x", body: {} }, pagesResponse()), failure);
  await settle();
  auth.resolve(session);
  await rejected;
  assert.deepEqual(logged, [[session, "task-write", 500, { url: "/api/x", method: "POST" }]]);
});

test("a signed-in agent write prepares scope and actor together and waits for both", async () => {
  const scopeGate = Promise.withResolvers();
  const prepareGate = Promise.withResolvers();
  const h = harness({ scopeGate, prepareGate });
  const pending = h.route()(request({ agentId: "agent-a" }), agent);
  await settle();
  assert.deepEqual([...h.events].sort(), ["prepare", "scope"]);
  prepareGate.resolve();
  await settle();
  assert.deepEqual(h.operations, []);
  scopeGate.resolve();
  assert.equal((await pending).status, 200);
  assert.deepEqual(h.operations, [{ actorFor: 7 }]);
  assert.deepEqual(h.events.filter((event) => event === "prepare"), ["prepare"]);
  assert.deepEqual(h.scopeCalls, [[7, "agent-a"]]);
});

for (const { name, session, sessionUser, options, expected } of [
  { name: "a body agent the session did not name", session: human, expected: [[7, undefined], [7, "agent-a"]] },
  { name: "a session looked up by the route", sessionUser: agent, expected: [[7, "agent-a"]] },
  { name: "a matching agent validated before auth", session: agent, options: { validateBeforeAuth: true }, expected: [[7, "agent-a"]] },
]) {
  test(`agent scope is prepared as needed for ${name}`, async () => {
    const h = harness({ sessionUser });
    const response = await h.route(options)(request({ agentId: "agent-a" }), session);
    assert.equal(response.status, 200);
    assert.deepEqual(h.scopeCalls, expected);
    assert.deepEqual(h.operations, [{ actorFor: 7 }]);
    assert.equal(h.events.filter((event) => event === "prepare").length, 1);
  });
}
