const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest, NextResponse } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const keys = {};

function fixture(userId = 985) {
  const calls = [];
  const payload = { sections: [{ id: 1, items: [] }], tabs: ["All"], boards: [] };
  const stubs = {
    "next/server": { NextResponse },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => userId ? { userId } : null },
    "@/lib/flags": { isFeatureEnabled: async (key) => {
      calls.push(["flag", key]);
      return false;
    } },
    "@/lib/flags/keys": keys,
    "@/utils/controllers/tasks/myTasks": { default: async (...args) => {
      calls.push(["tasks", ...args]);
      return payload;
    } },
    "@/utils/controllers/projects/getAllMinimal": { default: async (...args) => {
      calls.push(["projects", ...args]);
      return { json: [{ id: 7049 }, { id: 7283 }] };
    } },
  };
  return { GET: loadModule("src/app/api/my-tasks/route.ts", stubs).GET, calls, payload };
}

test("My Tasks GET always loads snoozed rows without a retired snooze flag check", async () => {
  const f = fixture();
  const response = await f.GET(new NextRequest("https://app.hypertask.ai/api/my-tasks?scopes=created"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { ...f.payload, accessibleProjectIds: [7049, 7283] });
  assert.deepEqual(f.calls.filter(([kind]) => kind === "projects"), [["projects", 985, "Calendar", false]]);
  const tasksCall = f.calls.find(([kind]) => kind === "tasks");
  assert.ok(tasksCall);
  assert.equal(tasksCall[4]?.snoozeEnabled, true);
  assert.ok(f.calls.every(([kind, key]) => kind !== "flag" || key !== "snooze"));
  assert.ok(f.calls.every(([kind, key]) => kind !== "flag" || key !== "htpr-6458-my-tasks-live-updates"));
  assert.ok(f.calls.every(([kind, key]) => kind !== "flag" || key !== "views"));
});

test("My Tasks GET still refuses unauthenticated callers before loading boards", async () => {
  const f = fixture(null);
  const response = await f.GET(new NextRequest("https://app.hypertask.ai/api/my-tasks"));
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Unauthorized" });
  assert.deepEqual(f.calls, []);
});
