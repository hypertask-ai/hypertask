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
const retention = read("src/app/time/useStableCanViewOthers.ts");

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

test("a scope change empties the report instead of leaving the last team's rows actionable", () => {
  assert.doesNotMatch(hook, /keepPreviousData/);
  assert.doesNotMatch(hook, /placeholderData/);
  assert.match(hook, /export function useTimeReport\(params: TimeReportParams\) \{/);
  assert.match(timeComp, /const entries = report\.data\?\.entries \?\? \[\];/);
});

test("canViewOthers survives the refetch for the same team and never leaks across teams", () => {
  assert.match(timeComp, /const layoutStable = useFlag\(HTPR_9828_TIME_LAYOUT_STABILITY_FLAG\) \|\| initialUser !== null;/);
  assert.match(timeComp, /running,\n {2}\}\);/);
  assert.match(
    timeComp,
    /const canViewOthers = useStableCanViewOthers\(report\.data\?\.canViewOthers, selectedTeamId, layoutStable\);/
  );
  assert.match(retention, /if \(!layoutStable \|\| resolved === undefined \|\| !teamId\) return;/);
  assert.match(retention, /previous\[teamId\] === resolved \? previous : \{ \.\.\.previous, \[teamId\]: resolved \}/);
  assert.match(retention, /return resolved \?\? byTeam\[teamId\] \?\? false;/);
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
