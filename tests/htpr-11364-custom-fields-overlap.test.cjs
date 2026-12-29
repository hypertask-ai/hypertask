const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const validBody = { fieldId: "field-1", taskId: 50, value: "x" };

function valueRoute(t, { project = { id: 15 }, field = { id: "field-1" } } = {}) {
  const warn = t.mock.method(console, "warn", () => {});
  const started = [];
  const writes = [];
  const taskQueries = [];
  const gates = { session: Promise.withResolvers(), body: Promise.withResolvers() };
  const { POST } = loadModule("src/app/api/customFields/value/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 7 } }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/lib/auth/getSessionUser": { getSessionUser: () => { started.push("session"); return gates.session.promise; } },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId, agentId) => ({ access: [userId, agentId ?? null] }) },
    "@/lib/prisma": { default: {
      task: { findUnique: async (query) => { started.push("task"); taskQueries.push(query); return { projectId: 15 }; } },
      project: { findFirst: async () => project },
    } },
    "@/utils/controllers/customFields": {
      CustomFieldValidationError: class extends Error {},
      getCustomFieldForProjectById: async () => field,
      upsertCustomFieldValue: async (...args) => { writes.push(args); return { id: "value-1", value: args[2] }; },
    },
  });
  const request = { headers: new Headers(), json: () => { started.push("body"); return gates.body.promise; } };
  return { started, writes, taskQueries, gates, warn, send: () => POST(request) };
}

for (const [first, second] of [["session", "body"], ["body", "session"]]) {
  test(`field value POST reads session and body together when ${first} settles first`, async (t) => {
    const h = valueRoute(t);
    const values = { session: { userId: 7, agentId: "agent-1" }, body: validBody };
    const pending = h.send();
    await tick();
    assert.deepEqual(h.started, ["session", "body"]);
    h.gates[first].resolve(values[first]);
    await tick();
    assert.deepEqual(h.started, ["session", "body"]);
    h.gates[second].resolve(values[second]);
    const response = await pending;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { id: "value-1", value: "x" });
    assert.deepEqual(h.taskQueries[0].where, { id: 50, project: { access: [7, "agent-1"] } });
    assert.deepEqual(h.writes, [["field-1", 50, "x"]]);
  });
}

test("field value POST warns and continues without an agent when the session read fails", async (t) => {
  const h = valueRoute(t);
  const pending = h.send();
  await tick();
  h.gates.session.reject(new TypeError("session down"));
  h.gates.body.resolve(validBody);
  assert.equal((await pending).status, 200);
  assert.equal(h.warn.mock.callCount(), 1);
  assert.deepEqual(h.taskQueries[0].where, { id: 50 });
});

for (const [label, settle, error] of [
  ["malformed JSON", (gate) => gate.reject(new SyntaxError("bad json")), "Invalid JSON"],
  ["a non-object body", (gate) => gate.resolve([]), "fieldId and taskId are required"],
]) {
  test(`field value POST refuses ${label} before any task lookup`, async (t) => {
    const h = valueRoute(t);
    const pending = h.send();
    await tick();
    settle(h.gates.body);
    h.gates.session.resolve({ userId: 7 });
    const response = await pending;
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual(h.taskQueries, []);
    assert.deepEqual(h.writes, []);
  });
}

for (const [label, options, status, error] of [
  ["denied access beats a missing field", { project: null, field: null }, 403, "Forbidden"],
  ["a missing field is 404 once access is allowed", { field: null }, 404, "Custom field not found on the task's project"],
]) {
  test(`field value POST: ${label}`, async (t) => {
    const h = valueRoute(t, options);
    h.gates.session.resolve({ userId: 7 });
    h.gates.body.resolve(validBody);
    const response = await h.send();
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual(h.writes, []);
  });
}
