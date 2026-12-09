const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule: load } = require("./helpers/loadModule.cjs");
const chat = () => load("src/utils/api/ai_chat/aiChatHelpers.ts", { "@/lib/agents/chatViewerState": { sidebarChatHeaders: () => ({ "x-viewer": "sidebar" }) } });
const homepage = () => load("src/utils/api/Homepage/index.ts", { "@/utils/helperFunctions/helperFunctions": { expandInboxApiResponse: value => value }, "@/lib/firstScreen/boardPayload": {}, "@/lib/boardBootstrap/earlyBoardBootstrap": { consumeEarlyBoardBootstrap: async () => undefined }, "@/lib/appShellBootstrap/client": { consumeEarlyAppShellBootstrapSlice: async () => undefined }, "@/lib/boardSync/startupRace": {}, "@/lib/analytics/boardReadinessPhases": { getBoardReadinessTraceScope() {}, markBoardReadinessPhase() {} } });

test("utility writes retain response envelopes, bodies, notification queries and errors", async t => {
  const calls = [];
  t.mock.method(global, "fetch", async (url, options) => { calls.push([url, options]); return new Response('{"ok":true}', { status: 202 }); });
  const helpers = load("src/utils/api/helperFunctions.ts");
  assert.deepEqual((await helpers.addLastActivityAt("team", 985)).data, { ok: true });
  assert.equal((await helpers.copyMeDontImportMe({ test: 1 })).status, 202);
  const inbox = load("src/utils/api/Inbox/index.ts", { "@/lib/api/typedClient": {} });
  assert.equal(await inbox.markAsUnseen(null, false, "byTaskId"), undefined);
  assert.deepEqual(await inbox.markAsUnseen(42, false, "byTaskId"), { ok: true });
  assert.equal(calls[2][0], "/api/notifications/markAsUnseen?taskId=42");
  assert.equal(calls[2][1].method, "GET");
  assert.equal(calls[0][1].body, '{"teamId":"team","userId":985}');
  const users = load("src/utils/api/users/index.ts");
  assert.deepEqual(await users.addDevice("token"), { ok: true });
  const updated = await users.USER_API_CONTROLLER.getorUpdateUser({ email: null, user: {} });
  assert.equal(calls[4][0], "/api/users/update");
  assert.equal(updated.status, 202);
  assert.equal(typeof updated.duration, "number");
  t.mock.method(global, "fetch", async () => new Response('{"message":"Denied"}', { status: 403 }));
  await assert.rejects(helpers.copyMeDontImportMe({}), error => error.response.status === 403 && error.response.data.message === "Denied");
  await assert.rejects(users.USER_API_CONTROLLER.getorUpdateUser({}), error => error.isAxiosError && error.code === "ERR_BAD_REQUEST" && error.response.data.message === "Denied");
});

test("seen requests deduplicate equivalent identities and retry failures", async t => {
  let count = 0, release;
  t.mock.method(global, "fetch", () => { count++; return new Promise(resolve => { release = resolve; }); });
  const { markTaskSeen } = load("src/utils/api/Task Detail/markTaskSeen.ts");
  const state = { key: null, request: null };
  const first = markTaskSeen(state, 985, 42, [2, 1]);
  const duplicate = markTaskSeen({ key: null, request: null }, "985", 42, ["1", "2"]);
  assert.equal(count, 1);
  release(new Response('{}', { status: 500 }));
  await Promise.all([assert.rejects(first), assert.rejects(duplicate)]);
  const retry = markTaskSeen(state, 985, 42, [2, 1]);
  assert.equal(count, 2);
  release(new Response('{}'));
  await retry;
});

test("view order saves serialize and recover after a rejected save", async t => {
  const calls = []; let release;
  t.mock.method(global, "fetch", (url, options) => { calls.push([url, JSON.parse(options.body)]); return new Promise(resolve => { release = resolve; }); });
  const views = load("src/utils/api/viewOrder.ts");
  const first = views.saveViewOrder(15, ["a"]), second = views.saveViewOrder(15, ["b"]);
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  release(new Response('{}', { status: 500 }));
  await assert.rejects(first);
  await new Promise(setImmediate);
  assert.deepEqual(calls[1], ["/api/projects/views/update-order", { projectId: 15, viewOrder: ["b"] }]);
  release(new Response('{"viewOrder":["b"]}'));
  assert.deepEqual(await second, ["b"]);
});

test("chat preserves base URLs, encoded paging/deletion params, viewer headers and cancellation", async t => {
  const calls = [];
  t.mock.method(global, "fetch", async (url, options) => { calls.push([url, options]); return new Response('{"success":true,"sessions":[],"nextCursor":null}'); });
  const { AI_Chat_API, isMessageCanceled } = chat();
  const controller = new AbortController();
  await AI_Chat_API.getSessionPage({ cursor: "a& b", emptyOnly: false }, controller.signal);
  assert.equal(calls[0][0], "/api/ai-chat/all-sessions?compat=htpr-6924&limit=30&cursor=a%26+b&emptyOnly=false");
  await AI_Chat_API.deleteSession("x&y");
  assert.equal(calls[1][0], "/api/ai-chat/delete-session?delete=x%26y");
  await AI_Chat_API.addMessage("session", { id: "message" });
  assert.equal(calls[2][1].headers.get("x-viewer"), "sidebar");
  t.mock.method(global, "fetch", (_url, options) => new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true })));
  const pending = AI_Chat_API.sendMessage({ session_id: "session", message: "hello", projectId: 15, teamId: "team", model: "model", provider: "provider" });
  assert.equal(AI_Chat_API.cancelAllChatRequests(), 1);
  await assert.rejects(pending, isMessageCanceled);
  assert.equal(AI_Chat_API.cancelAllChatRequests(), 0);
});

test("homepage sidebar uses its /api base once and board fallback retains signal and payload", async t => {
  const calls = [], signal = new AbortController().signal;
  t.mock.method(global, "fetch", async (url, options) => { calls.push([url, options]); return new Response(JSON.stringify(url.includes("Sidebar") ? [{ id: "team" }] : { project: { id: 15 }, tasks: [1], allViews: [] })); });
  const api = homepage();
  assert.deepEqual(await api.getAllTeamsForLSidebar({ userId: 985 }), [{ id: "team" }]);
  assert.equal(calls[0][0], "/api/teams/getAllSidebar");
  assert.deepEqual(await api.fetchBoardTasks(15, 985, signal), { project: { id: 15 }, tasks: [1], allViews: [] });
  assert.equal(calls[1][0], "/api/projects/boardTasks");
  assert.equal(calls[1][1].signal, signal);
  assert.equal(calls[1][1].body, '{"projectId":15,"userId":985}');
});
