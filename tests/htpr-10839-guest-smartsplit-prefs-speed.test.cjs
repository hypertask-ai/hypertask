const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const jsonResponse = (body, status) => ({ body, status });
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const smartFilters = (id, value) => ({
  matchFilters: "ALL",
  addedFilters: [{ type: "Labels", match: "ANY", searchPayload: [{ id, value }] }],
});

function smartSplitRoute(tx) {
  return loadModule("src/lib/api/project-writes/views/smart-split.ts", {
    "@/lib/api/task-writes/route": {
      taskWriteRoute: ({ operation }) => (request, session) => operation(request.body, session),
    },
    "./response": { viewWriteJson: jsonResponse },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@prisma/client": { Prisma: { JsonNull: null } },
    "@/lib/ai/labelClassifier": { scheduleBackfillAiLabel: () => {} },
    "@/lib/prisma": {
      default: {
        project: { findFirst: async () => ({ id: 15 }) },
        $transaction: async (operation) => operation(tx),
      },
    },
    "@/lib/table-view/tableGroupByTag": { sanitizeTableGrouping: () => null },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (filters) => filters },
    "@/utils/controllers/projects/views/boardFilterWriteLock": { acquireBoardFilterWriteLock: async () => {} },
  });
}

async function createSplitWithSlugs(slugs) {
  const slugReads = [];
  const singleSlugReads = [];
  const route = smartSplitRoute({
    project_View: { findUnique: async () => ({ id: "project-view", default_view: {} }) },
    label: { findFirst: async () => null, create: async ({ data }) => data },
    view: {
      findFirst: async ({ where }) => {
        if (where.slug) singleSlugReads.push(where);
        return null;
      },
      findMany: async ({ where }) => {
        slugReads.push(where);
        return slugs
          .filter((slug) => slug.startsWith(where.slug.startsWith))
          .map((slug) => ({ slug }));
      },
      create: async ({ data }) => data,
    },
  });
  const response = await route.POST(
    { body: { projectId: 15, name: "Needs Design", prompt: "Design work" } },
    { userId: 6 },
  );
  assert.equal(response.status, 201);
  return { slug: response.body.view.slug, slugReads, singleSlugReads };
}

function renameFixture({ protectedViews = [], linkedViews = [] }) {
  const paired = {
    id: "pair",
    slug: "smart",
    project_view_id: "project-view",
    board_filters: smartFilters("pair", "Smart"),
  };
  const scans = { active: 0, peak: 0 };
  const updates = { active: 0, peak: 0, ids: [], data: new Map() };
  const slugReads = [];
  const track = async (counter, result) => {
    counter.active += 1;
    counter.peak = Math.max(counter.peak, counter.active);
    await nextTurn();
    counter.active -= 1;
    return result;
  };
  const route = smartSplitRoute({
    label: {
      findMany: async () => [{ id: "pair", value: "Smart", ai_prompt: "Work", projectId: 15 }],
      findFirst: async () => null,
      update: async () => ({}),
    },
    view: {
      findFirst: async ({ where }) => (where.id === "pair" ? paired : null),
      findMany: async ({ where }) => {
        if (where.slug) {
          slugReads.push(where);
          return [];
        }
        return track(scans, where.userId?.not ? protectedViews : linkedViews);
      },
      update: async ({ where, data }) => {
        updates.ids.push(where.id);
        updates.data.set(where.id, data);
        return track(updates, { slug: data.slug });
      },
    },
  });
  const rename = () => route.PATCH(
    { body: { projectId: 15, viewId: "pair", name: "Renamed", prompt: "Work" } },
    { userId: 6 },
  );
  return { rename, scans, updates, slugReads };
}

test("a new smart split takes the first free slug with a single lookup", async () => {
  const cases = [
    [[], "needs-design"],
    [["needs-design-later"], "needs-design"],
    [["needs-design"], "needs-design-2"],
    [["needs-design", "needs-design-2"], "needs-design-3"],
    [["needs-design", "needs-design-3"], "needs-design-2"],
  ];
  for (const [slugs, expected] of cases) {
    const result = await createSplitWithSlugs(slugs);
    assert.equal(result.slug, expected);
    assert.equal(result.slugReads.length, 1);
    assert.equal(result.slugReads[0].project_view_id, "project-view");
    assert.deepEqual(result.singleSlugReads, []);
  }
});

test("renaming a smart split overlaps both view scans and the dependent updates", async () => {
  const fixture = renameFixture({
    linkedViews: [
      { id: "first", board_filters: smartFilters("pair", "Smart") },
      { id: "second", board_filters: smartFilters("pair", "Smart") },
      { id: "unrelated", board_filters: smartFilters("other", "Other") },
    ],
  });
  const response = await fixture.rename();
  assert.equal(response.status, 200);
  assert.equal(response.body.slug, "renamed");
  assert.deepEqual(fixture.slugReads.map((where) => where.id), [{ not: "pair" }]);
  assert.equal(fixture.scans.peak, 2);
  assert.equal(fixture.updates.peak, 2);
  assert.deepEqual(fixture.updates.ids, ["pair", "first", "second"]);
  for (const id of ["first", "second"]) {
    assert.equal(
      fixture.updates.data.get(id).board_filters.addedFilters[0].searchPayload[0].value,
      "Renamed",
    );
  }
});

test("another member's private view still blocks dependent updates with a 409", async () => {
  const fixture = renameFixture({
    protectedViews: [{ board_filters: smartFilters("pair", "Smart") }],
    linkedViews: [{ id: "first", board_filters: smartFilters("pair", "Smart") }],
  });
  const response = await fixture.rename();
  assert.equal(response.status, 409);
  assert.match(response.body.message, /another member's private view/i);
  assert.equal(fixture.scans.peak, 2);
  assert.deepEqual(fixture.updates.ids, ["pair"]);
});

function preferencesFixture(body) {
  const reads = [];
  const writes = [];
  const route = loadModule("src/app/api/users/preferences/route.ts", {
    "@/lib/ai/htpr7038ModelReset": { ensureHtpr7038ModelReset: async () => "done" },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 7 }) },
    "@/lib/flags": stubFlags({ "htpr-9004-thinking-effort": true, "htpr-9686-hide-left-sidebar": false }),
    "@/lib/mcp/readJsonBody": { readJsonBody: async () => ({ ok: true, body }) },
    "next/server": { NextResponse: { json: (data, options) => jsonResponse(data, options?.status ?? 200) } },
    "next/headers": {},
    "@/lib/prisma": {
      default: {
        userSetting: {
          findUnique: async (args) => {
            reads.push(args);
            return {
              aiModelPreferences: { taskWriter: "saved-model" },
              emojiFrequency: { smile: 5, wave: 1 },
            };
          },
          update: async ({ data }) => {
            writes.push(data);
            return data;
          },
        },
      },
    },
    "@prisma/client": {},
    "@/utils/controllers/users/fetch_preferences": { invalidateUserPreferenceCache: async () => {} },
    "@/lib/aiModelOptions": {
      aiImageModelDefinitions: [],
      AUTO_MODEL_OPTION_ID: "auto",
      getAiModelOptionById: () => null,
    },
    "@/utils/helperFunctions/sanitizeRichHtml": {},
    "@/lib/dictationProvider": {},
    "@/lib/configs/boardSortMode.config": {},
    "@/lib/configs/allTasks.config": {},
    "@/models/Calendar/model": {},
  });
  return { post: () => route.POST({ headers: {} }), reads, writes };
}

test("saving model and emoji preferences together reads the saved settings once", async () => {
  const fixture = preferencesFixture({
    aiModelPreferences: { aiChat: "auto" },
    emojiFrequency: { smile: 3, wave: 4 },
  });
  assert.equal((await fixture.post()).status, 200);
  assert.equal(fixture.reads.length, 1);
  assert.deepEqual(fixture.reads[0].where, { userId: 7 });
  assert.deepEqual(fixture.writes, [{
    aiModelPreferences: { taskWriter: "saved-model", aiChat: "auto" },
    emojiFrequency: { smile: 5, wave: 4 },
  }]);
});

test("saving thinking and emoji preferences together reads the saved settings once", async () => {
  const fixture = preferencesFixture({
    aiThinkingPreference: { enabled: true, effort: "high" },
    emojiFrequency: { wave: 2 },
  });
  assert.equal((await fixture.post()).status, 200);
  assert.equal(fixture.reads.length, 1);
  assert.deepEqual(fixture.writes, [{
    aiModelPreferences: { taskWriter: "saved-model", thinking: { enabled: true, effort: "high" } },
    emojiFrequency: { smile: 5, wave: 2 },
  }]);
});

test("preferences that need no merge skip the saved settings read", async () => {
  const fixture = preferencesFixture({ playGifs: false });
  assert.equal((await fixture.post()).status, 200);
  assert.deepEqual(fixture.reads, []);
  assert.deepEqual(fixture.writes, [{ playGifs: false }]);
});

test("guest onboarding joins the board view and user record reads", async () => {
  const reads = {};
  const userRecord = { id: 1, UserSetting: {}, userPicture: {} };
  const records = {
    project_View: { id: "project-view", default_view: { id: "default" }, project: { section: [] } },
    user: userRecord,
  };
  const prisma = new Proxy({}, {
    get: (target, model) => {
      if (model === "$transaction") {
        return async (work) => (typeof work === "function" ? work(prisma) : Promise.all(work));
      }
      return new Proxy({}, {
        get: (delegate, method) => async (args) => {
          if (method !== "findUniqueOrThrow") return { id: 1 };
          reads[model] = args;
          return records[model];
        },
      });
    },
  });
  let taskId = 0;
  const { provisionGuest } = loadModule("src/lib/demo/provisionGuest.ts", {
    "@prisma/client": {},
    "@/lib/prisma": { default: prisma },
    "@/lib/constants/constants": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
    "@/utils/helperFunctions/helperFunctions": { getSequentialLetters: () => "DEMO" },
    "@/utils/controllers/projects/create": { createProjectViewAndCreateDefault: async () => {} },
    "@/utils/controllers/projects/createProjectWithStableName": {
      createProvisionedProjectWithStableName: async () => ({ id: 15 }),
    },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/controllers/tasks/createTaskCore": {
      createProvisionedTaskCore: async () => ({ task: { id: ++taskId } }),
    },
    "./generateDemoBoard": {},
    "./guest": { GUEST_UID_PREFIX: "guest_" },
  });
  const guest = await provisionGuest("");
  assert.equal(guest.projectId, 15);
  assert.equal(guest.userRecord, userRecord);
  assert.equal(reads.project_View.relationLoadStrategy, "join");
  assert.deepEqual(reads.project_View.where, { projectId: 15 });
  assert.equal(reads.user.relationLoadStrategy, "join");
  assert.deepEqual(reads.user.where, { id: 1 });
});
