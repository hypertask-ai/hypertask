const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule: load } = require("./helpers/loadModule.cjs");
const detail = () => load("src/utils/api/Task Detail/index.ts", {
  "@/hooks/General/useGetUserPreferences": {},
  "@/utils/api/global/apiHelpers/getTaskDetailMeta": {},
  "@/lib/storage/uploadViaApi": {},
});

test("typed queries and task writes retain encoding, bodies, envelopes and errors", async t => {
  const calls = [];
  t.mock.method(global, "fetch", async (url, options) => { calls.push([url, options]); return Response.json({ skills: [], saved: true }); });
  const client = load("src/lib/api/typedClient.ts"), api = detail();
  assert.deepEqual((await client.listSkills({ projectId: 15, teamId: "a& b" })).data.skills, []);
  assert.equal(calls[0][0], "/api/ai/skills?projectId=15&teamId=a%26+b");
  assert.equal(calls[0][1].headers.get("X-Hypertask-Client"), "htpr-6925");
  const response = await api.updateTask({ id: 42, title: "Saved" });
  assert.equal(response.status, 200); assert.equal(response.data.saved, true);
  assert.equal(calls[1][0], "/api/tasks/single"); assert.equal(calls[1][1].method, "PUT");
  assert.deepEqual(JSON.parse(calls[1][1].body), { newTask: { id: 42, title: "Saved" } });
  t.mock.method(global, "fetch", async () => Response.json({ error: "Denied" }, { status: 403 }));
  await assert.rejects(client.getBoardMemory(15), error => error.response.status === 403 && error.response.data.error === "Denied");
  await assert.rejects(api.updateTask({ id: 42 }), error => error.response.status === 403 && error.response.data.error === "Denied");
});

test("draft supersession and explicit cancellation resolve without canceling newer saves", async t => {
  const pending = [];
  t.mock.method(global, "fetch", (_url, options) => new Promise((resolve, reject) => {
    pending.push({ signal: options.signal, resolve });
    options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
  }));
  const api = detail();
  const first = api.updateDraftHelper(15, 42, 985, "description", "old");
  const second = api.updateDraftHelper(15, 42, 985, "description", "new");
  assert.equal(await first, undefined); assert.equal(pending[0].signal.aborted, true);
  assert.equal(pending[1].signal.aborted, false);
  pending[1].resolve(Response.json({ saved: true }));
  assert.equal((await second).data.saved, true);
  const third = api.updateDraftHelper(15, 42, 985, "description", "cancel");
  api.cancelPendingDraftUpdates(); assert.equal(await third, undefined);
  t.mock.method(console, "log", () => {});
  t.mock.method(global, "fetch", async () => Response.json({ error: "Failed" }, { status: 500 }));
  await assert.rejects(api.updateDraftHelper(15, 42, 985, "description", "fail"), error => error.response.status === 500);
});
