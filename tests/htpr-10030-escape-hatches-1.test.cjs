const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const routeStub = { taskWriteRoute: (options) => options };
const realtime = (calls) => ({ broadcastBoardChange: (...args) => calls.push(args) });

test("parent writes preserve controller arguments, responses, and board notifications", async () => {
  for (const [file, body, change, missing] of [
    ["add-parent", { orphanId: 7, parentId: 8 }, { id: 7, parentTaskId: 8 }, { status: 400, json: { message: "Missing Required Data" } }],
    ["remove-parent", { childId: 7 }, { id: 7, parentTaskId: null }, { status: 200, json: "Missing Required Data" }],
  ]) {
    const calls = [];
    const actor = { id: 3 };
    const result = { status: 200, json: { id: 7, projectId: 15 } };
    const { POST } = loadModule(`src/lib/api/task-writes/${file}.ts`, {
      "./route": routeStub,
      "@/lib/realtime/server": realtime(calls),
      "@/lib/auth/sessionUserRecord": {},
      "@/utils/controllers/tasks/single": { updateTaskSingle: async (input, user) => {
        assert.deepEqual(input, change);
        assert.equal(user, actor);
        return result;
      } },
    });
    const response = await POST.operation(body, actor);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), result.json);
    assert.deepEqual(calls, [[15, { originUserId: 3 }]]);
    const refused = await POST.operation({}, actor);
    assert.deepEqual({ status: refused.status, json: await refused.json() }, missing);
  }
});

test("section writes retain response project and fallback project notifications", async () => {
  for (const projectId of [15, undefined]) {
    const calls = [];
    const { POST } = loadModule("src/lib/api/section-writes/update.ts", {
      "@/lib/api/task-writes/route": routeStub,
      "@/lib/realtime/server": realtime(calls),
      "./response": { sectionWriteJson: (json, status) => ({ json, status }) },
      "@/utils/controllers/section/update": { default: async () => ({ status: 204, json: { projectId } }) },
    });
    assert.equal((await POST.operation({ sectionId: 4, newSection: { projectId: 19 } }, { userId: 3 })).status, 204);
    assert.deepEqual(calls, [[projectId ?? 19, { originUserId: 3 }]]);
  }
});

test("relations preserve lookup query and notify each affected board once", async () => {
  const calls = [];
  const result = [{ targetTask: { projectId: 15 } }, { targetTask: { projectId: 19 } }];
  const { POST } = loadModule("src/lib/api/task-writes/add-relations.ts", {
    "./route": routeStub,
    "@/lib/realtime/server": realtime(calls),
    "@/lib/prisma": { default: { task: { findUnique: async (query) => {
      assert.deepEqual(query, { where: { id: 7 }, select: { projectId: true } });
      return { projectId: 15 };
    } } } },
    "@/utils/controllers/tasks/addRelatedTasks": {
      isTaskRelationType: (value) => value === "RelatedTo",
      addRelatedTasks: async () => ({ status: 200, json: result }),
    },
  });
  const response = await POST.operation({ relations: { currentTaskId: "7" } }, { userId: 3 });
  assert.deepEqual(await response.json(), result);
  assert.deepEqual(calls, [[15], [19]]);
  const invalid = await POST.operation({ relations: { relatedTasks: [{ relationType: "invalid" }] } }, { userId: 3 });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { message: "Invalid relation type" });
});

test("write schemas preserve truthy inputs and reject missing fields without coercing IDs", () => {
  const stubs = Object.fromEntries([
    "@/lib/flags", "@/lib/flags/keys",
    "@/lib/planLimits", "@/lib/prisma", "@/lib/auth/session", "@/lib/auth/getSessionUser",
    "@/lib/auth/resolveActingAgent", "@/lib/auth/sessionUserRecord", "@/lib/realtime/server",
    "@/lib/ai/humanBoardActivity", "@/lib/media/inlineAgentImages.server", "./create-fullscreen",
    "@/utils/controllers/tasks/create", "@/utils/generateRank", "@/utils/controllers/tasks/single",
    "@/utils/controllers/tasks/invokeTaskDelete", "@/lib/db/softDeleteReads",
    "@/utils/controllers/projects/getAllIncludes", "@/utils/controllers/projects/archivedBoardTickets",
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove",
    "@/utils/controllers/activities/createArchiveActivity", "@/utils/controllers/tasks/duedateQueue",
    "@/utils/controllers/notifications/broadcastInboxForTask",
  ].map((name) => [name, {}]));
  for (const [file, valid, invalid] of [
    ["archive", [{ taskId: 7, status: "Archive" }, { taskId: "7", status: "anything" }], [{ taskId: 0, status: "Archive" }, {}]],
    ["create", [{ fullScreenTask: true }, { title: "task", projectId: "15" }], [{ title: "", projectId: 15 }, {}]],
    ["delete", [{ parsedTaskId: 0 }, { parsedTaskId: 7 }], [{ parsedTaskId: "7" }, { parsedTaskId: -1 }, { parsedTaskId: 1.5 }, {}]],
  ]) {
    let schema;
    loadModule(`src/lib/api/task-writes/${file}.ts`, {
      ...stubs, "./route": { taskWriteRoute: (options) => { schema = options.schema; return options; } },
    });
    for (const body of valid) assert.equal(schema.safeParse(body).success, true, file);
    for (const body of [...invalid, null, undefined]) assert.equal(schema.safeParse(body).success, false, file);
  }
});

test("drift page loading preserves strong-consistency queries and indexed attributes", async () => {
  const queries = [];
  const { loadIndexDriftPage } = loadModule("src/lib/search/runIndexDriftRepair.ts", {
    "@/lib/prisma": { default: {
      task: { findMany: async () => [{ id: 7, title: "task", projectId: 15, updatedAt: null }] },
      comment: { groupBy: async () => [{ taskId: 7, _count: { _all: 1 } }] },
    } },
    "@/lib/turbopuffer": {
      default: { namespace: (name) => ({ query: async (body) => {
        queries.push({ name, body });
        return { rows: name === "tasks" ? [{ id: "7", updatedAt: "today", keywordOnly: true }] : [{ taskTitle: "task", taskProjectId: 15 }] };
      } }) },
      turbopufferNamespaces: { task: { name: "tasks" }, comment: { name: "comments" } },
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {},
  });
  const page = await loadIndexDriftPage(0, 50);
  assert.deepEqual(page.indexedTasks.get(7), { updatedAt: "today", keywordOnly: true });
  assert.equal(page.indexedComments.get(7).taskProjectId, "15");
  assert.deepEqual(queries, [
    { name: "tasks", body: {
      filters: ["id", "In", ["7"]], rank_by: ["id", "asc"], top_k: 1,
      include_attributes: ["updatedAt", "keywordOnly"], consistency: { level: "strong" },
    } },
    { name: "comments", body: {
      filters: ["taskId", "Eq", "7"], rank_by: ["taskUpdatedAt", "asc"], top_k: 1,
      include_attributes: ["taskTitle", "taskStatus", "taskTicketNumber", "taskUniqueIndex", "taskProjectId", "taskUpdatedAt", "keywordOnly"],
      consistency: { level: "strong" },
    } },
  ]);
});

test("authentication preserves user and redirects with or without settings", async () => {
  for (const settings of [undefined, { onboardingTourStatus: true, trialStatus: false }]) {
    const user = { id: 3, email: "user@example.test", UserSetting: settings };
    const { AuthService } = loadModule("src/lib/services/authService.ts", {
      "@/utils/controllers/users/update_or_create_user": { default: async () => ({ status: 200, res: { user } }) },
      "@/lib/clientCookies": {}, "@/lib/auth/slimUserCookie": {}, "@/lib/auth/themeCookie": {},
      "@/lib/configs/auth.config": { default: {} }, "@/lib/themePreferences": {},
    }, { globals: { fetch: async (url, options) => {
      assert.equal(url, "https://example.test/api/projects/getAll");
      assert.deepEqual(JSON.parse(options.body), { userId: 3 });
      return { ok: true, json: async () => [{ id: 15 }] };
    } } });
    const result = await AuthService.completeAuthentication(
      { uid: "uid", email: user.email }, false, undefined, "google", "https://example.test",
    );
    assert.equal(result.success, true);
    assert.equal(result.user, user);
    assert.equal(result.redirectUrl, settings ? "/project?id=15" : "/onboarding?projectId=15&teamTitle=MyTeam&id=");
  }
});

test("Firebase diagnostics preserve optional credential fields and cache the app", () => {
  for (const credential of [undefined, { clientEmail: "admin@example.test", privateKey: "key" }, {}]) {
    let reads = 0;
    const app = { options: { projectId: "project", credential }, name: "test" };
    const firebase = loadModule("src/lib/firebase-admin.ts", {
      "firebase-admin/app": { getApp: () => { reads += 1; return app; } },
      "firebase-admin/auth": { getAuth: (value) => value },
      "@/lib/firebaseServiceAccount": {},
    });
    assert.deepEqual(firebase.debugFirebaseAdmin(), {
      projectId: "project", clientEmail: credential?.clientEmail,
      hasPrivateKey: !!credential?.privateKey, appName: "test",
    });
    assert.equal(firebase.getAuth(), app);
    assert.equal(reads, 1);
  }
});
