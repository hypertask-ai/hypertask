const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const sessionStub = { getSessionUser: async () => ({ userId: 42 }) };

function createResponse() {
  return {
    statusCode: undefined,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function shareHarness({ project = { id: 15 }, shared = { id: "share-1", task: { id: 7 } } } = {}) {
  const queries = {};
  const { default: handler } = loadModule("src/pages/api/share/createShareLink.ts", {
    "@prisma/client": {},
    "@/lib/agents/publicAgent": { redactAgentIdentitiesForPublicShare: (value) => value },
    "@/lib/auth/getSessionUser": sessionStub,
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/prisma": { default: {
      project: { findFirst: async (args) => { queries.project = args; return project; } },
      task: { findFirst: async (args) => { queries.task = args; return { id: 7 }; } },
      taskSharing: {
        findMany: async (args) => { queries.links = args; return [{ id: "share-1", shareType: "Private" }]; },
        findFirst: async (args) => { queries.shared = args; return shared; },
      },
    } },
  });
  const send = async (request) => {
    const res = createResponse();
    await handler({ headers: {}, ...request }, res);
    return res;
  };
  return { queries, send };
}

test("changing notification status joins the user read and returns the user", async () => {
  const user = { id: 42, UserSetting: { notification: true }, userPicture: null };
  const queries = {};
  const { default: changeNotificationStatus } = loadModule(
    "src/utils/controllers/notifications/changeNotificationStatus.ts",
    {
      "@prisma/client": {},
      "@/lib/prisma": { default: {
        userSetting: { update: async (args) => { queries.setting = args; return {}; } },
        user: { findFirst: async (args) => { queries.user = args; return user; } },
      } },
    },
  );
  assert.deepEqual(await changeNotificationStatus(42, true), { status: 200, res: user });
  assert.deepEqual(queries.setting, { where: { userId: 42 }, data: { notification: true } });
  assert.deepEqual(queries.user, {
    where: { id: 42 },
    relationLoadStrategy: "join",
    include: { UserSetting: true, userPicture: true },
  });
});

test("updating a profile picture joins the returned relations", async () => {
  const updateUser = { id: 42, photoURL: "https://example.com/a.png" };
  const queries = {};
  const { POST } = loadModule("src/app/api/users/updateProfilePicture/route.ts", {
    "@/lib/auth/getSessionUser": sessionStub,
    "@/lib/prisma": { default: {
      userPicture: { update: async () => ({ basePhotoURL: "", displayName: "Ada" }) },
      user: { update: async (args) => { queries.user = args; return updateUser; } },
    } },
  });
  const send = (body) => POST(new Request("https://example.invalid/api/users/updateProfilePicture", { method: "POST", body: JSON.stringify(body) }));
  const res = await send({ url: "https://example.com/a.png" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { updateUser });
  assert.deepEqual(queries.user, {
    where: { id: 42 },
    data: { photoURL: "https://example.com/a.png" },
    relationLoadStrategy: "join",
    include: { UserSetting: true, userPicture: true },
  });
  assert.equal((await send({ url: null, displayName: null })).status, 200);
  assert.deepEqual(queries.user.data, { photoURL: "", displayName: "Ada" });
  assert.equal((await send({ url: 7 })).status, 400);
});

test("reading a share link joins its task", async () => {
  const h = shareHarness();
  const res = await h.send({ method: "GET", query: { shareId: "share-1" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { taskShared: { id: "share-1", task: { id: 7 } } });
  assert.equal(h.queries.shared.relationLoadStrategy, "join");
  assert.deepEqual(h.queries.shared.include, { task: true });
  assert.deepEqual(h.queries.shared.where, { id: "share-1", task: { project: { ownerId: 42 } } });
});

test("creating a share link reads only the project id", async () => {
  const h = shareHarness();
  const res = await h.send({ method: "POST", body: { taskId: 7, projectId: 15 } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.id, "share-1");
  assert.deepEqual(h.queries.project, {
    where: { id: 15, status: "Normal", ownerId: 42 },
    select: { id: true },
  });
});

test("creating a share link on an unreachable project answers 404", async () => {
  const h = shareHarness({ project: null });
  const res = await h.send({ method: "POST", body: { taskId: 7, projectId: 15 } });
  assert.equal(res.statusCode, 404);
  assert.equal(h.queries.links, undefined);
});

function loadHelpers(prisma) {
  return loadModule("src/lib/ai/tools/helpers.ts", {
    "@prisma/client": { Prisma: {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/agents": {},
    "@/lib/auth/agentTeamScope": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/constants/constants": {
      PriorityConstants: [{ priority_index: 3, Priority_Value: "High" }],
      EstimateConstants: [{ estimate_index: 2, estimate_value: "S" }],
    },
    "@/utils/controllers/activities/CreatePriorityActivity": { default: async () => {} },
    "@/utils/controllers/activities/createEstimateActivity": { default: async () => {} },
    "@/lib/mcp/tasks/mappers": {},
    "@/lib/agents/publicAgent": {},
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [] },
    "@/lib/mcp/attachments/constants": {},
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
  });
}

test("finding a draft joins its task, board and author", async () => {
  const draft = { id: 5, task: { project: { ownerId: 42, members: [] } }, user: { id: 42 } };
  let query;
  const { findDraftWithAccess } = loadHelpers({
    drafts: { findUnique: async (args) => { query = args; return draft; } },
  });
  assert.equal(await findDraftWithAccess(5), draft);
  assert.deepEqual(query.where, { id: 5 });
  assert.equal(query.relationLoadStrategy, "join");
  assert.deepEqual(Object.keys(query.include), ["task", "user"]);
});

test("priority and estimate updates join the current value and report a missing task", async () => {
  const queries = [];
  const { applyPriorityUpdate, applyEstimateUpdate } = loadHelpers({
    task: { findUnique: async (args) => { queries.push(args); return null; } },
  });
  const missing = { error: "Task not found" };
  assert.deepEqual(await applyPriorityUpdate(7, "High", 42, { id: 42 }), missing);
  assert.deepEqual(await applyEstimateUpdate(7, 2, 42, { id: 42 }), missing);
  assert.deepEqual(queries, [
    { where: { id: 7 }, relationLoadStrategy: "join", select: { projectId: true, sectionId: true, priority: true } },
    { where: { id: 7 }, relationLoadStrategy: "join", select: { projectId: true, sectionId: true, estimate: true } },
  ]);
});
