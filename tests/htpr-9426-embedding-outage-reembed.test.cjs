const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const HTPR_10388_BYOK_OPENAI_EMBEDDINGS_FLAG = "htpr-10388-byok-openai-embeddings";

const OUTAGE_BODY = JSON.stringify({ error: { message: "Service temporarily unavailable. Please try again shortly.", type: "service_unavailable_error" } });
const TIMEOUT_BODY = JSON.stringify({ error: { message: "The operation was timeout.", type: "AI_APICallError" } });

function taskRow() {
  return {
    id: "7",
    ticketNumber: "HTPR-7",
    title: "Launch the beta",
    descriptionText: "Ship it on Monday.",
    projectId: 15,
    creatorName: "QA Runner",
    status: "Normal",
    updatedAt: "2026-11-17T13:32:00.000Z",
    searchText: "HTPR-7 Launch the beta Ship it on Monday.",
    uniqueIndex: 7,
    projectTitle: "Product",
  };
}

function commentRow() {
  return {
    id: "70",
    taskId: "7",
    commentText: "Moved to Monday.",
    searchText: "Moved to Monday.",
    creatorName: "QA Runner",
    projectId: 15,
    createdAt: "2026-11-17T13:33:00.000Z",
    taskProjectId: 15,
    taskProjectTitle: "Product",
    taskTicketNumber: "HTPR-7",
    taskTitle: "Launch the beta",
    taskStatus: "Normal",
    taskUpdatedAt: "2026-11-17T13:32:00.000Z",
    taskUniqueIndex: 7,
  };
}

function pageRow() {
  return { id: "5", title: "Roadmap", contentText: "Q1", projectId: 15, projectTitle: "Product", updatedAt: "2026-11-17T13:32:00.000Z", searchText: "Roadmap Q1" };
}

function setup(t, { route, status, statuses }) {
  const writes = [];
  const warnings = [];
  const errors = [];
  const helper = load("src/utils/controllers/turbopuffer/turbopufferHelper.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/flags": {
      HTPR_10388_BYOK_OPENAI_EMBEDDINGS_FLAG,
      ...stubFlags({ [HTPR_10388_BYOK_OPENAI_EMBEDDINGS_FLAG]: true }),
    },
    "@/app/api/ai/_lib/aiUsage": { logAiUsage: async () => {} },
    "@/lib/ai/spend/embeddingRoute": {
      embeddingSpendMode: async () => route,
      withSpendCharge: async (_route, _teamId, _texts, run) => run(),
    },
    "@/lib/turbopuffer": {
      default: { namespace: (name) => ({ write: async (args) => { writes.push({ name, ...args }); } }) },
      turbopufferNamespaces: { task: { name: "tasks" }, comment: { name: "comments" }, page: { name: "pages" } },
    },
  });
  process.env.TURBOPUFFER_EMBEDDINGS_API_KEY = "test-key";
  t.mock.method(console, "warn", (...args) => { warnings.push(args.map(String).join(" ")); });
  t.mock.method(console, "error", (...args) => { errors.push(args.map(String).join(" ")); });
  t.mock.method(globalThis, "setTimeout", (resolve) => { resolve(); return 0; });
  const sequence = statuses ?? [status];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    const current = sequence[Math.min(calls - 1, sequence.length - 1)];
    if (current === 200) return Response.json({ data: [{ index: 0, embedding: Array(1536).fill(0.1) }] });
    return new Response(current === 408 ? TIMEOUT_BODY : OUTAGE_BODY, { status: current });
  });
  return { helper, writes, warnings, errors, calls: () => calls };
}

for (const route of [{ mode: "current" }, { mode: "customer-key", httpKey: "team-key" }]) {
  test(`a 503 outage in ${route.mode} mode writes a keyword row marked for repair and logs no error`, async (t) => {
    const run = setup(t, { route, status: 503 });

    await run.helper.upsertTaskRowsToTurbopuffer([taskRow()]);
    await run.helper.upsertCommentRowsToTurbopuffer([commentRow()]);

    assert.equal(run.calls(), 10, "each write retried the provider five times");
    assert.deepEqual(run.writes.map((write) => write.name), ["tasks", "comments"]);
    for (const write of run.writes) {
      const [written] = write.upsert_rows;
      assert.equal(written.keywordOnly, true);
      assert.equal(written.vector[0], 1);
      assert.equal(written.vector.length, 1536);
    }
    assert.deepEqual(run.errors, [], "a provider outage the repair fixes is a warning, not an error");
    assert.equal(run.warnings.length, 2);
    assert.match(run.warnings[0], /\(503\)/);
  });
}

test("a 408 timeout during comment upsert retries, then writes a keyword row marked for repair and logs a warning, not an error", async (t) => {
  const run = setup(t, { route: { mode: "current" }, status: 408 });

  await run.helper.upsertCommentRowsToTurbopuffer([commentRow()]);

  assert.equal(run.calls(), 5, "the comment write retried the provider five times");
  assert.deepEqual(run.writes.map((write) => write.name), ["comments"]);
  const [written] = run.writes[0].upsert_rows;
  assert.equal(written.keywordOnly, true);
  assert.equal(written.vector[0], 1);
  assert.equal(written.vector.length, 1536);
  assert.deepEqual(run.errors, [], "a timeout the repair fixes is a warning, not an error");
  assert.equal(run.warnings.length, 1);
  assert.match(run.warnings[0], /\(408\)/);
});

test("a transient 408 timeout succeeds with real vectors on retry and logs nothing", async (t) => {
  const run = setup(t, { route: { mode: "current" }, statuses: [408, 200] });

  await run.helper.upsertCommentRowsToTurbopuffer([commentRow()]);

  assert.equal(run.calls(), 2, "the 408 retried once and the retry succeeded");
  const [written] = run.writes[0].upsert_rows;
  assert.equal(written.keywordOnly, false);
  assert.deepEqual(written.vector.slice(0, 3), [0.1, 0.1, 0.1]);
  assert.deepEqual(run.warnings, []);
  assert.deepEqual(run.errors, []);
});

test("a healthy embedding writes the real vector and clears the repair marker", async (t) => {
  const run = setup(t, { route: { mode: "current" }, status: 200 });

  await run.helper.upsertTaskRowsToTurbopuffer([taskRow()]);

  const [written] = run.writes[0].upsert_rows;
  assert.equal(written.keywordOnly, false);
  assert.deepEqual(written.vector.slice(0, 3), [0.1, 0.1, 0.1]);
  assert.deepEqual(run.errors, []);
});

test("a keyword board is never marked for repair, so the sweep cannot loop on it", async (t) => {
  const run = setup(t, { route: { mode: "keyword" }, status: 200 });

  await run.helper.upsertTaskRowsToTurbopuffer([taskRow()]);

  assert.equal(run.calls(), 0);
  const [written] = run.writes[0].upsert_rows;
  assert.equal(written.keywordOnly, false);
  assert.equal(written.vector[0], 1);
});

test("a request the provider refuses stays an error", async (t) => {
  const run = setup(t, { route: { mode: "current" }, status: 400 });

  await run.helper.upsertTaskRowsToTurbopuffer([taskRow()]);

  assert.equal(run.calls(), 1);
  assert.equal(run.writes[0].upsert_rows[0].keywordOnly, true);
  assert.equal(run.errors.length, 1);
  assert.match(run.errors[0], /\(400\)/);
});

test("a page dropped during an outage still logs an error, because no repair covers pages", async (t) => {
  const run = setup(t, { route: { mode: "current" }, status: 503 });

  await run.helper.upsertPageRowsToTurbopuffer([pageRow()]);

  assert.deepEqual(run.writes, []);
  assert.equal(run.errors.length, 2);
  assert.equal(Object.hasOwn(run.helper.pageNamespaceSchema, "keywordOnly"), false);
});

test("the drift repair treats a keyword-only row as drift even when it is fresh", () => {
  const drift = load("src/lib/search/indexDrift.ts", { "@/utils/controllers/turbopuffer/turbopufferHelper": {} });
  const task = { id: 7, title: "Launch the beta", status: "Normal", ticketNumber: "HTPR-7", uniqueIndex: 7, projectId: 15, updatedAt: "2026-11-17T13:32:00.000Z", commentCount: 2 };
  const copy = { ...drift.commentCopyLabels(task), taskUpdatedAt: task.updatedAt };

  assert.equal(drift.taskRowDrifted(task, { updatedAt: task.updatedAt, keywordOnly: true }), true);
  assert.equal(drift.taskRowDrifted(task, { updatedAt: task.updatedAt, keywordOnly: false }), false);
  assert.equal(drift.taskRowDrifted(task, { updatedAt: task.updatedAt }), false);
  assert.equal(drift.commentCopyDrifted(task, { ...copy, keywordOnly: true }), true);
  assert.equal(drift.commentCopyDrifted(task, copy), false);
  assert.equal(drift.commentCopyDriftedByEditClock(task, { ...copy, keywordOnly: true }), true);
  assert.equal(drift.commentCopyDriftedByEditClock(task, copy), false);
});

test("the drift page reads the keyword-only marker from the index", async () => {
  const updatedAt = new Date("2026-11-17T13:32:00.000Z");
  const queries = [];
  const repair = load("src/lib/search/runIndexDriftRepair.ts", {
    "@/lib/prisma": {
      default: {
        task: { findMany: async () => [{ id: 7, title: "Launch the beta", status: "Normal", ticketNumber: "HTPR-7", uniqueIndex: 7, projectId: 15, updatedAt }] },
        comment: { groupBy: async () => [{ taskId: 7, _count: { _all: 1 } }] },
      },
    },
    "@/lib/turbopuffer": {
      default: {
        namespace: (name) => ({
          query: async (body) => {
            queries.push({ name, body });
            if (name === "tasks") return { rows: [{ id: "7", updatedAt: updatedAt.toISOString(), keywordOnly: true }] };
            return { rows: [{ id: "70", taskTitle: "Launch the beta", taskStatus: "Normal", taskTicketNumber: "HTPR-7", taskUniqueIndex: 7, taskProjectId: 15, taskUpdatedAt: updatedAt.toISOString() }] };
          },
        }),
      },
      turbopufferNamespaces: { task: { name: "tasks" }, comment: { name: "comments" } },
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {},
  });

  const page = await repair.loadIndexDriftPage(0, 50);

  assert.equal(page.indexedTasks.get(7).keywordOnly, true);
  assert.equal(page.indexedComments.get(7).keywordOnly, false);
  for (const { body } of queries) assert.ok(body.include_attributes.includes("keywordOnly"));
});
