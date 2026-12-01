const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(__filename, {
  interopDefault: true,
  alias: { "@": path.join(root, "src") },
});
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const {
  LEFT_SIDEBAR_KEY,
  appShellRailWidth,
  isLeftSidebarHidden,
  isLeftSidebarShortcut,
  isRailHiddenOnPage,
  leftSidebarCommandName,
} = jiti(path.join(root, "src/lib/leftSidebar.ts"));
test("flag is an Owner + QA improvement", () => {
  const source = read("src/lib/flags/definitions/htpr-9686-hide-left-sidebar.ts");
  assert.match(source, /HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG = "htpr-9686-hide-left-sidebar"/);
  assert.match(source, /kind: "improvement"/);
  assert.match(source, /defaultMode: "OWNER_AND_QA"/);
});

test("Cmd+\\ on Mac and Ctrl+\\ elsewhere toggle the sidebar, nothing else does", () => {
  const base = { code: "Backslash", key: "\\", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false };
  assert.equal(LEFT_SIDEBAR_KEY, "\\");
  assert.equal(isLeftSidebarShortcut({ ...base, ctrlKey: true }, false), true);
  assert.equal(isLeftSidebarShortcut({ ...base, metaKey: true }, true), true);
  assert.equal(isLeftSidebarShortcut({ ...base, metaKey: true }, false), false);
  assert.equal(isLeftSidebarShortcut({ ...base, ctrlKey: true }, true), false);
  assert.equal(isLeftSidebarShortcut(base, false), false);
  assert.equal(isLeftSidebarShortcut({ ...base, ctrlKey: true, shiftKey: true }, false), false);
  assert.equal(isLeftSidebarShortcut({ ...base, ctrlKey: true, altKey: true }, false), false);
  assert.equal(isLeftSidebarShortcut({ ...base, ctrlKey: true, isComposing: true }, false), false);
  assert.equal(isLeftSidebarShortcut({ ...base, ctrlKey: true, code: "BracketLeft", key: "[" }, false), false);
});

test("Cmd/Ctrl+\\ does not collide with existing shortcuts", () => {
  assert.match(read("src/components/ProviderGlobal/GloablProviders.tsx"), /KeyCodes\.BACKSLASH && !cmdControl/);
  assert.equal(read("src/lib/constants/railToggleKey.ts").includes('"["'), true);
  assert.doesNotMatch(read("src/lib/constants/shortcuts.ts"), /cmdControl, "\\\\"/);
});

test("hiding and showing: hidden only when the flag is on and the person saved hidden", () => {
  assert.equal(isLeftSidebarHidden(true, true), true);
  assert.equal(isLeftSidebarHidden(true, false), false);
  assert.equal(isLeftSidebarHidden(true, null), false);
  assert.equal(isLeftSidebarHidden(true, undefined), false);
  assert.equal(leftSidebarCommandName(false), "Hide left sidebar");
  assert.equal(leftSidebarCommandName(true), "Show left sidebar");
  assert.equal(isRailHiddenOnPage(), false);
});

test("flag off keeps the sidebar visible even with a saved hidden choice", () => {
  assert.equal(isLeftSidebarHidden(false, true), false);
  assert.equal(appShellRailWidth(isLeftSidebarHidden(false, true), false), "48px");
  assert.equal(appShellRailWidth(isLeftSidebarHidden(false, true), true), "130px");
});

test("rail width is unchanged while visible and zero while hidden", () => {
  assert.equal(appShellRailWidth(false, false), "48px");
  assert.equal(appShellRailWidth(false, true), "130px");
  assert.equal(appShellRailWidth(true, false), "0px");
  assert.equal(appShellRailWidth(true, true), "0px");
});

test("hidden choice is saved per person in UserSetting and defaults to visible", () => {
  assert.match(read("src/prisma/schema.prisma"), /leftSidebarHidden\s+Boolean\s+@default\(false\)/);
  assert.match(
    read("src/prisma/migrations/20261201120000_htpr_9686_left_sidebar_hidden/migration.sql"),
    /ALTER TABLE "UserSetting" ADD COLUMN "leftSidebarHidden" BOOLEAN NOT NULL DEFAULT false;/,
  );
  const route = read("src/app/api/users/preferences/route.ts");
  assert.match(route, /typeof body\.leftSidebarHidden !== "boolean"/);
  assert.match(
    route,
    /if \(await isFeatureEnabled\(HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG, user\.id\)\) \{\s*data\.leftSidebarHidden = body\.leftSidebarHidden;/,
  );
  assert.match(route, /leftSidebarHidden: true,\n\s*\} as const;/);
  const fetch = read("src/utils/controllers/users/fetch_preferences.ts");
  assert.match(fetch, /leftSidebarHidden: true,/);
  assert.match(fetch, /inboxSplitsOverflowHidden: false, leftSidebarHidden: false,/);
  assert.match(read("src/hooks/General/useGetUserPreferences.tsx"), /leftSidebarHidden: false,\n\};/);
  const hook = read("src/hooks/General/useLeftSidebarHidden.ts");
  assert.match(hook, /axios\.post\("\/api\/users\/preferences", \{ leftSidebarHidden: !current \}\)/);
  assert.match(hook, /if \(!enabled\) return;/);
  assert.match(hook, /catch \{\s*setHidden\(current\);/);
});

test("rail, reveal control, Ctrl+K entry and shortcut all branch on the flag (Off keeps today's behavior)", () => {
  const rail = read("src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx");
  assert.match(rail, /const railHidden = leftSidebar\.hidden;/);
  assert.match(rail, /appShellRailWidth\(railHidden, wide\)/);
  assert.match(rail, /if \(hideLeftSidebar && railHidden\) \{\s*return \(\s*<button\s*onClick=\{leftSidebar\.toggle\}[\s\S]*?aria-label="Show left sidebar"/);
  const palette = read("src/components/Modals/commands/HTC/commands.tsx");
  assert.match(palette, /if \(hideLeftSidebar && appShellRailOn && !isMobile\) registryGroups\.find\(\(group\) => group\.group === "App shell surfaces"\)/);
  assert.match(palette, /name: leftSidebarCommandName\(isRailHiddenOnPage\(\)\), keyboard: \["CTRL", LEFT_SIDEBAR_KEY\]/);
  assert.match(palette, /if \(command\.key === "toggleLeftSidebar"\) \{ resetShowCommands\(\); if \(hideLeftSidebar\) window\.dispatchEvent\(new Event\(LEFT_SIDEBAR_TOGGLE_EVENT\)\); return; \}/);
  const shortcuts = read("src/hooks/Homepage/useAppShellSurfaceShortcuts.ts");
  assert.match(shortcuts, /hideLeftSidebar && listen\s*\?/);
  assert.match(shortcuts, /if \(!sidebarKeysLive \|\| !isLeftSidebarShortcut\(event, isApple\)\) return;/);
  assert.match(shortcuts, /window\.addEventListener\(LEFT_SIDEBAR_TOGGLE_EVENT, toggle\)/);
});
