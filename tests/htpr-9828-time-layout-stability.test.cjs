const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const flag = loadModule("src/lib/flags/definitions/htpr-9828-time-layout-stability.ts");
const page = read("src/app/time/page.tsx");
const timeComp = read("src/app/time/TimeComp.tsx");
const hook = read("src/hooks/Task Detail/useTimeTracking.ts");

test("the flag starts for the owner and QA only", () => {
  assert.equal(flag.HTPR_9828_TIME_LAYOUT_STABILITY_FLAG, "htpr-9828-time-layout-stability");
  assert.equal(flag.default.key, flag.HTPR_9828_TIME_LAYOUT_STABILITY_FLAG);
  assert.equal(flag.default.defaultMode, "OWNER_AND_QA");
});

test("the server hands the signed-in user to the first paint only when the flag is on", () => {
  assert.match(page, /await isFeatureEnabled\(HTPR_9828_TIME_LAYOUT_STABILITY_FLAG, user\.id\)\)\s*\?\s*\(slimUserForCookie\(user\)/);
  assert.match(page, /:\s*null;\s*return <TimeComp initialUser=\{initialUser\} \/>/);
  assert.match(timeComp, /const currentUser = useCurrentUser\(\) \?\? initialUser;/);
  assert.match(timeComp, /appShellRailOn && currentUser \? "pl-\[var\(--app-shell-rail-w,48px\)\]"/);
});

test("the report keeps its last answer while filters settle, so the User filter does not bounce", () => {
  assert.match(timeComp, /const layoutStable = useFlag\(HTPR_9828_TIME_LAYOUT_STABILITY_FLAG\) \|\| initialUser !== null;/);
  assert.match(timeComp, /running,\n {2}\}, layoutStable\);/);
  assert.match(hook, /export function useTimeReport\(params: TimeReportParams, keepPrevious = false\)/);
  assert.match(hook, /placeholderData: keepPrevious \? keepPreviousData : undefined,/);
  assert.match(timeComp, /const canViewOthers = report\.data\?\.canViewOthers \?\? false;/);
});

test("every time total and timer keeps fixed-width digits", () => {
  const durations = timeComp.split("\n").filter((line) => line.includes("formatElapsed("));
  assert.ok(durations.length >= 3);
  for (const [index, line] of timeComp.split("\n").entries()) {
    if (!line.includes("{formatElapsed(")) continue;
    const context = timeComp.split("\n").slice(Math.max(0, index - 6), index + 1).join("\n");
    assert.match(context, /tabular-nums/, line.trim());
  }
});
