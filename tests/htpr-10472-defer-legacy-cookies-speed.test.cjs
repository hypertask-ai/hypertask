const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { NextRequest } = require("next/server");

const signedUser = { userId: 985, agentId: null, user: { id: 985, email: "qa@example.test" } };
const cookieUser = { id: 985, email: "qa@example.test" };

function harness(file, stubs, cookieValue = "legacy-cookie") {
  let cookiesCalls = 0;
  const currentUser = { value: signedUser };
  const route = loadModule(file, {
    "next/headers": { cookies: async () => { cookiesCalls += 1; return { get: (name) => name === "nookies_user" ? { value: cookieValue } : undefined }; } },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => currentUser.value },
    "@/utils/edgeHelpers": { isValidUser: (value) => value === "legacy-cookie" ? { isValid: true, user: cookieUser } : { isValid: false } },
    ...stubs,
  });
  return { route, currentUser, cookiesCalls: () => cookiesCalls };
}

const taskSessionStubs = {
  "@/lib/agents/chatContentScope": { chatAudienceWhere: () => ({}) },
  "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
  "@/lib/prisma": { default: { chatSession: { findMany: async () => [] } } },
};

test("task sessions GET skips cookies for signed sessions and falls back for legacy cookies", async () => {
  const h = harness("src/app/api/ai-chat/task-sessions/route.ts", taskSessionStubs);
  const url = "https://app.hypertask.ai/api/ai-chat/task-sessions?taskId=93705";
  const signed = await h.route.GET(new NextRequest(url));
  assert.equal(signed.status, 200);
  assert.equal(h.cookiesCalls(), 0);
  h.currentUser.value = null;
  const fallback = await h.route.GET(new NextRequest(url));
  assert.equal(fallback.status, 200);
  assert.equal(h.cookiesCalls(), 1);
});

test("calendar read model GET skips cookies for signed sessions and falls back for legacy cookies", async () => {
  const h = harness("src/app/api/calendar/read-model/route.ts", {
    "@/utils/controllers/tasks/calendarReadModel": { getCalendarReadModel: async () => ({ tasks: [], projects: [], authorizationRevision: 1 }) },
    "@/lib/calendarSync/range": { validateCalendarVisibleRange: () => ({ startIso: "2026-01-01T00:00:00.000Z", endExclusiveIso: "2026-01-02T00:00:00.000Z", rangeStart: "0", rangeEndExclusive: "1", timezone: "UTC" }) },
    "@/lib/calendarSync/contract": { containsUnsafeCalendarIdentity: () => false },
  });
  const url = "https://app.hypertask.ai/api/calendar/read-model?rangeStart=a&rangeEndExclusive=b&start=2026-01-01&endExclusive=2026-01-02&timezone=UTC";
  const signed = await h.route.GET(new NextRequest(url));
  assert.equal(signed.status, 200);
  assert.equal(h.cookiesCalls(), 0);
  h.currentUser.value = null;
  const fallback = await h.route.GET(new NextRequest(url));
  assert.equal(fallback.status, 200);
  assert.equal(h.cookiesCalls(), 1);
});

test("custom field reorder POST skips cookies for signed sessions and falls back for legacy cookies", async () => {
  const h = harness("src/app/api/customFields/reorder/route.ts", {
    "@/lib/mcp/readJsonBody": { readJsonBody: async () => ({ ok: true, body: { projectId: 15, orderedFieldIds: [1, 2] } }) },
    "@/lib/prisma": { default: { project: { findFirst: async () => ({ id: 15 }) } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/customFields": { CustomFieldValidationError: class extends Error {}, reorderCustomFields: async () => [] },
  });
  const request = () => new NextRequest("https://app.hypertask.ai/api/customFields/reorder", { method: "POST", body: JSON.stringify({ projectId: 15, orderedFieldIds: [1, 2] }), headers: { "content-type": "application/json" } });
  const signed = await h.route.POST(request());
  assert.equal(signed.status, 200);
  assert.equal(h.cookiesCalls(), 0);
  h.currentUser.value = null;
  const fallback = await h.route.POST(request());
  assert.equal(fallback.status, 200);
  assert.equal(h.cookiesCalls(), 1);
});
