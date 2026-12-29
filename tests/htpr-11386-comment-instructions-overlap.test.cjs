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

function customInstruction(t) {
  t.mock.method(console, "error", () => {});
  const calls = gatedCalls(["haiku", "project", "existing"]);
  const contexts = [];
  const writes = [];
  const write = (kind) => async ({ data }) => {
    writes.push([kind, data.model_selected]);
    return { id: 1 };
  };
  const handler = loadModule("src/pages/api/ai/project/customInstruction.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/utils/helperFunctions/multiPages": {},
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/aiModelOptions": {
      getAiModelOptionById: (id) => (id === "known" ? { id, source: "test" } : undefined),
      getDefaultAiModelOptionForPlan: (plan) => ({ id: `default-${plan}`, source: "test" }),
      defaultAiModelOption: { id: "static-default", source: "test" },
    },
    "@/app/api/ai/_lib/byokKeys": {
      getAiDefaultModelContext: async (lookup) => {
        contexts.push(lookup);
        return { plan: "Pro" };
      },
    },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: () => calls.call("haiku") },
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async () => {} },
    "@/lib/prisma": {
      default: {
        project: { findFirst: () => calls.call("project") },
        aI_Custom_Instructions: { findFirst: () => calls.call("existing"), create: write("create"), update: write("update") },
      },
    },
  }).default;
  const send = async (body) => {
    const result = {};
    const res = { status: (status) => { result.status = status; return res; }, json: (value) => { result.body = value; return res; } };
    await handler({ method: "POST", headers: {}, body }, res);
    return result;
  };
  return { ...calls, contexts, writes, send };
}

test("custom instruction save overlaps its lookups and keeps the 404 without writing", async (t) => {
  const { send, started, gates, contexts, writes } = customInstruction(t);
  const pending = send({ projectId: 15, modelSelected: "unknown" });
  await tick();
  assert.deepEqual([...started].sort(), ["existing", "haiku", "project"]);
  gates.existing.reject(down);
  gates.haiku.resolve(true);
  gates.project.resolve(null);
  assert.deepEqual(await pending, { status: 404, body: { message: "Project not found" } });
  assert.deepEqual([contexts, writes], [[], []]);
});

test("custom instruction save without a project starts no lookups", async (t) => {
  const { send, started } = customInstruction(t);
  assert.equal((await send({})).status, 101);
  assert.deepEqual(started, []);
});

for (const [name, selection, haiku, existing, contextReads, write] of [
  ["no selection", {}, true, { id: 1 }, 0, ["update", undefined]],
  ["a valid option id", { modelOptionId: "known" }, true, null, 0, ["create", "known"]],
  ["a valid selected model", { modelOptionId: "gone", modelSelected: "known" }, true, { id: 1 }, 0, ["update", "known"]],
  ["an unknown model", { modelSelected: "gone" }, true, { id: 1 }, 1, ["update", "default-Pro"]],
  ["an unknown model with Haiku 5.5 off", { modelSelected: "gone" }, false, null, 0, ["create", "static-default"]],
]) {
  test(`custom instruction save with ${name} reads the default model context ${contextReads} times`, async (t) => {
    const { send, gates, contexts, writes } = customInstruction(t);
    gates.haiku.resolve(haiku);
    gates.project.resolve({ id: 15 });
    gates.existing.resolve(existing);
    assert.equal((await send({ projectId: 15, customInstruction: "Be brief", ...selection })).status, 200);
    assert.deepEqual(contexts, Array(contextReads).fill({ projectId: 15, userId: 6 }));
    assert.deepEqual(writes, [write]);
  });
}
