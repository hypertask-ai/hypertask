const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const EARLIER = new Date("2026-12-01T10:00:00Z");
const LATER = new Date("2099-01-01T00:00:00Z");

function table({ updated = [], found = [] }) {
  const calls = [];
  const reads = [...found];
  return {
    calls,
    methods: () => calls.map(({ method }) => method),
    model: {
      updateManyAndReturn: async (args) => {
        calls.push({ method: "updateManyAndReturn", args });
        return updated;
      },
      findUnique: async (args) => {
        calls.push({ method: "findUnique", args });
        assert.ok(reads.length > 0, "unexpected findUnique");
        return reads.shift();
      },
    },
  };
}

const jsonRequest = (method, body) => new NextRequest("http://localhost/api/test", {
  method,
  headers: { "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const pageRow = { id: 5, version: 3, title: "Old", contentHtml: "<p>old</p>", contentText: "old", archived: false };

function pageFixture(rows) {
  const page = table(rows);
  const indexed = [];
  const tx = {
    $queryRaw: async () => [{ id: 5 }],
    page: page.model,
    docVersion: { create: async ({ data }) => data },
  };
  const service = loadModule("src/utils/controllers/pages/pageService.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      convertToPlain: (html) => html,
      upsertPageToTurbopuffer: async (id) => { indexed.push(id); },
      deletePageFromTurbopuffer: async () => {},
    },
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (value) => value },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
    "./htmlCanvas": { decodeHtmlCanvas: () => null, extractCanvasText: (value) => value, wrapHtmlCanvas: (value) => value },
  });
  return { page, indexed, service };
}

test("updatePage returns the updated row without reading the page again", async () => {
  const saved = { ...pageRow, title: "New", version: 4 };
  const { page, indexed, service } = pageFixture({ updated: [saved], found: [pageRow] });
  assert.deepEqual(await service.updatePage({ id: 5, title: "New", userId: 7 }), saved);
  assert.deepEqual(page.methods(), ["findUnique", "updateManyAndReturn"]);
  assert.deepEqual(page.calls[1].args.where, { id: 5, version: 3 });
  assert.deepEqual(page.calls[1].args.data.version, { increment: 1 });
  assert.deepEqual(indexed, [5]);
});

test("updatePage reports the fresh version and content when no row matches", async () => {
  const fresh = { ...pageRow, version: 9, contentHtml: "<p>fresh</p>", contentText: "fresh" };
  const { page, indexed, service } = pageFixture({ found: [pageRow, fresh] });
  await assert.rejects(service.updatePage({ id: 5, title: "New", userId: 7 }), (error) => {
    assert.ok(error instanceof service.PageConflictError);
    assert.equal(error.currentVersion, 9);
    assert.deepEqual(error.currentContent, { html: "<p>fresh</p>", text: "fresh" });
    return true;
  });
  assert.deepEqual(page.methods(), ["findUnique", "updateManyAndReturn", "findUnique"]);
  assert.deepEqual(indexed, []);
});

const keySelect = { id: true, revokedAt: true, expiresAt: true };
const activeKey = { id: "key-1", revokedAt: null, expiresAt: null };

function keyFixture(rows) {
  const apiKey = table(rows);
  const route = loadModule("src/app/api/users/api-keys/[id]/route.ts", {
    "@/lib/prisma": { default: { apiKey: { ...apiKey.model, findFirst: async () => activeKey } } },
    "@/lib/apiKeyAccess": { apiKeySelect: keySelect, getApiKeyOwnerFromCookies: async () => ({ id: 7 }) },
  });
  const params = { params: Promise.resolve({ id: "key-1" }) };
  return {
    apiKey,
    revoke: () => route.DELETE(jsonRequest("DELETE"), params),
    extend: () => route.PATCH(jsonRequest("PATCH", { expiresInDays: 30 }), params),
  };
}

test("revoking a key returns the updated row and scopes the write to active keys", async () => {
  const f = keyFixture({ updated: [{ ...activeKey, revokedAt: EARLIER }] });
  const response = await f.revoke();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).apiKey.revokedAt, EARLIER.toISOString());
  assert.deepEqual(f.apiKey.methods(), ["updateManyAndReturn"]);
  assert.deepEqual(f.apiKey.calls[0].args.where, { id: "key-1", revokedAt: null });
  assert.deepEqual(f.apiKey.calls[0].args.select, keySelect);
});

test("revoking a key that was revoked concurrently returns the stored row", async () => {
  const f = keyFixture({ found: [{ ...activeKey, revokedAt: EARLIER }] });
  const response = await f.revoke();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).apiKey.revokedAt, EARLIER.toISOString());
  assert.deepEqual(f.apiKey.methods(), ["updateManyAndReturn", "findUnique"]);
});

test("changing a key expiry returns the updated row", async () => {
  const f = keyFixture({ updated: [{ ...activeKey, expiresAt: LATER }] });
  const response = await f.extend();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).apiKey.expiresAt, LATER.toISOString());
  assert.deepEqual(f.apiKey.methods(), ["updateManyAndReturn"]);
  assert.deepEqual(f.apiKey.calls[0].args.select, keySelect);
});

test("changing the expiry of a concurrently revoked key is refused", async () => {
  const f = keyFixture({});
  const response = await f.extend();
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "Revoked keys cannot be updated");
  assert.deepEqual(f.apiKey.methods(), ["updateManyAndReturn"]);
});

const pending = {
  id: 1, taskId: 42, agentId: null, createdById: 7, question: "Ship it?", options: ["Yes", "No"],
  status: "Pending", answer: null, answerNote: null, answeredAt: null, commentId: null, createdAt: EARLIER,
};

function decisionFixture(rows, teamScope) {
  const decision = table({ ...rows, found: [pending, ...(rows.found ?? [])] });
  const comments = [];
  const locks = [];
  const db = {
    decisionRequest: decision.model,
    task: { findUnique: async () => ({ userId: 7 }) },
    user: { findUnique: async () => ({ id: 7, email: "owner@example.invalid", displayName: "Owner", photoURL: null }) },
    $transaction: async (run) => run(db),
  };
  const { PATCH } = loadModule("src/lib/mcp/operations/decisions/[id]/operation.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: null, teamScope }) },
    "@/lib/mcp/tasks/agentMutationFence": { lockTaskTeamScope: async (_tx, taskId) => { locks.push(taskId); }, TaskTeamScopeError: class extends Error {} },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: async () => ({ id: 42 }), taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/listParams": { findIdParamOutOfRange: () => null, idOutOfRangeMessage: () => "" },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async (input) => { comments.push(input); } },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (html) => html },
    "@prisma/client": { DecisionRequestStatus: { Pending: "Pending", Answered: "Answered", Cancelled: "Cancelled" } },
  });
  const patch = (body) => PATCH(jsonRequest("PATCH", body), { params: Promise.resolve({ id: "1" }) });
  return { decision, comments, locks, patch };
}

const decisionCases = [
  { body: { action: "answer", selected_option: "Yes" }, stored: { status: "Answered", answer: "Yes" }, comments: 1 },
  { body: { action: "cancel" }, stored: { status: "Cancelled" }, comments: 0 },
];

for (const { body, stored, comments } of decisionCases) {
  for (const teamScope of [null, { teamId: "team-1" }]) {
    test(`decision ${body.action} returns the updated row, team scoped=${teamScope !== null}`, async () => {
      const f = decisionFixture({ updated: [{ ...pending, ...stored }] }, teamScope);
      const response = await f.patch(body);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).decision_request.status, stored.status.toLowerCase());
      assert.deepEqual(f.decision.methods(), ["findUnique", "updateManyAndReturn"]);
      assert.deepEqual(f.decision.calls[1].args.where, { id: 1, status: "Pending" });
      assert.equal(f.comments.length, comments);
      assert.deepEqual(f.locks, teamScope === null ? [] : [42]);
    });
  }

  test(`decision ${body.action} conflicts when it was already resolved`, async () => {
    const f = decisionFixture({ found: [{ status: "Answered" }] }, null);
    const response = await f.patch(body);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "Decision request is already answered");
    assert.equal(f.comments.length, 0);
  });
}

function participantFixture(rows) {
  const participant = table(rows);
  const drafts = [];
  const update = async ({ data }) => { drafts.push(data.draft); };
  const { PATCH } = loadModule("src/app/api/agent-chat/[sessionId]/participant/route.ts", {
    "@/lib/prisma": { default: { chatSessionParticipant: { ...participant.model, update } } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/agents/chatAccess": {
      ensureChatParticipant: async () => {},
      loadUserAgentChatSession: async () => ({ ok: true, session: { id: "session-1" } }),
      sidebarChatProjectId: () => null,
    },
  });
  const patch = (body) => PATCH(jsonRequest("PATCH", body), { params: Promise.resolve({ sessionId: "session-1" }) });
  return { participant, drafts, patch };
}

const storedParticipant = { draft: "hello", lastReadAt: LATER };
const participantCases = [
  { name: "marking read returns the updated row", rows: { updated: [storedParticipant] }, body: { draft: "hello", read: true }, methods: ["updateManyAndReturn"], drafts: ["hello"] },
  { name: "a newer read marker falls back to the stored row", rows: { found: [storedParticipant] }, body: { read: true }, methods: ["updateManyAndReturn", "findUnique"], drafts: [] },
  { name: "a draft-only save still reads the stored row", rows: { found: [storedParticipant] }, body: { draft: "hello" }, methods: ["findUnique"], drafts: ["hello"] },
];

for (const { name, rows, body, methods, drafts } of participantCases) {
  test(`participant: ${name}`, async () => {
    const f = participantFixture(rows);
    const response = await f.patch(body);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, participant: { draft: "hello", lastReadAt: LATER.toISOString() } });
    assert.deepEqual(f.participant.methods(), methods);
    assert.deepEqual(f.drafts, drafts);
    for (const { args } of f.participant.calls) assert.deepEqual(args.select, { draft: true, lastReadAt: true });
  });
}
