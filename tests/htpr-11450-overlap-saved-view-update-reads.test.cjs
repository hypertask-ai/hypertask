const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({ slug = null } = {}) {
  const started = [];
  const gates = {};
  const calls = {};
  const gated = (name) => async (...args) => {
    started.push(name);
    calls[name] = args;
    gates[name] = deferred();
    return gates[name].promise;
  };
  const storedView = {
    id: "view-1",
    title: "Stored",
    userId: 6,
    visibility: "Public",
    board_filters: { matchFilters: "ANY", addedFilters: [] },
    board_sorting_mode: "Manual",
    project_view: { id: "pv-1", projectId: 15, default_view_id: null },
  };
  const tx = {
    view: { create: async ({ data }) => ({ id: "view-new", ...data }), update: gated("view-write") },
    project_View: { upsert: async () => ({ id: "pv-1" }), update: gated("default-write") },
  };
  const prisma = {
    view: { findUnique: async () => storedView, findFirst: gated("clash") },
    label: { findMany: gated("labels") },
    $transaction: async (run) => {
      const result = await run(tx);
      started.push("commit");
      return result;
    },
  };
  const services = loadModule("src/lib/mcp/views/services.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/realtime/server": { broadcastBoardChange: () => started.push("broadcast") },
    "@/lib/mcp/tasks/services": {
      matchLabelIds: (labels, names) => ({
        ids: labels.filter((label) => names.includes(label.value)).map((label) => label.id),
        unresolved: names.filter((name) => !labels.some((label) => label.value === name)),
      }),
      validateProjectAccess: async () => ({}),
      validateProjectMemberIds: async () => ({ invalidIds: [], error: null }),
    },
    "@/lib/mcp/labelMessages": { unresolvedLabelMessage: (names) => `Label(s) not found: ${names.join(", ")}` },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {
      getUniqueSlug: slug === "gated" ? gated("slug") : async () => slug,
      getViewUrl: (projectId, viewSlug) => `/project/${projectId}/view/${viewSlug}`,
    },
    "@/utils/controllers/projects/views/boardFilterWriteLock": {
      acquireBoardFilterWriteLock: async () => { started.push("lock"); },
      assertViewIsNotManagedSmartSplit: async () => { started.push("guard"); },
      validateBoardFilterLabelReferences: async () => { started.push("validate"); },
    },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { sanitizeSortingStack: () => [] },
    "@/models/Views/model": { DEFAULT_SUBTASK_SETTING: "None" },
    "./nativeBoardSettings": {
      allBoardColumns: async () => [],
      canonicalBoardColumns: gated("columns"),
      normalizeNativeBoardFilters: (value) => value,
    },
  });
  return { ...services, started, gates, calls };
}

const nativeFilters = { matchFilters: "ALL", addedFilters: [] };
const preparationReads = ["clash", "columns", "labels", "slug"];
const startUpdate = async (input) => {
  const h = harness({ slug: "gated" });
  const pending = h.updateView({
    viewId: "view-1",
    userId: 6,
    title: "Renamed",
    visible_section_ids: [1],
    filters: { label_names: ["Bug"] },
    ...input,
  });
  pending.catch(() => {});
  await settle();
  return { h, pending };
};

test("updateView starts every preparation read before any resolves and saves their results", async () => {
  const { h, pending } = await startUpdate({ board_filters: nativeFilters });
  assert.deepEqual([...h.started].sort(), preparationReads);

  h.gates.slug.resolve("renamed");
  h.gates.clash.resolve(null);
  h.gates.columns.resolve([{ id: 1, visibility: true }]);
  h.gates.labels.resolve([{ id: "label-1", value: "Bug" }]);
  await settle();
  const [{ data }] = h.calls["view-write"];
  assert.deepEqual(data, {
    board_filters: { matchFilters: "ALL", addedFilters: [{ type: "Labels", searchPayload: [{ id: "label-1" }] }] },
    board_columns_view: [{ id: 1, visibility: true }],
    title: "Renamed",
    slug: "renamed",
  });
  assert.deepEqual(h.calls.clash[0].where, { title: "Renamed", project_view: { projectId: 15 }, id: { not: "view-1" } });
  h.gates["view-write"].resolve({ id: "view-1", title: "Renamed", slug: "renamed" });
  assert.equal((await pending).slug, "renamed");
});

test("updateView keeps the sequential refusal order whichever read fails first", async () => {
  const cases = [
    { input: { board_filters: nativeFilters }, failing: ["labels", "columns", "clash", "slug"], expected: /labels failed/ },
    { input: { board_filters: nativeFilters }, failing: ["columns", "clash", "slug"], expected: /columns failed/ },
    { input: {}, failing: ["columns", "labels", "clash", "slug"], expected: /columns failed/ },
    { input: {}, failing: ["clash", "labels", "slug"], expected: /clash failed/ },
    { input: {}, failing: ["slug", "labels"], clash: { id: "view-2" }, expected: /A view titled "Renamed" already exists/ },
    { input: {}, failing: ["slug", "labels"], expected: /slug failed/ },
    { input: {}, failing: ["labels"], expected: /labels failed/ },
  ];
  for (const { input, failing, clash = null, expected } of cases) {
    const { h, pending } = await startUpdate(input);
    assert.deepEqual([...h.started].sort(), preparationReads);
    for (const name of [...failing].reverse()) {
      h.gates[name].reject(new Error(`${name} failed`));
      await settle();
    }
    const values = { labels: [{ id: "label-1", value: "Bug" }], columns: [], clash, slug: "renamed" };
    for (const [name, value] of Object.entries(values)) h.gates[name].resolve(value);
    await assert.rejects(pending, expected);
    assert.deepEqual([...h.started].sort(), preparationReads);
  }
});

test("updateView without a rename, filters or columns starts no preparation reads", async () => {
  const h = harness({ slug: "gated" });
  const pending = h.updateView({ viewId: "view-1", userId: 6, title: "Stored", sorting_order: "Ascending" });
  await settle();
  assert.deepEqual(h.started, ["lock", "guard", "view-write"]);
  assert.deepEqual(h.calls["view-write"][0].data, { board_sorting_order: "Ascending" });
  h.gates["view-write"].resolve({ id: "view-1", title: "Stored", slug: null });
  assert.equal((await pending).isDefault, false);
});

test("updateView overlaps the view and default view writes behind the lock and guard", async () => {
  const h = harness();
  const pending = h.updateView({ viewId: "view-1", userId: 6, board_filters: nativeFilters, setAsDefault: true });
  await settle();
  assert.deepEqual(h.started, ["lock", "guard", "validate", "view-write", "default-write"]);
  assert.deepEqual(h.calls["default-write"][0], { where: { projectId: 15 }, data: { default_view_id: "view-1" } });
  h.gates["view-write"].resolve({ id: "view-1", title: "Stored", slug: "stored" });
  await settle();
  assert.equal(h.started.includes("commit"), false);
  h.gates["default-write"].resolve({});
  const view = await pending;
  assert.deepEqual(h.started.slice(-2), ["commit", "broadcast"]);
  assert.equal(view.title, "Stored");
  assert.equal(view.isDefault, true);
});

test("createView overlaps the slug and default view writes inside the transaction", async () => {
  const h = harness({ slug: "fresh" });
  const pending = h.createView({ projectId: 15, userId: 6, title: "Fresh", setAsDefault: true });
  await settle();
  h.gates.clash.resolve(null);
  await settle();
  assert.deepEqual(h.started, ["clash", "lock", "validate", "view-write", "default-write"]);
  assert.deepEqual(h.calls["view-write"][0], { where: { id: "view-new" }, data: { slug: "fresh" } });
  assert.deepEqual(h.calls["default-write"][0], { where: { projectId: 15 }, data: { default_view_id: "view-new" } });
  h.gates["view-write"].resolve({});
  await settle();
  assert.equal(h.started.includes("commit"), false);
  h.gates["default-write"].resolve({});
  const view = await pending;
  assert.equal(view.slug, "fresh");
  assert.equal(view.isDefault, true);
});
