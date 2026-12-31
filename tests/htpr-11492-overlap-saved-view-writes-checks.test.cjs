const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const filters = { matchFilters: "ALL", addedFilters: [] };

function harness() {
  const started = [];
  const gates = {};
  const calls = {};
  const gated = (name) => (...args) => {
    started.push(name);
    calls[name] = args;
    return new Promise((resolve, reject) => { gates[name] = { resolve, reject }; });
  };
  const db = {
    view: {
      findUnique: async () => ({
        id: "view-1", title: "Stored", userId: 6, visibility: "Public", board_filters: filters, board_sorting_mode: "Manual",
        project_view: { id: "pv-1", projectId: 15, default_view_id: null },
      }),
      findFirst: async () => null,
      create: gated("create"),
      update: gated("view-write"),
      delete: gated("cleanup"),
    },
    project_View: { upsert: async () => ({ id: "pv-1" }) },
    user_Project_View: { upsert: gated("state") },
    view_Last_Used: { upsert: gated("recency") },
    $transaction: async (run) => run(db),
  };
  const services = loadModule("src/lib/mcp/views/services.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/realtime/server": { broadcastBoardChange: () => started.push("broadcast") },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({}) },
    "@/lib/mcp/labelMessages": {},
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { getUniqueSlug: gated("slug"), getViewUrl: (_, slug) => slug },
    "@/utils/controllers/projects/views/boardFilterWriteLock": {
      acquireBoardFilterWriteLock: async () => { started.push("lock"); },
      assertViewIsNotManagedSmartSplit: gated("guard"),
      validateBoardFilterLabelReferences: gated("labels"),
    },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { sanitizeSortingStack: () => [] },
    "@/models/Views/model": { DEFAULT_SUBTASK_SETTING: "None" },
    "./nativeBoardSettings": { allBoardColumns: async () => [], normalizeNativeBoardFilters: (value) => value },
  });
  return { ...services, started, gates, calls };
}

async function start(run) {
  const h = harness();
  const pending = run(h);
  pending.catch(() => {});
  await settle();
  return { h, pending };
}

async function assertPrecedence(launch, names) {
  for (let first = 0; first < names.length; first++) {
    const { h, pending } = await launch();
    const before = [...h.started];
    for (const name of names.slice(first).reverse()) {
      h.gates[name].reject(new Error(`${name} failed`));
      await settle();
    }
    for (const name of names.slice(0, first)) h.gates[name].resolve({ id: "view-1", unsavedViewId: "draft-1" });
    await assert.rejects(pending, new RegExp(`^Error: ${names[first]} failed$`));
    assert.deepEqual(h.started, before);
  }
}

const launchApply = () => start((h) => h.applyView({ viewId: "view-1", userId: 6 }));
const launchUpdate = () => start((h) => h.updateView({ viewId: "view-1", userId: 6, board_filters: filters }));
const launchCreate = async () => {
  const launched = await start((h) => h.createView({ projectId: 15, userId: 6, title: "Fresh", board_filters: filters }));
  launched.h.gates.labels.resolve();
  await settle();
  return launched;
};

test("applyView overlaps its writes and cleans up only after all settle", async () => {
  const { h, pending } = await launchApply();
  assert.deepEqual(h.started, ["state", "view-write", "recency"]);
  const { lastUsedAt } = h.calls["view-write"][0].data;
  assert.ok(lastUsedAt instanceof Date);
  assert.equal(h.calls.recency[0].create.lastUsedAt, lastUsedAt);
  h.gates.state.resolve({ unsavedViewId: "draft-1" });
  h.gates["view-write"].resolve({});
  await settle();
  assert.equal(h.started.includes("cleanup"), false);
  h.gates.recency.resolve({});
  await settle();
  assert.deepEqual(h.calls.cleanup[0], { where: { id: "draft-1" } });
  h.gates.cleanup.resolve({});
  assert.equal((await pending).applied_view_id, "view-1");
  await assertPrecedence(launchApply, ["state", "view-write", "recency"]);
});

test("createView overlaps the insert and slug lookup, with insert failures first", async () => {
  const { h } = await launchCreate();
  assert.deepEqual(h.started, ["slug", "lock", "labels", "create"]);
  assert.equal(h.started.includes("view-write"), false);
  await assertPrecedence(launchCreate, ["create", "slug"]);
});

test("updateView overlaps its checks, with smart split refusals first", async () => {
  const { h } = await launchUpdate();
  assert.deepEqual(h.started, ["lock", "guard", "labels"]);
  await assertPrecedence(launchUpdate, ["guard", "labels"]);
});
