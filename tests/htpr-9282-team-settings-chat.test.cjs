const test = require("node:test"), assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs"), { stubFlags } = require("./helpers/flags.cjs");
const sessionId = "00000000-0000-4000-8000-000000000001", memberSessionId = "00000000-0000-4000-8000-000000000042", outsiderSessionId = "00000000-0000-4000-8000-000000000099";
const hookId = "11111111-1111-4111-8111-111111111111", boardHookId = "22222222-2222-4222-8222-222222222222", foreignHookId = "33333333-3333-4333-8333-333333333333";
const secrets = ["cipher-secret", "whsec-secret", "ht_live_secret"];
function harness(flag = true) {
  const state = {
    flag, writes: 0, receipts: 0, logs: [], records: new Map(), userProjectViews: [], drafts: 0, team: { id: "team-1", aiProviderSettings: {}, googleAccount: { userId: 6 } }, members: [{ userId: 42, status: "Accepted", agentId: null }],
    sections: [{ id: 5, projectId: 15, deleted: false, visibility: true, section_title: "Doing" }], settings: [{ userId: 6, notification: true }, { userId: 42, notification: true }],
    keys: [{ teamId: "team-1", provider: "openai", enabled: true, ciphertext: "cipher-secret" }], tokens: [{ id: 3, teamId: "team-1", enabled: true, name: "Ops", key: "ht_live_secret" }],
    skills: [{ id: 8, userId: 6, projectId: null, enabled: true, name: "Ship" }, { id: 9, userId: 42, projectId: null, enabled: true, name: "Notes" }],
    hooks: [{ id: hookId, teamId: "team-1", projectId: null, active: true, secret: "whsec-secret" }, { id: boardHookId, teamId: null, projectId: 15, project: { teamId: "team-1" }, active: true }, { id: foreignHookId, teamId: null, projectId: 16, project: { teamId: "team-2" }, active: true }],
    views: [{ id: "view-default", board_columns_view: [{ id: 5, section_title: "Doing", visibility: true }] }],
  };
  const sessions = { 6: sessionId, 42: memberSessionId, 99: outsiderSessionId };
  const take = (row, select) => select ? Object.fromEntries(Object.entries(select).filter(([, on]) => on).map(([key]) => [key, row[key]])) : { ...row };
  const matches = (row, where) => Object.entries(where).every(([key, value]) => key === "OR" ? value.some((branch) => matches(row, branch)) : value && typeof value === "object" && !Array.isArray(value) ? row[key] != null && matches(row[key], value) : row[key] === value);
  const bag = (rows) => {
    const hit = (where) => rows.filter((row) => matches(row, where)), one = async ({ where, select }) => { const row = hit(where)[0]; return row ? take(row, select) : null; };
    return { findMany: async ({ where, select }) => hit(where).map((row) => take(row, select)), findFirst: one, findUnique: one, updateMany: async ({ where, data }) => { const row = hit(where)[0]; if (!row) return { count: 0 }; Object.assign(row, data); state.writes += 1; return { count: 1 }; }, updateManyAndReturn: async ({ where, data, select }) => { const row = hit(where)[0]; if (!row) return []; Object.assign(row, data); state.writes += 1; return [take(row, select)]; } };
  };
  const viewStore = { ...bag(state.views), create: async ({ data }) => { const row = { ...data, id: `view-draft-${++state.drafts}` }; state.views.push(row); state.writes += 1; return row; }, deleteMany: async ({ where }) => { let count = 0; for (let index = state.views.length - 1; index >= 0; index -= 1) if (matches(state.views[index], where)) { state.views.splice(index, 1); count += 1; } if (count) state.writes += 1; return { count }; } };
  const userProjectViewStore = { create: async ({ data }) => { const row = { id: `upv-${state.userProjectViews.length + 1}`, ...data }; state.userProjectViews.push(row); state.writes += 1; return row; }, updateMany: async ({ where, data }) => { const rows = state.userProjectViews.filter((row) => matches(row, where)); for (const row of rows) Object.assign(row, data); if (rows.length) state.writes += 1; return { count: rows.length }; } };
  const db = {
    chatSession: { findFirst: async ({ where }) => where.id === sessions[where.userId] && where.agentId == null ? { id: where.id } : null },
    project: { findFirst: async ({ where, select }) => !where.OR ? (where.id === 15 ? { project_view: { id: "project-view-1", default_view: state.views.find((view) => view.id === "view-default") ?? null, user_project_views: state.userProjectViews.filter((row) => row.userId === select?.project_view?.select?.user_project_views?.where?.userId).map((row) => ({ id: row.id, appliedView: state.views.find((view) => view.id === row.appliedViewId) ?? null, unsavedView: state.views.find((view) => view.id === row.unsavedViewId) ?? null })) } } : null) : where.id === 15 && (where.OR[0].ownerId === 6 || state.members.some((member) => member.userId === where.OR[0].ownerId && member.status === "Accepted" && member.agentId === null)) ? { id: 15, team: state.team } : null },
    team: { findUnique: async ({ where }) => where.id === state.team.id ? state.team : null, update: async ({ where, data }) => { if (where.id !== state.team.id) throw new Error("missing team"); state.team.aiProviderSettings = data.aiProviderSettings; state.writes += 1; return state.team; } },
    view: viewStore, user_Project_View: userProjectViewStore, section: bag(state.sections), userSetting: bag(state.settings), teamByokApiKey: bag(state.keys), aI_Skill: bag(state.skills), webhookSubscription: bag(state.hooks), betterAuthApiKey: bag(state.tokens),
    aiSettingOperation: { create: async () => { state.receipts += 1; return {}; }, deleteMany: async () => ({ count: 0 }), findFirst: async () => null }, logs: { create: async ({ data }) => { state.logs.push(data); return {}; } },
    $transaction: async (fn) => fn(db), $queryRaw: async () => [{ aiProviderSettings: state.team.aiProviderSettings }],
  };
  const mocks = {
    "@/lib/prisma": { default: db },
    "@/lib/redis": { getRedis: async () => ({ get: async (key) => state.records.get(key) ?? null, set: async (key, value) => { state.records.set(key, value); return "OK"; }, eval: async () => 1 }) },
    "@/lib/flags": stubFlags({ "htpr-7622-ai-settings": true, "htpr-7769-ai-team-settings": false, "htpr-9282-team-settings-chat": () => state.flag }),
    "@/lib/themeVisibilityServer": { readThemeVisibility: async () => ({ restore: false, loaded: true }) },
    "@/lib/themePreferences": { availableThemeOptions: () => [], normalizeThemePreference: (value) => value ?? "system" },
    "@/utils/controllers/projects/setMemberRole": { default: async () => ({ status: 200, json: {} }) },
    "@/utils/controllers/notifications/updateNotificationMatrix": { notificationCategories: [], notificationCellValue: () => false, updateNotificationMatrix: async () => ({}) },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "./team": { applyTeamSettingChange: async () => {}, readTeamSettingChange: async () => ({ label: "", value: "" }), readTeamSettingsPage: async () => ({}), assertTeamSettingsEnabled: async () => {}, issueTeamGrant: async () => ({ teamId: "team-1", accessBinding: "owner", expiresAt: Date.now() + 900000 }) },
  };
  return { state, proposals: load("src/lib/ai/settings/proposals.ts", mocks), actions: load("src/lib/ai/settings/actions.ts", mocks) };
}
const cases = [
  { area: "column", scope: { section: "board-general", projectId: 15 }, target: "5", read: (s) => s.sections[0].visibility, access: false },
  { area: "notification-default", scope: { section: "notifications" }, target: "email", read: (s) => s.settings[0].notification, access: false },
  { area: "ai-model", scope: { section: "ai-models", projectId: 15 }, target: "openai", read: (s) => s.team.aiProviderSettings.openai !== false, access: false },
  { area: "ai-key", scope: { section: "apiKeys", projectId: 15 }, target: "openai", read: (s) => s.keys[0].enabled, access: true },
  { area: "skill", scope: { section: "skills", projectId: 15 }, target: "8", read: (s) => s.skills[0].enabled, access: false },
  { area: "integration", scope: { section: "webhooks", projectId: 15 }, target: hookId, read: (s) => s.hooks[0].active, access: true },
  { area: "agent-token", scope: { section: "management-keys", projectId: 15 }, target: "3", read: (s) => s.tokens[0].enabled, access: true },
];
const changeFor = (entry, value) => ({ kind: "team-area", area: entry.area, target: entry.target, value });
const teamChange = (area, target, value) => ({ kind: "team-area", area, target, value });
const propose = (h, actor, session, entry, value, change = changeFor(entry, value)) => h.proposals.createSettingProposal(actor, session, entry.scope, change);
const act = (h, actor, id, action, scope) => h.proposals.actOnSettingProposal(actor, id, action, scope);
const addDraft = (h, columns) => { h.state.views.push({ id: "view-unsaved", board_columns_view: columns }); h.state.userProjectViews.push({ id: "upv-1", userId: 6, unsavedViewId: "view-unsaved", appliedViewId: null }); };
test("still allowed: the owner previews, applies, and undoes one switch in each area", async () => {
  const h = harness();
  for (const entry of cases) {
    const card = await propose(h, 6, sessionId, entry, false);
    assert.equal(entry.read(h.state), true);
    assert.deepEqual([card.before, card.after, card.status, card.accessChange], [true, false, "pending", entry.access]);
    const stored = [...h.state.records.values()].join("\n"); for (const secret of secrets) assert.equal(stored.includes(secret), false);
    assert.equal((await act(h, 6, card.id, "apply", entry.scope)).proposal.status, "applied"); assert.equal(entry.read(h.state), false);
    assert.equal((await act(h, 6, card.id, "undo", entry.scope)).proposal.status, "undone"); assert.equal(entry.read(h.state), true);
  }
  assert.equal(h.state.writes, cases.length * 2 + 4); assert.equal(h.state.receipts, cases.length * 2); assert.equal(h.state.team.aiProviderSettings.openai, true);
  const logs = h.state.logs.map((row) => ({ ...row, entry: JSON.parse(row.log) }));
  assert.equal(logs.length, 8); assert.equal(new Set(logs.map((row) => row.entry.what)).size, 4);
  assert.deepEqual([...new Set(logs.map((row) => [row.type, row.status, row.LoggedById, row.entry.event, row.entry.teamId, row.entry.kind, row.entry.who, typeof row.entry.proposalId === "string" && row.entry.proposalId.length > 0].join("|")))], ["Team|Normal|6|ai_team_setting|team-1|team-area|6|true"]);
  assert.deepEqual(logs.map((row) => [row.entry.action, row.entry.from, row.entry.to]), ["apply", "undo", "apply", "undo", "apply", "undo", "apply", "undo"].map((action, index) => [action, index % 2 === 0, index % 2 === 1]));
  assert.equal(JSON.stringify(await h.actions.readSettingsPage(6, cases[3].scope)).includes("cipher-secret"), false);
});
test("now refused: a member cannot change owner-only switches; still allowed: their column, email switch, and own skill", async () => {
  const h = harness();
  for (const area of ["ai-model", "ai-key", "integration", "agent-token"]) await assert.rejects(propose(h, 42, memberSessionId, cases.find((item) => item.area === area), false), /Only the team owner/);
  await assert.rejects(propose(h, 42, memberSessionId, cases[4], false), /Skill not found or access denied/);
  await assert.rejects(propose(h, 99, outsiderSessionId, cases[0], false), /Board not found or access denied/);
  assert.equal(h.state.writes, 0);
  await act(h, 42, (await propose(h, 42, memberSessionId, cases[0], false)).id, "apply", cases[0].scope); assert.equal(h.state.sections[0].visibility, false);
  await act(h, 42, (await propose(h, 42, memberSessionId, cases[1], false)).id, "apply", cases[1].scope); assert.equal(h.state.settings[1].notification, false); assert.equal(h.state.settings[0].notification, true);
  await act(h, 42, (await propose(h, 42, memberSessionId, cases[4], false, teamChange("skill", "9", false))).id, "apply", cases[4].scope); assert.equal(h.state.skills[1].enabled, false); assert.equal(h.state.skills[0].enabled, true);
});
test("now refused: the switch stays manual when the flag is off, and a China provider stays off in GDPR safe mode", async () => {
  const off = harness(false);
  await assert.rejects(propose(off, 6, sessionId, cases[0], false), /not available for your account/); assert.equal(off.state.sections[0].visibility, true); assert.equal(off.state.writes, 0);
  const safe = harness(); safe.state.team.aiProviderSettings = { gdprSafeMode: true };
  const card = await propose(safe, 6, sessionId, cases[2], true, teamChange("ai-model", "deepseek", true));
  await assert.rejects(act(safe, 6, card.id, "apply", cases[2].scope), /GDPR safe mode/); assert.equal(safe.state.writes, 0);
});
test("enabling a saved BYOK key syncs the provider and undo restores the key", async () => {
  const h = harness(), scope = cases[3].scope, key = h.state.keys[0]; key.enabled = false; h.state.team.aiProviderSettings = { openai: false };
  const card = await propose(h, 6, sessionId, cases[3], true);
  await act(h, 6, card.id, "apply", scope); assert.equal(key.enabled, true); assert.equal(h.state.team.aiProviderSettings.openai, true);
  await act(h, 6, card.id, "undo", scope); assert.equal(key.enabled, false); assert.equal(key.alwaysUse, false);
});
test("team settings pages keep the open board, and appearance does not", () => {
  const catalog = load("src/lib/ai/settings/catalog.ts", {});
  assert.deepEqual(catalog.settingsScopeFromPath("/settings/ai-models", 15), { section: "ai-models", projectId: 15 });
  assert.deepEqual(catalog.settingsScopeFromPath("/settings/appearance", 15, "porcelain"), { section: "appearance", theme: "porcelain" });
});
test("board-scoped webhooks are listed, proposed, switched, and undone", async () => {
  const h = harness(), scope = cases[5].scope, boardHook = h.state.hooks.find((hook) => hook.id === boardHookId);
  assert.deepEqual((await h.actions.readSettingsPage(6, scope)).webhooks.map((hook) => hook.id), [hookId, boardHookId]);
  const card = await propose(h, 6, sessionId, cases[5], false, teamChange("integration", boardHookId, false)); assert.deepEqual([card.before, card.after], [true, false]);
  await act(h, 6, card.id, "apply", scope); assert.equal(boardHook.active, false); assert.equal(h.state.hooks[0].active, true);
  await act(h, 6, card.id, "undo", scope); assert.equal(boardHook.active, true);
  await assert.rejects(propose(h, 6, sessionId, cases[5], false, teamChange("integration", foreignHookId, false)), /Webhook not found/);
});
test("a column hidden in the shared view previews hidden, creates a personal draft, and undo restores the draft without touching shared", async () => {
  const h = harness(), scope = cases[0].scope, shared = [{ id: 5, section_title: "Doing", visibility: false }]; h.state.views[0].board_columns_view = structuredClone(shared);
  assert.equal((await h.actions.readSettingsPage(6, scope)).columns[0].visible, false);
  const card = await propose(h, 6, sessionId, cases[0], true); assert.deepEqual([card.before, card.after], [false, true]);
  await act(h, 6, card.id, "apply", scope); assert.deepEqual(h.state.views[0].board_columns_view, shared); assert.equal(h.state.views.length, 2); assert.equal(h.state.views[1].board_columns_view[0].visibility, true); assert.equal(h.state.sections[0].visibility, true);
  await act(h, 6, card.id, "undo", scope); assert.deepEqual(h.state.views[0].board_columns_view, shared); assert.equal(h.state.views.length, 2); assert.deepEqual(h.state.views[1].board_columns_view, shared); assert.equal(h.state.userProjectViews[0].unsavedViewId, "view-draft-1"); assert.equal(h.state.sections[0].visibility, true);
});
test("hiding a column updates only the personal unsaved view and undo restores the exact prior view", async () => {
  const h = harness(), scope = cases[0].scope, original = [{ id: 5, section_title: "Doing", ranking: "A0200", visibility: true }], shared = [{ id: 99, section_title: "Shared", visibility: false }];
  h.state.views[0].board_columns_view = structuredClone(shared); addDraft(h, structuredClone(original));
  const card = await propose(h, 6, sessionId, cases[0], false); assert.deepEqual([card.before, card.after], [true, false]);
  await act(h, 6, card.id, "apply", scope); assert.deepEqual(h.state.views[1].board_columns_view, [{ ...original[0], visibility: false }]); assert.deepEqual(h.state.views[0].board_columns_view, shared); assert.equal(h.state.sections[0].visibility, false);
  await act(h, 6, card.id, "undo", scope); assert.deepEqual(h.state.views[1].board_columns_view, original); assert.deepEqual(h.state.views[0].board_columns_view, shared); assert.equal(h.state.sections[0].visibility, true);
});
test("undo only restores the target column and keeps unrelated view edits", async () => {
  const h = harness(), scope = cases[0].scope, original = [{ id: 5, section_title: "Doing", visibility: true }, { id: 6, section_title: "Later", visibility: true }]; addDraft(h, structuredClone(original));
  const card = await propose(h, 6, sessionId, cases[0], false); await act(h, 6, card.id, "apply", scope); h.state.views[1].board_columns_view = [{ id: 6, section_title: "Later", visibility: false }, { id: 5, section_title: "Doing", visibility: false }];
  await act(h, 6, card.id, "undo", scope); assert.deepEqual(h.state.views[1].board_columns_view, [{ id: 6, section_title: "Later", visibility: false }, { id: 5, section_title: "Doing", visibility: true }]); assert.equal(h.state.sections[0].visibility, true);
});
test("undo removes an appended view entry and restores fallback column visibility", async () => {
  const h = harness(), scope = cases[0].scope, original = [{ id: 99, section_title: "Other", visibility: true }];
  h.state.sections[0].visibility = false; h.state.views[0].board_columns_view = structuredClone(original); addDraft(h, structuredClone(original));
  const card = await propose(h, 6, sessionId, cases[0], true); assert.deepEqual([card.before, card.after], [false, true]);
  await act(h, 6, card.id, "apply", scope); assert.equal(h.state.views[1].board_columns_view.some((column) => column.id === 5 && column.visibility === true), true); assert.equal(h.state.sections[0].visibility, true);
  await act(h, 6, card.id, "undo", scope); assert.deepEqual(h.state.views[1].board_columns_view, original); assert.equal(h.state.sections[0].visibility, false);
});
