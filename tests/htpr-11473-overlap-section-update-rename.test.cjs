const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const existing = { id: 91, projectId: 15, section_title: "Todo", ranking: "A", deleted: false, visibility: true, isDone: null, wipLimit: null };
const ordered = [{ id: 91, ranking: "A" }, { id: 92, ranking: "B" }, { id: 93, ranking: "C" }];

function fixture(t, { gates = [], outcomes = {} } = {}) {
  const errorLog = t.mock.method(console, "error", () => {});
  const started = [], finished = [], writes = {}, processed = [];
  const releases = Object.fromEntries(gates.map((name) => [name, Promise.withResolvers()]));
  const query = (name, value) => async (args) => {
    started.push(name);
    writes[name] = args;
    await releases[name]?.promise;
    finished.push(name);
    const outcome = Object.hasOwn(outcomes, name) ? outcomes[name] : value;
    if (outcome instanceof Error) throw outcome;
    return typeof outcome === "function" ? outcome(args) : outcome;
  };
  const tx = {
    section: { update: query("section", ({ data }) => ({ ...existing, ...data })) },
    task: { updateManyAndReturn: query("tasks", [{ id: 42 }]) },
    taskSectionEvent: { createMany: query("history") },
  };
  const service = loadModule("src/utils/controllers/section/sectionService.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: query("access", { id: 15 }) },
      section: { findUnique: async () => existing, findMany: query("ordered", ordered) },
      $transaction: async (work) => work(tx),
    } },
    "@/utils/controllers/notifications/agentFirstTaskEmail": {},
    "@/lib/telemetry/activationOccurrences": {},
    "@/lib/telemetry/savedWork": { enqueueColumnRenamed: query("analytics", "rename-key"), processAnalyticsIntentSoon: (key) => processed.push(key) },
    "@/lib/agents/publicAgent": {}, "@/lib/cycles": {}, "@/lib/agents/visibility": {},
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false }, "@/utils/controllers/notifications/visibleInboxScope": {},
    "@/utils/generateRank": { default: (previous, next) => `${previous}-${next}` },
    "./viewHelpers": { updateSectionInAllViews: async () => {}, removeSectionFromAllViews: async () => {} },
  });
  const update = (input) => service.updateSection({ sectionId: 91, userId: 985, ...input });
  return { started, finished, writes, processed, releases, update, errorLog };
}

test("moving a section overlaps the access check with the ordered sections", async (t) => {
  const f = fixture(t, { gates: ["access", "ordered"] });
  const pending = f.update({ moveAfterSectionId: 92 });
  await nextTurn();
  assert.deepEqual(f.started, ["access", "ordered"]);
  f.releases.ordered.resolve();
  await nextTurn();
  assert.deepEqual(f.started, ["access", "ordered"]);
  f.releases.access.resolve();
  const { status, json } = await pending;
  assert.equal(status, 200);
  assert.equal(json.ranking, "B-C");
  assert.deepEqual(f.started, ["access", "ordered", "section"]);
});

for (const [label, input, outcomes, status] of [
  ["denied access before a missing predecessor", { moveAfterSectionId: 999 }, { access: null }, 403],
  ["denied access before a ranking failure", { moveAfterSectionId: 92 }, { access: null, ordered: new Error("unavailable") }, 403],
  ["a work limit refusal before a ranking failure", { moveAfterSectionId: 92, wipLimit: 3 }, { ordered: new Error("unavailable") }, 403],
  ["a missing predecessor", { moveAfterSectionId: 999 }, {}, 404],
  ["a ranking failure", { moveAfterSectionId: 92 }, { ordered: new Error("unavailable") }, 500],
]) test(`moving a section reports ${label}`, async (t) => {
  const f = fixture(t, { outcomes });
  assert.equal((await f.update(input)).status, status);
  assert.deepEqual(f.started, ["access", "ordered"]);
});

for (const input of [{ ranking: "Z", moveAfterSectionId: 92 }, { visibility: false }]) {
  test(`updating ${Object.keys(input).join(" and ")} skips the ordered sections`, async (t) => {
    const f = fixture(t);
    assert.equal((await f.update(input)).status, 200);
    assert.deepEqual(f.started, ["access", "section"]);
  });
}

test("a rename overlaps the section, task and analytics writes", async (t) => {
  const f = fixture(t, { gates: ["section", "tasks", "analytics"] });
  const pending = f.update({ section_title: "Backlog" });
  await nextTurn();
  assert.deepEqual(f.started, ["access", "section", "tasks", "analytics"]);
  assert.deepEqual(f.finished, ["access"]);
  for (const gate of Object.values(f.releases)) gate.resolve();
  const { status, json } = await pending;
  assert.equal(status, 200);
  assert.equal(json.section_title, "Backlog");
  assert.deepEqual(f.writes.history.data.map(({ timestamp, ...event }) => event), [{ taskId: 42, from: "Todo", to: "Backlog", userId: 985 }]);
  assert.deepEqual(f.processed, ["rename-key"]);
});

test("a rename that deletes the section records no rename analytics", async (t) => {
  const f = fixture(t);
  assert.equal((await f.update({ section_title: "Gone", deleted: true })).status, 204);
  assert.deepEqual(f.started, ["access", "section", "tasks", "history"]);
  assert.deepEqual(f.processed, []);
});

test("a failed rename waits for its sibling writes and reports the section error first", async (t) => {
  const failure = new Error("section unavailable");
  const f = fixture(t, { gates: ["tasks", "analytics"], outcomes: { section: failure, analytics: new Error("analytics unavailable") } });
  let settled = false;
  const pending = f.update({ section_title: "Backlog" }).finally(() => { settled = true; });
  await nextTurn();
  assert.equal(settled, false);
  f.releases.analytics.resolve();
  await nextTurn();
  assert.equal(settled, false);
  f.releases.tasks.resolve();
  assert.equal((await pending).status, 500);
  assert.equal(f.errorLog.mock.calls[0].arguments[1], failure);
  assert.deepEqual(f.finished, ["access", "section", "analytics", "tasks", "history"]);
  assert.deepEqual(f.processed, []);
});
