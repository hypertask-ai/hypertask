const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const OPERATION = "src/lib/mcp/operations/decisions/[id]/operation.ts";
const NOW = new Date("2026-10-21T10:00:00Z");

function decisionRow() {
  return {
    id: 1,
    taskId: 42,
    agentId: null,
    createdById: 7,
    question: "Ship it?",
    options: ["Yes", "No"],
    status: "Pending",
    answer: null,
    answerNote: null,
    answeredById: null,
    answeredAt: null,
    commentId: null,
    createdAt: NOW,
  };
}

function statefulDecisionTable(rows, { race = false } = {}) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  let gatedReads = race ? 2 : 0;
  let arrivals = 0;
  const waiters = [];
  return {
    findUnique: async ({ where }) => {
      const row = byId.get(where.id);
      if (!row) return null;
      if (gatedReads > 0) {
        gatedReads -= 1;
        await new Promise((resolve) => {
          waiters.push(resolve);
          arrivals += 1;
          if (arrivals === 2) waiters.forEach((release) => release());
        });
      }
      return { ...row };
    },
    updateMany: async ({ where, data }) => {
      const row = byId.get(where.id);
      if (!row || row.status !== where.status) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    update: async ({ where, data }) => {
      const row = byId.get(where.id);
      Object.assign(row, data);
      return { ...row };
    },
  };
}

function fixture(rows, options) {
  const comments = [];
  const db = {
    decisionRequest: statefulDecisionTable(rows, options),
    task: { findUnique: async () => ({ userId: 7 }) },
    user: { findUnique: async () => ({ id: 7, email: "owner@example.invalid", displayName: "Owner", photoURL: null }) },
    $transaction: async (run) => run(db),
  };
  const stubs = {
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: null, teamScope: null }) },
    "@/lib/mcp/tasks/agentMutationFence": { lockTaskTeamScope: async () => {}, TaskTeamScopeError: class extends Error {} },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: async () => ({ id: 42 }), taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/listParams": { findIdParamOutOfRange: () => null, idOutOfRangeMessage: () => "" },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async (input) => { comments.push(input); return { id: 9 }; } },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (html) => html },
    "@prisma/client": { DecisionRequestStatus: { Pending: "Pending", Answered: "Answered", Cancelled: "Cancelled" } },
  };
  const { PATCH } = loadModule(OPERATION, stubs);
  const patch = (body) => PATCH(
    new NextRequest("http://localhost/api/mcp/decisions/1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "1" }) }
  );
  return { rows, comments, patch };
}

test("concurrent answers claim the decision once and keep the winning answer", async () => {
  const f = fixture([decisionRow()], { race: true });
  const responses = await Promise.all([
    f.patch({ action: "answer", selected_option: "Yes", note: "ship" }),
    f.patch({ action: "answer", selected_option: "No", note: "hold" }),
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  const conflict = responses.find((response) => response.status === 409);
  assert.equal((await conflict.json()).error, "Decision request is already answered");
  assert.equal(f.comments.length, 1);
  const body = await responses.find((response) => response.status === 200).json();
  assert.equal(body.decision_request.status, "answered");
  assert.equal(f.rows[0].answer, body.decision_request.answer);
  assert.equal(f.rows[0].answerNote, body.decision_request.answerNote);
  assert.ok(f.comments[0].text.includes(body.decision_request.answer));
});

test("concurrent answer and cancel resolve once and never overwrite a resolved decision", async () => {
  const f = fixture([decisionRow()], { race: true });
  const responses = await Promise.all([
    f.patch({ action: "answer", selected_option: "Yes" }),
    f.patch({ action: "cancel" }),
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  const conflict = responses.find((response) => response.status === 409);
  assert.equal((await conflict.json()).error, `Decision request is already ${f.rows[0].status.toLowerCase()}`);
  if (f.rows[0].status === "Answered") {
    assert.equal(responses[0].status, 200);
    assert.equal(responses[1].status, 409);
    assert.equal(f.rows[0].answer, "Yes");
    assert.equal(f.comments.length, 1);
  } else {
    assert.equal(f.rows[0].status, "Cancelled");
    assert.equal(responses[0].status, 409);
    assert.equal(responses[1].status, 200);
    assert.equal(f.rows[0].answer, null);
    assert.equal(f.comments.length, 0);
  }
});

test("sequential answer and cancel still map their fields", async () => {
  const answered = fixture([decisionRow()]);
  const answerResponse = await answered.patch({ action: "answer", selected_option: "No", note: "later" });
  assert.equal(answerResponse.status, 200);
  const answeredBody = await answerResponse.json();
  assert.equal(answeredBody.decision_request.status, "answered");
  assert.equal(answeredBody.decision_request.answer, "No");
  assert.equal(answeredBody.decision_request.answerNote, "later");
  assert.equal(answered.rows[0].answeredById, 7);
  assert.equal(answered.comments.length, 1);

  const cancelled = fixture([decisionRow()]);
  const cancelResponse = await cancelled.patch({ action: "cancel" });
  assert.equal(cancelResponse.status, 200);
  const cancelledBody = await cancelResponse.json();
  assert.equal(cancelledBody.decision_request.status, "cancelled");
  assert.equal(cancelledBody.decision_request.id, 1);
  assert.equal(cancelled.rows[0].status, "Cancelled");
  assert.equal(cancelled.comments.length, 0);
});
