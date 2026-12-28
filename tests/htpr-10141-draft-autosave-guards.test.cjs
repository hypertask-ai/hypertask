const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

function draftRoute({ task = null, existing = null } = {}) {
  const upserts = [];
  const handler = callAppRoute(loadModule("src/app/api/drafts/updateDraft/route.ts", {
    "@/lib/prisma": {
      default: {
        task: { findFirst: async () => task, findUnique: async () => task },
        drafts: {
          findUnique: async () => existing,
          upsert: async (args) => {
            upserts.push(args);
            return { id: 1, ...args.create };
          },
        },
      },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
  }));
  const send = async (body, method = "POST") => {
    const result = { status: 200, body: undefined };
    await handler({ method, headers: {}, body }, {
      status(code) {
        result.status = code;
        return this;
      },
      json(value) {
        result.body = value;
        return this;
      },
    });
    return result;
  };
  return { upserts, send };
}

const draft = (extra) => ({ content: "<p>x</p>", taskId: 101, type: "Description", projectId: 15, ...extra });
const skipped = { status: 200, body: { skipped: true, stale: true } };

test("a draft based on an older task version is skipped", async () => {
  const route = draftRoute({ task: { id: 101, status: "Normal", updatedAt: new Date("2026-10-06T12:00:10.000Z") } });
  assert.deepEqual(await route.send(draft({ baseTaskUpdatedAt: "2026-10-06T12:00:00.000Z" })), skipped);
  assert.equal(route.upserts.length, 0);
});

test("a newly created task with no updatedAt falls back to createdAt for the freshness check", async () => {
  const route = draftRoute({
    task: { id: 101, status: "Normal", updatedAt: null, createdAt: new Date("2026-10-06T12:00:10.000Z") },
  });
  assert.deepEqual(await route.send(draft({ baseTaskUpdatedAt: "2026-10-06T12:00:00.000Z" })), skipped);
  assert.equal(route.upserts.length, 0);
});

test("a draft for a deleted task is skipped", async () => {
  const route = draftRoute({ task: { id: 101, status: "Deleted", updatedAt: new Date("2026-10-06T12:00:00.000Z") } });
  assert.deepEqual(await route.send(draft({ baseTaskUpdatedAt: "2026-10-06T12:00:00.000Z" })), skipped);
  assert.equal(route.upserts.length, 0);
});

test("a draft older than the stored draft never overwrites it", async () => {
  const route = draftRoute({
    task: { id: 101, status: "Normal", updatedAt: new Date("2026-10-06T10:00:00.000Z") },
    existing: { updatedAt: new Date("2026-10-06T12:00:10.000Z") },
  });
  assert.deepEqual(
    await route.send(draft({ baseTaskUpdatedAt: "2026-10-06T11:00:00.000Z", clientUpdatedAt: "2026-10-06T12:00:00.000Z" })),
    skipped,
  );
  assert.equal(route.upserts.length, 0);
});

test("a non-POST draft write is rejected", async () => {
  const route = draftRoute();
  assert.deepEqual(await route.send({}, "GET"), { status: 405, body: { message: "Method not allowed" } });
  assert.equal(route.upserts.length, 0);
});

test("a draft with missing fields or a bad timestamp is rejected", async () => {
  const route = draftRoute({ task: { id: 101, status: "Normal", updatedAt: null } });
  const rejected = (message) => ({ status: 400, body: { message } });
  for (const field of ["content", "taskId", "type"]) {
    assert.deepEqual(await route.send(draft({ [field]: undefined })), rejected("Missing Required Information"));
  }
  assert.deepEqual(await route.send(draft({ baseTaskUpdatedAt: "nope" })), rejected("Invalid baseTaskUpdatedAt"));
  assert.deepEqual(await route.send(draft({ clientUpdatedAt: true })), rejected("Invalid clientUpdatedAt"));
  assert.equal(route.upserts.length, 0);
});

test("null timestamps are treated as absent", async () => {
  const route = draftRoute({ task: { id: 101, projectId: 15, status: "Normal", updatedAt: new Date() } });
  assert.equal((await route.send(draft({ baseTaskUpdatedAt: null, clientUpdatedAt: null }))).status, 200);
  assert.equal("updatedAt" in route.upserts[0].update, false);
});

test("description and comment draft saves keep their own cancel scope", async (t) => {
  const pending = [];
  t.mock.method(global, "fetch", (_url, options) => new Promise((resolve) => pending.push({ options, resolve })));
  const api = loadModule("src/utils/api/Task Detail/index.ts", {
    "@/hooks/General/useGetUserPreferences": {},
    "@/utils/api/global/apiHelpers/getTaskDetailMeta": {},
    "@/lib/storage/uploadViaApi": {},
  });

  const description = api.updateDraftHelper(15, 101, 7, "Description", "draft", undefined, new Date("2026-10-06T12:00:00.000Z"));
  const comment = api.updateDraftHelper(15, 101, 7, "Comment", "note");
  assert.equal(pending.length, 2);
  assert.equal(pending[0].options.signal.aborted, false);
  assert.equal(pending[1].options.signal.aborted, false);
  assert.equal(JSON.parse(pending[0].options.body).baseTaskUpdatedAt, "2026-10-06T12:00:00.000Z");
  assert.equal(typeof JSON.parse(pending[1].options.body).clientUpdatedAt, "number");

  api.cancelPendingDraftUpdates(101, "Description");
  assert.equal(pending[0].options.signal.aborted, true);
  assert.equal(pending[1].options.signal.aborted, false);

  pending[0].resolve(Response.json({ id: 1 }));
  pending[1].resolve(Response.json({ id: 2 }));
  assert.equal(await description, undefined);
  assert.equal((await comment).data.id, 2);
});

test("task saves forward the conflict guards and reject a bad timestamp", async () => {
  const writes = [];
  const PUT = loadModule("src/lib/api/task-writes/update.ts", {
    "./route": {
      taskWriteRoute: (options) => async (request) =>
        options.operation(await request.json(), { userId: 7, source: "better-auth", teamScope: null }),
    },
    "@/lib/prisma": {
      default: {
        task: { findUnique: async () => ({ projectId: 15 }) },
        user: { findUnique: async () => ({ displayName: "QA" }) },
        agent: { findFirst: async () => null },
        project: { findFirst: async () => ({ id: 15 }) },
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/tasks/single": {
      updateTaskSingle: async (newTask, _user, _agentId, options) => {
        writes.push(options);
        return { status: 200, json: newTask };
      },
    },
    "@/lib/realtime/server": { broadcastBoardChange() {}, broadcastTaskChange: async () => {} },
    "@/lib/ai/humanBoardActivity": { recordHumanBoardActivity: () => {} },
    "@/utils/controllers/comments/extractTaskReferences": { extractTaskReferencesFromCommentText: () => [] },
    "@/utils/controllers/tasks/addRelatedTasks": { addRelatedTasks: async () => {} },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 402, body: {} }) },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
  }).PUT;
  const send = (body) => PUT({ headers: new Headers(), json: async () => body });

  const guarded = await send({
    newTask: { id: 101, title: "T" },
    expectedUpdatedAt: "2026-10-06T12:00:00.000Z",
    expectedDescription: "<p>old</p>",
    expectedTitle: "T",
  });
  assert.equal(guarded.status, 200);
  assert.equal(writes[0].expectedUpdatedAt.getTime(), Date.parse("2026-10-06T12:00:00.000Z"));
  assert.equal(writes[0].expectedDescription, "<p>old</p>");
  assert.equal(writes[0].expectedTitle, "T");

  await send({ newTask: { id: 101, title: "T" } });
  assert.equal("expectedUpdatedAt" in writes[1], false);

  const invalid = await send({ newTask: { id: 101 }, expectedUpdatedAt: "not-a-date" });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).message, "Invalid expectedUpdatedAt");
  assert.equal(writes.length, 2);
});
