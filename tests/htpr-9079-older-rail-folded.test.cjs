const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const {
  OLDER_CHAT_RAIL_SECTION,
  railCollapsedSections,
  nextCollapsedRailSections,
} = loadModule("src/lib/aiChat/railSectionFold.ts");

const folded = (stored) =>
  railCollapsedSections({ stored, foldOlderByDefault: true }).includes(
    OLDER_CHAT_RAIL_SECTION,
  );

const toggle = (stored, title, wasShut) =>
  nextCollapsedRailSections({ stored, title, wasShut, foldOlderByDefault: true });

test("a fresh or saved-empty chat list folds only Older", () => {
  for (const stored of [[], null]) {
    assert.equal(folded(stored), true);
    const shown = railCollapsedSections({ stored, foldOlderByDefault: true });
    assert.equal(shown.includes("Today"), false);
    assert.equal(shown.includes("Previous 7 days"), false);
  }
});

test("opening Older stays open after reload, and folding it stays shut", () => {
  const opened = toggle([], OLDER_CHAT_RAIL_SECTION, true);
  assert.equal(folded(opened), false);
  const shutAgain = toggle(opened, OLDER_CHAT_RAIL_SECTION, false);
  assert.equal(folded(shutAgain), true);
  const reopened = toggle(shutAgain, OLDER_CHAT_RAIL_SECTION, true);
  assert.equal(folded(reopened), false);
});

test("other saved folds stay, and a fold already saved before the change stays", () => {
  const shown = railCollapsedSections({
    stored: ["Today"],
    foldOlderByDefault: true,
  });
  assert.equal(shown.includes("Today"), true);
  assert.equal(shown.includes(OLDER_CHAT_RAIL_SECTION), true);
  assert.equal(shown.includes("Previous 7 days"), false);
  assert.deepEqual(
    railCollapsedSections({ stored: ["Older"], foldOlderByDefault: true }),
    ["Older"],
  );
  assert.equal(
    toggle(["Today"], "Today", true).includes("Today"),
    false,
  );
});
