const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const down = new Error("lookup down");

function gatedCalls(names) {
  const started = [];
  const gates = Object.fromEntries(names.map((name) => [name, Promise.withResolvers()]));
  const call = (name) => {
    started.push(name);
    return gates[name].promise;
  };
  return { started, gates, call };
}

function commentCreate() {
  const calls = gatedCalls(["scope", "user"]);
  const seen = { scope: [], bodyReads: 0 };
  let handler;
  loadModule("src/app/api/comments/create/route.ts", {
    "@/lib/api/task-writes/appRoute": {
      appTaskWriteHandlers: ({ POST }) => {
        handler = POST;
        return {};
      },
    },
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (_request, run) => run(),
      prepareAgentScope: (...args) => {
        seen.scope.push(args);
        return calls.call("scope");
      },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/mcp/operations/comments/agentChatterRouting": { parseCommentKind: () => undefined },
    "@/lib/mcp/operations/comments/agentLog": {},
    "@/lib/agents/writing": { AgentWritingError: class extends Error {} },
    "@/lib/media/inlineAgentImages.server": {},
    "@/lib/realtime/server": { broadcastTaskComment: async () => {} },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => ({ id: 1 }) },
    "@/lib/prisma": { default: { user: { findUnique: () => calls.call("user") } } },
  });
  const request = { headers: new Headers(), json: async () => { seen.bodyReads += 1; return {}; } };
  const send = async (session) => (await handler())(request, session);
  return { ...calls, seen, send };
}

test("comment create starts agent scope and user lookup together and refuses a missing user before the body", async () => {
  const { send, started, gates, seen } = commentCreate();
  const pending = send({ userId: 6, agentId: "agent-1" });
  await tick();
  assert.deepEqual(started, ["scope", "user"]);
  assert.deepEqual(seen.scope, [[6, "agent-1"]]);
  gates.user.resolve(null);
  gates.scope.resolve();
  const response = await pending;
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { message: "Unauthorized" });
  assert.equal(seen.bodyReads, 0);
});

test("comment create surfaces an agent scope failure ahead of a user lookup failure", async () => {
  const { send, gates, seen } = commentCreate();
  const scopeDown = new Error("scope down");
  const pending = send({ userId: 6, agentId: "agent-1" });
  await tick();
  gates.user.reject(down);
  gates.scope.reject(scopeDown);
  await assert.rejects(pending, scopeDown);
  assert.equal(seen.bodyReads, 0);
});

test("comment create without a session starts no lookups", async () => {
  const { send, started } = commentCreate();
  assert.equal((await send(undefined)).status, 401);
  assert.deepEqual(started, []);
});
