const assert = require("node:assert/strict");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 6;
const receipt = { id: "op-1", userId: OWNER, proposalId: "p-1", action: "apply" };
const section = { id: 5, section_title: "Doing", ranking: "a", visibility: true };
const columns = [{ id: 5, visibility: true }];
const personalView = { id: "personal", board_columns_view: columns };

function harness({ row = section, view = {}, viewCount = 1, sectionCount = 1, keys = [{ enabled: true, ciphertext: "cipher" }] } = {}) {
  const active = new Set();
  const calls = [];
  const overlaps = [];
  const query = (name, result) => async (input) => {
    calls.push({ name, data: input?.data });
    active.add(name);
    if (active.size > 1) overlaps.push([...active].sort().join("+"));
    await delay(5);
    active.delete(name);
    return result;
  };
  const tx = {
    $queryRaw: query("lock", []),
    project: { findFirst: query("context", view && { project_view: { id: "pv", default_view: view.defaultView ?? null, user_project_views: view.personal ? [view.personal] : [] } }) },
    section: { findFirst: query("section", row), findMany: query("sections", [section]), updateMany: query("visibility", { count: sectionCount }) },
    view: { findFirst: query("currentView", personalView), updateMany: query("view", { count: viewCount }), create: query("createView", { id: "created" }) },
    user_Project_View: { updateMany: query("link", { count: 1 }), create: query("link", {}) },
    team: { update: query("team", {}) },
    teamByokApiKey: { updateManyAndReturn: query("key", keys) },
    aiSettingOperation: { create: query("receipt", {}) },
    logs: { create: query("audit", {}) },
  };
  const { applyTeamArea } = loadModule("src/lib/ai/settings/teamAreas.ts", {
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" }, Prisma: {} },
    "@/lib/prisma": { default: { ...tx, $transaction: (write) => write(tx) } },
    "@/lib/flags": stubFlags({ "htpr-9282-team-settings-chat": true }),
    "@/lib/aiProviders": {
      AI_PROVIDERS: [], getAiProviderByByokKey: () => ({ key: "openai" }), isAiProviderKey: () => true, isByokProviderKey: () => true,
      isGdprSafeModeEnabled: () => false, resolveTeamProviderEnabled: (settings, key) => settings[key] !== false,
    },
    "@/utils/controllers/section/viewColumnVisibility": {
      isColumnVisibleInView: (entries, id) => entries.find((entry) => entry.id === id)?.visibility !== false,
      applyColumnVisibility: (entries, column, visibility) => entries.map((entry) => entry.id === column.id ? { ...entry, visibility } : entry),
    },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { withLockedTeamAiSettings: (_teamId, write) => write(tx, { openai: false }) },
    "@/lib/crypto/byokCipher": {},
    "@/lib/ai/customEndpoint": {},
  });
  const apply = (area, expected, { operation, restore } = {}) => applyTeamArea(OWNER, { section: "any", projectId: 15 },
    { kind: "team-area", area, target: area === "column" ? "5" : "openai", value: !expected }, expected, !expected, operation, restore, { label: "Setting", value: expected, teamId: "t1" });
  return { apply, overlaps, names: () => calls.map(({ name }) => name), dataOf: (wanted) => calls.filter(({ name }) => name === wanted).map(({ data }) => data) };
}

test("column change overlaps its reads after the lock and its writes", async () => {
  const existing = harness({ view: { personal: { id: "up", unsavedView: personalView } } });
  assert.deepEqual(await existing.apply("column", true), { viewId: "personal", boardColumnsView: columns, sectionVisibility: true });
  assert.deepEqual(existing.names(), ["lock", "section", "context", "view", "visibility"]);
  assert.deepEqual(existing.overlaps, ["context+section", "view+visibility"]);
  assert.deepEqual(existing.dataOf("view"), [{ board_columns_view: [{ id: 5, visibility: false }] }]);
  assert.deepEqual(existing.dataOf("visibility"), [{ visibility: false }]);

  for (const personal of [undefined, { id: "up", appliedView: personalView }]) {
    const created = harness({ view: { personal, defaultView: personalView } });
    assert.equal((await created.apply("column", true)).viewId, "created");
    assert.deepEqual(created.names(), ["lock", "section", "context", "createView", "link", "visibility"]);
    assert.deepEqual(created.overlaps, ["context+section", "link+visibility"]);
    assert.equal(created.dataOf("link")[0].unsavedViewId, "created");
  }

  const bare = harness({ view: null });
  assert.equal((await bare.apply("column", true)).viewId, null);
  assert.deepEqual(bare.names(), ["lock", "section", "context", "sections", "visibility"]);
});

test("column restore overlaps the view and visibility writes", async () => {
  const restore = { viewId: "personal", boardColumnsView: columns, sectionVisibility: false };
  const saved = harness();
  assert.equal(await saved.apply("column", true, { restore }), undefined);
  assert.deepEqual(saved.overlaps, ["context+section", "view+visibility"]);
  assert.deepEqual(saved.dataOf("visibility"), [{ visibility: false }]);
  const viewless = harness();
  await viewless.apply("column", true, { restore: { ...restore, viewId: null } });
  assert.deepEqual(viewless.names(), ["lock", "section", "context", "visibility"]);
  await assert.rejects(harness({ viewCount: 0 }).apply("column", true, { restore }), /changed since the preview/);
});

test("column change still refuses missing and stale rows", async () => {
  for (const [options, expected, message] of [[{ row: null }, true, /Column not found/], [{}, false, /changed since the preview/]]) {
    const refused = harness(options);
    await assert.rejects(refused.apply("column", expected), message);
    assert.deepEqual(refused.names(), ["lock", "section", "context"]);
  }
  const view = { personal: { id: "up", unsavedView: personalView } };
  for (const counts of [{ viewCount: 0 }, { sectionCount: 0 }]) await assert.rejects(harness({ view, ...counts }).apply("column", true), /changed since the preview/);
});

test("provider and key switches overlap the team, receipt and audit writes", async () => {
  for (const [area, before] of [["ai-model", []], ["ai-key", ["key"]]]) {
    const saved = harness();
    await saved.apply(area, false, { operation: receipt });
    assert.deepEqual(saved.names(), [...before, "team", "receipt", "audit"]);
    assert.equal(saved.overlaps.at(-1), "audit+receipt+team");
    assert.deepEqual([saved.dataOf("receipt"), JSON.parse(saved.dataOf("audit")[0].log).teamId], [[receipt], "t1"]);
    const unrecorded = harness();
    await unrecorded.apply(area, false);
    assert.deepEqual(unrecorded.names(), [...before, "team"]);
  }
  const stale = harness({ keys: [] });
  await assert.rejects(stale.apply("ai-key", false, { operation: receipt }), /changed since the preview/);
  assert.deepEqual(stale.names(), ["key"]);
  await assert.rejects(harness().apply("ai-model", true), /changed since the preview/);
});
