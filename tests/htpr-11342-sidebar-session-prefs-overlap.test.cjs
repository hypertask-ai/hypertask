const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const next = { NextResponse: { json: (body, init) => Response.json(body, init) } };
const sessionId = "11111111-1111-4111-8111-111111111111";

function gatedCalls(names) {
  const started = [];
  const gates = Object.fromEntries(names.map((name) => [name, Promise.withResolvers()]));
  const call = (name) => {
    started.push(name);
    return gates[name].promise;
  };
  return { started, gates, call };
}

function sidebarSessions() {
  const calls = gatedCalls(["access", "session"]);
  const queries = [];
  const hydrated = [];
  const { GET } = loadModule("src/app/api/ai-chat/all-sessions/route.ts", {
    "next/server": next,
    "@/lib/agents/chatContentScope": { chatAudienceWhere: () => ({}) },
    "@/lib/ai/chatStream/ticketGroups": {
      hydrateChatTicketMessages: async (session) => {
        hydrated.push(session.id);
        return { ...session, hydrated: true };
      },
    },
    "@/lib/agents/chatAccess": {
      sidebarChatProjectId: () => 15,
      loadSidebarChatRequest: () => calls.call("access"),
    },
    "@/lib/redis": {},
    "@/lib/api/rateLimit": {},
    "@/lib/api/response": {},
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 6 }) },
    "@/lib/prisma": {
      default: {
        chatSession: {
          findFirst: (args) => {
            queries.push(args);
            return calls.call("session");
          },
        },
      },
    },
  });
  const send = () => GET(new Request(`https://example.invalid/api/ai-chat/all-sessions?sessionId=${sessionId}`));
  return { ...calls, queries, hydrated, send };
}

function preferences(method) {
  const calls = gatedCalls(["reset", "body"]);
  const reads = [];
  const writes = [];
  const route = loadModule("src/app/api/users/preferences/route.ts", {
    "next/server": next,
    "next/headers": {},
    "@prisma/client": {},
    "@/lib/ai/htpr7038ModelReset": { ensureHtpr7038ModelReset: () => calls.call("reset") },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 7 }) },
    "@/lib/flags": stubFlags({ "htpr-9004-thinking-effort": false }),
    "@/lib/prisma": {
      default: {
        userSetting: {
          findUnique: async (args) => {
            reads.push(args);
            return null;
          },
          update: async ({ where, data }) => {
            writes.push({ where, data });
            return data;
          },
        },
      },
    },
    "@/utils/controllers/users/fetch_preferences": { invalidateUserPreferenceCache: async () => {} },
    "@/lib/aiModelOptions": {
      aiImageModelDefinitions: [],
      AUTO_MODEL_OPTION_ID: "auto",
      getAiModelOptionById: () => null,
    },
    "@/utils/helperFunctions/sanitizeRichHtml": {},
    "@/lib/dictationProvider": {},
    "@/lib/configs/boardSortMode.config": {},
    "@/lib/configs/allTasks.config": {},
    "@/models/Calendar/model": {},
  });
  const send = () => route[method]({ headers: new Headers(), json: () => calls.call("body") });
  return { ...calls, reads, writes, send };
}

test("sidebar chat overlaps access and session reads and hydrates only after access passes", async () => {
  const { send, started, gates, queries, hydrated } = sidebarSessions();
  const pending = send();
  await tick();
  assert.deepEqual(started, ["access", "session"]);
  assert.deepEqual(queries[0].where, { id: sessionId, userId: 6, agent: { runtimeType: "NATIVE" } });
  gates.session.resolve({ id: sessionId, messages: [] });
  await tick();
  assert.deepEqual(hydrated, []);
  gates.access.resolve({ ok: true });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), { success: true, session: { id: sessionId, messages: [], hydrated: true } });
  assert.deepEqual(hydrated, [sessionId]);
});

test("sidebar denial wins over a found session and a failed session read", async () => {
  for (const settle of [
    (gate) => gate.resolve({ id: sessionId, messages: [] }),
    (gate) => gate.reject(new Error("session read failed")),
  ]) {
    const { send, gates, hydrated } = sidebarSessions();
    const pending = send();
    await tick();
    settle(gates.session);
    await tick();
    gates.access.resolve({ ok: false, status: 403, error: "Chat refused" });
    const response = await pending;
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { success: false, error: "Chat refused" });
    assert.deepEqual(hydrated, []);
  }
});

test("an allowed sidebar request for a missing session returns 404", async () => {
  const { send, gates, hydrated } = sidebarSessions();
  const pending = send();
  gates.access.resolve({ ok: true });
  gates.session.resolve(null);
  const response = await pending;
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: "Session not found" });
  assert.deepEqual(hydrated, []);
});

for (const method of ["POST", "PATCH"]) {
  test(`preferences ${method} overlaps model reset with the body read and writes after both`, async () => {
    const { send, started, gates, writes } = preferences(method);
    const pending = send();
    await tick();
    assert.deepEqual(started, ["reset", "body"]);
    gates.body.resolve({ playGifs: false });
    await tick();
    assert.deepEqual(writes, []);
    gates.reset.resolve("done");
    assert.equal((await pending).status, 200);
    assert.deepEqual(writes, [{ where: { userId: 7 }, data: { playGifs: false } }]);
  });

  test(`preferences ${method} rejects invalid JSON without touching saved settings`, async () => {
    const { send, gates, reads, writes } = preferences(method);
    const pending = send();
    await tick();
    gates.body.reject(new SyntaxError("Unexpected token"));
    gates.reset.resolve("done");
    const response = await pending;
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { success: false, error: "Invalid JSON" });
    assert.deepEqual([reads, writes], [[], []]);
  });
}

test("a failed model reset still blocks saving a model choice", async () => {
  const { send, gates, reads, writes } = preferences("POST");
  const pending = send();
  gates.body.resolve({ aiModelPreferences: { aiChat: "auto" } });
  gates.reset.resolve("failed");
  assert.equal((await pending).status, 503);
  assert.deepEqual([reads, writes], [[], []]);
});
