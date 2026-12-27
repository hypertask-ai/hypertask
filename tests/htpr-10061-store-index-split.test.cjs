const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("store re-exports the same workspace view atoms without changing their defaults", () => {
  const persistAtom = () => {};
  const stubs = {
    "@/lib/state": { atom: options => options, selectorFamily: options => options, recoilPersist: () => ({ persistAtom }) },
    "jotai/utils": { atomWithStorage: (key, value) => ({ key, default: value }), createJSONStorage: () => ({}) },
  };
  const options = { cache: new Map() };
  const store = loadModule("src/store/index.ts", stubs, options);
  const workspace = loadModule("src/store/workspaceViewAtoms.ts", stubs, options);
  const defaults = {
    currentViewAtom: "week", calendarSettingsAtom: { weekStartsOn: "monday", showWeekends: false },
    isFavoritesExpandedAtom: false, boardSortModeAtom: "teams", lastUsedBoardsAtom: {},
    agentChatTeamCycleAtom: null, agentChatMobileFullscreenAtom: false, calendarCheckedProjectsAtom: {},
    calendarBoardsSidebarOpenAtom: false,
    calendarTaskFiltersAtom: { assignedToMe: false, updatedBy: [], createdBy: [], priority: [], assignees: [], assigneeAgents: [], updatedByAgents: [], labels: [], size: [], matchFilters: "ANY" },
    calendarSortAtom: null, agentToEditAtom: null, mobileTopBarTitleAtom: null, showAccountSwitcherAtom: false,
    phoneTicketBarSlotAtom: { title: null, actions: null }, phoneTicketBackAtom: null,
  };
  assert.deepEqual(Object.keys(workspace).sort(), Object.keys(defaults).sort());
  for (const [name, value] of Object.entries(defaults)) {
    assert.ok(store[name], name);
    assert.strictEqual(store[name], workspace[name], name);
    assert.deepEqual(store[name].default, value, name);
  }
  for (const name of ["currentViewAtom", "calendarSettingsAtom", "isFavoritesExpandedAtom", "boardSortModeAtom", "lastUsedBoardsAtom", "calendarCheckedProjectsAtom", "calendarTaskFiltersAtom", "calendarSortAtom"]) {
    assert.deepEqual(store[name].effects_UNSTABLE, [persistAtom], name);
  }
});
