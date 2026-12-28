const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER = 6;
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const fail = (message) => async () => { throw new Error(message); };

function heldCalls() {
  const started = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const hold = (name, value) => async () => { started.push(name); await held; return value; };
  return { started, hold, release };
}

const routeStub = { taskWriteRoute: (options) => async (request, actor) => options.operation(await request.json(), actor, request) };
const requestWith = (body) => ({ headers: new Headers(), cookies: {}, json: async () => body });

function createTask({ user, project, owner, onBoard, agentId = "agent", bodyAgentId = agentId }) {
  const { POST } = loadModule("src/lib/api/task-writes/create-global.ts", {
    "@/lib/storage/verifyTaskAttachmentLinks": {}, "@/lib/planLimits": {}, "@/lib/media/inlineAgentImages.server": {},
    "@/lib/auth/agentScope": {}, "@/utils/controllers/tasks/parentTaskAccess": {}, "@/lib/ai/taskWriterDueDate": {},
    "@prisma/client": { Prisma: {} }, "@/lib/ai/composeTaskTarget": {}, "@/lib/telemetry/savedWork": {},
    "@/utils/controllers/tasks/getNextUniqueTaskIndex": {}, "@/utils/generateRank": {},
    "@/lib/mcp/webhooks/taskEvents": {}, "@/lib/mcp/webhooks/outbox": {}, "@/lib/agentWebhooks/outbox": {},
    "@/lib/prisma": { default: { user: { findUnique: user }, ...(project ? { project: { findFirst: project } } : {}) } },
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session", verifySession: () => ({ agentId }) },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => ({ message: "Board is archived" }) },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: onBoard },
    "./create-global-effects": { getActiveAgentOwnerId: owner },
    "./route": routeStub,
  });
  return POST(requestWith({ title: "Task", projectId: 15, agentId: bodyAgentId }), { userId: USER });
}

const allowed = { user: async () => ({ id: USER }), owner: async () => USER, onBoard: async () => true, project: async () => ({ id: 15 }) };
const outcome = async (overrides) => {
  const response = await createTask({ ...allowed, ...overrides });
  return [response.status, (await response.json()).message];
};

test("task creation starts every access lookup together", async () => {
  const { started, hold, release } = heldCalls();
  const pending = outcome({ user: hold("user", { id: USER }), owner: hold("owner", USER), onBoard: hold("board", true), project: hold("project", { id: 15 }) });
  await nextTurn();
  await nextTurn();
  assert.deepEqual([...started].sort(), ["board", "owner", "project", "user"]);
  release();
  assert.deepEqual(await pending, [400, "Board is archived"]);
});

test("task creation keeps its refusal order", async () => {
  const down = { owner: fail("owner down"), onBoard: fail("board down"), project: fail("project down") };
  const missingUser = async () => null;
  assert.deepEqual(await outcome({ ...down, user: missingUser }), [401, "Unauthorized"]);
  assert.deepEqual(await outcome({ user: missingUser, project: undefined }), [401, "Unauthorized"]);
  assert.deepEqual(await outcome({ user: missingUser, bodyAgentId: "other" }), [401, "Unauthorized"]);
  assert.deepEqual(await outcome({ ...down, bodyAgentId: "other" }), [403, "Agent id does not match authenticated session"]);
  assert.deepEqual(await outcome({ ...down, owner: async () => 99 }), [403, "Forbidden"]);
  assert.deepEqual(await outcome({ ...down, owner: allowed.owner, onBoard: async () => false }), [403, "Forbidden"]);
  assert.deepEqual(await outcome({ project: async () => null }), [403, "Forbidden"]);
  await assert.rejects(outcome({ ...down, user: fail("user down") }), /user down/);
  await assert.rejects(outcome(down), /owner down/);
  await assert.rejects(outcome({ ...down, owner: allowed.owner }), /board down/);
  await assert.rejects(outcome({ project: fail("project down") }), /project down/);
});

test("an unmatched agent id starts no agent or board lookup", async () => {
  const { started, hold, release } = heldCalls();
  release();
  await outcome({ owner: hold("owner"), onBoard: hold("board"), project: hold("project"), bodyAgentId: "other" });
  assert.deepEqual(started, []);
});

function saveView(name, { hold, finished, slug = null, setAsDefault = false }) {
  const view = { id: "view", userId: USER, title: "QA", slug, project_view_id: "pv", project_view: { projectId: 15 } };
  const finish = (label) => async () => { finished.push(label); return view; };
  const prisma = {
    project: { findFirst: async () => ({ id: 15 }) },
    project_View: { upsert: async () => ({ id: "pv", default_view: null }), update: hold("default") },
    view: { findFirst: async () => view, update: finish("slug-write"), delete: finish("draft-removed") },
    view_Last_Used: { upsert: hold("last-used") },
    user_Project_View: { upsert: hold("user-view", { unsavedViewId: "draft" }) },
  };
  const { POST } = loadModule(`src/lib/api/project-writes/views/${name}.ts`, {
    "@/lib/api/task-writes/route": routeStub,
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/sessionUserRecord": {}, "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { default: async () => ({ id: "pv" }), getUniqueSlug: hold("slug", "qa") },
    "@/utils/controllers/projects/views/boardFilterWriteLock": {
      MissingBoardFilterLabelError: class extends Error {}, ManagedSmartSplitMutationError: class extends Error {},
      assertViewIsNotManagedSmartSplit: async () => {},
      withBoardFilterWriteLock: async (_id, _filters, run) => run({ view: { update: async () => view } }),
    },
    "@/utils/controllers/section/viewHelpers": {},
    "@/utils/controllers/section/viewColumnVisibility": { viewColumnsToWrite: () => null },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getBoardLayoutRequestUpdate: () => ({}), sanitizeBoardLayout: () => null, sanitizeTableSort: () => ({ column: null, direction: null }) },
  });
  return POST(requestWith({ projectId: 15, viewId: "view", viewTitle: "QA", visibility: "Public", view_settings: {}, setAsDefault }), { id: USER, userId: USER });
}

for (const [name, options, lookups, writes, expected] of [
  ["create-view", { setAsDefault: true }, ["last-used", "user-view", "default", "slug"], ["draft-removed", "slug-write"], { project_view_updated: { id: "pv" } }],
  ["create-view", { slug: "saved" }, ["last-used", "user-view"], ["draft-removed"], { view: "saved", project_view_updated: { id: "pv" } }],
  ["update-view", {}, ["last-used", "user-view"], ["draft-removed"], { id: "pv" }],
]) {
  test(`${name} overlaps ${lookups.join(", ")} before removing the draft`, async () => {
    const { started, hold, release } = heldCalls(), finished = [];
    const pending = saveView(name, { ...options, hold, finished });
    await nextTurn();
    assert.deepEqual(started, lookups);
    assert.deepEqual(finished, []);
    release();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), expected);
    assert.deepEqual(finished, writes);
  });
}
