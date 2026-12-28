const test = require("node:test");
const assert = require("node:assert/strict");
const { createStore } = require("jotai");
const { loadModule } = require("./helpers/loadModule.cjs");
const { projectBoardDocumentPayload, projectListedBoardDocumentPayload } = loadModule("src/lib/firstScreen/boardDocument.ts");

const board = {
  id: 15, title: "Board fifteen", stalenessEnabled: false, autoArchiveAfterDays: null, timeTrackingEnabled: false,
  section: [{ id: 1, section_title: "To do" }], sections: [{ id: 1, section_title: "To do" }],
  filteredSections: [{ id: 1, section_title: "To do" }],
};

function commandHarness(module, factory, stubs) {
  let current = structuredClone(board);
  let finishSave;
  const saving = new Promise((resolve) => { finishSave = resolve; });
  const actions = loadModule(module, {
    "react-hot-toast": { default: { success: () => {} } },
    "@/lib/errors/userError": { notifyError: (error) => { throw error; } },
    ...stubs(saving),
  })[factory]({
    _currentProject: current,
    setCurrentProject: (update) => { current = typeof update === "function" ? update(current) : update; },
    queryClient: { setQueryData: () => {}, invalidateQueries: async () => {} },
    boardCloseHandler: () => {},
  });
  return { actions, finishSave, read: () => current, write: (next) => { current = next; } };
}

const boardCommands = () => commandHarness("src/components/boardCommandActions.ts", "createBoardCommandActions", (saving) => ({
  "@/store": {}, "@/lib/httpClient": { postJson: () => saving }, "@/utils/api/Task Detail": {},
  "@/utils/helperFunctions/Views/ViewsHelperFunctions": {}, "@/utils/triageDestination": {}, "@/lib/taskTemplatePrefill": {},
}));
const generalCommands = () => commandHarness("src/components/generalCommandActions.ts", "createGeneralCommandActions", (saving) => ({
  axios: {}, "@/lib/httpClient": { postJson: async () => (await saving).data }, "@/lib/api/typedClient": {}, "@/models/enums": {},
  "@/utils/api/Homepage": {}, "@/utils/api/Inbox": {}, "@/lib/tutorial/learnTutorialState": {}, "@/lib/constants": {},
  "@/utils/helperFunctions/Views/ViewsHelperFunctions": {},
  "@/hooks/Task Detail/useTimeTracking": { boardRunningTimersQueryKey: (id) => ["timers", id] },
  "@/utils/branchName": {}, "@/lib/utils/clipboard": {},
}));

const commands = [
  ["staleness", boardCommands, (actions) => actions.toggleStalenessHandler(), (project) => project.stalenessEnabled, true],
  ["auto-archive", boardCommands, (actions) => actions.toggleAutoArchiveHandler(), (project) => project.autoArchiveAfterDays, 180],
  ["column auto-assign", boardCommands,
    (actions) => actions.updateAutoAssignHandler(1, { autoAssignUserId: 985, autoAssignAgentId: null }),
    (project) => project.section[0].autoAssignUserId, 985],
  ["time tracking", generalCommands, (actions) => actions.toggleBoardTimeTrackingHandler(), (project) => project.timeTrackingEnabled, true],
];

for (const [name, harness, run, readSetting, saved] of commands) {
  test(`saving ${name} keeps a board change made while the request was running`, async () => {
    const { actions, finishSave, read, write } = harness();
    const pending = run(actions);
    write({ ...read(), title: "Renamed while saving" });
    finishSave({ data: { enabled: true } });
    await pending;
    assert.equal(read().title, "Renamed while saving");
    assert.equal(readSetting(read()), saved);
  });

  test(`saving ${name} leaves another board or no board alone after a switch`, async () => {
    for (const next of [{ ...structuredClone(board), id: 16, title: "Board sixteen" }, null]) {
      const { actions, finishSave, read, write } = harness();
      const pending = run(actions);
      write(next);
      finishSave({ data: { enabled: true } });
      await pending;
      assert.deepEqual(read(), next);
    }
  });
}

const view = { id: "view", slug: "all", board_filters: null };
const readableProject = {
  id: 15, name: "board-15", title: "Board fifteen", ownerId: 985, createdAt: "2026-01-01T00:00:00.000Z", status: "Normal",
  googleAccountId: "google", teamId: "team", sorting_mode: "Manual", uniqueIdentifier: "HTPR", issuedUniqueIndex: 7,
  timeTrackingEnabled: true, showTimeTotals: true, stalenessEnabled: true, staleWarnDays: 3, staleHotDays: 7,
  staleNudgeEnabled: false, autoArchiveAfterDays: null, cyclesEnabled: true, _count: { section: 0 },
  section: [{ id: 1, section_title: "To do", projectId: 15, visibility: true, deleted: false, ranking: "A0100", isDone: false,
    wipLimit: 3, autoAssignUserId: null, autoAssignAgentId: null }],
  sections: ["To do"], seeded: false, targetDate: null, cycles: [{ id: 1, projectId: 15, number: 1 }],
  owner: { id: 985, displayName: "Owner", photoURL: null },
  members: [
    { id: 1, projectId: 15, userId: 985, agentId: null, status: "Accepted", role: "Admin", invitedAt: null, acceptedAt: null,
      user: { id: 985, displayName: "Owner", photoURL: null }, agent: null },
    { id: 2, projectId: 15, userId: 985, agentId: "agent", status: "Accepted", role: "Member", invitedAt: null, acceptedAt: null,
      user: { id: 985, displayName: "Owner", photoURL: null },
      agent: { id: "agent", userId: 985, displayName: "Runner", photoURL: null, createdAt: "2026-01-01T00:00:00.000Z", revokedAt: null,
        runtimeType: "EXTERNAL", heartbeatAt: null, permissions: null } },
  ],
  team: { id: "team", title: "Team", activeSubscriptionPlanId: "plan", compedUntil: null, compedPlan: null, totalSeats: 3,
    googleAccountId: "google", subscriptionPlan: [{ priceId: "price", subscriptionStatus: "Active" }],
    byokApiKeys: [{ provider: "openai", enabled: true, alwaysUse: false }], team_activity: { hasCompletedTrial: true } },
  project_view: { id: "project-view", default_view_id: "view", default_view: view,
    user_project_views: [{ userId: 985, appliedViewId: "view", appliedView: view, unsavedViewId: null, unsavedView: null }] },
};

function serverPayload() {
  const project = structuredClone(readableProject);
  Object.assign(project, { ai_custom_instructions: [{ customInstruction: "known-secret" }] });
  Object.assign(project.owner, { email: "known-secret" });
  project.members.forEach((member) => Object.assign(member.user, { email: "known-secret" }));
  Object.assign(project.team, { stripe_customer_id: "known-secret", allowedEmailDomains: ["known-secret"], googleAccount: { userId: 985 } });
  Object.assign(project.team.subscriptionPlan[0], { subscriptionId: "known-secret" });
  return { project, tasks: [{ id: 1, title: "Card" }], allViews: [view] };
}

test("the listed board fields match what the first page already receives", () => {
  const listed = projectListedBoardDocumentPayload(serverPayload());
  assert.deepEqual(listed, { project: readableProject, tasks: [{ id: 1, title: "Card" }], allViews: [view] });
  assert.deepEqual(listed, projectBoardDocumentPayload(serverPayload()));
});

test("a field nobody listed never reaches the browser at any level that holds people or billing", () => {
  const payload = serverPayload();
  const { project } = payload;
  const [member, agentMember] = project.members;
  for (const holder of [payload, project, project.team, project.team.subscriptionPlan[0], project.team.byokApiKeys[0],
    project.team.team_activity, project.owner, member, member.user, agentMember.agent]) holder.addedLater = "unlisted-secret";
  const sent = projectListedBoardDocumentPayload(payload);
  assert.doesNotMatch(JSON.stringify(sent), /unlisted-secret|known-secret/);
  assert.deepEqual(sent.project, readableProject);
});

test("a board without a team, or a payload without a board, still projects", () => {
  const payload = serverPayload();
  payload.project.team = null;
  assert.equal(projectListedBoardDocumentPayload(payload).project.team, null);
  assert.deepEqual(projectListedBoardDocumentPayload({ tasks: [], allViews: [] }), { tasks: [], allViews: [] });
});

function persistedStateHarness(context) {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = new Map([["recoil-persist", JSON.stringify({ currentUser: { id: 985 } })]]);
  const listeners = {};
  const localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => { saved.set(key, value); },
    removeItem: (key) => { saved.delete(key); },
  };
  const state = loadModule("src/lib/state.tsx", {}, { globals: {
    window: { localStorage, addEventListener: (name, listener) => { listeners[name] = listener; } },
    document: { visibilityState: "visible", addEventListener: () => {} },
  } });
  const { persistAtom } = state.recoilPersist();
  const persisted = (key, value) => state.atom({ key, default: value, effects_UNSTABLE: [persistAtom] });
  return { state, saved, listeners, persisted, store: createStore() };
}

test("clearing saved state cancels the waiting write, so sign-out never restores the old account", (context) => {
  const { state, saved, listeners, persisted, store } = persistedStateHarness(context);
  store.set(persisted("theme", "light"), "dark");
  state.clearPersistedState();
  assert.equal(saved.has("recoil-persist"), false);
  context.mock.timers.tick(1_000);
  listeners.pagehide();
  assert.equal(saved.has("recoil-persist"), false);
});

test("a write after clearing saves only its own value", (context) => {
  const { state, saved, persisted, store } = persistedStateHarness(context);
  const theme = persisted("theme", "light");
  store.set(theme, "dark");
  state.clearPersistedState();
  store.set(theme, "graphite");
  context.mock.timers.tick(1_000);
  assert.deepEqual(JSON.parse(saved.get("recoil-persist")), { theme: "graphite" });
});
