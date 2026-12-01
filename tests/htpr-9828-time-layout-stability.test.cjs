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

function createRetentionRunner() {
  const states = [];
  const deps = [];
  let cursor = 0;
  let dirty = false;
  let scheduled = [];
  const react = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in states)) states[slot] = initial;
      return [states[slot], (next) => {
        const value = typeof next === "function" ? next(states[slot]) : next;
        if (value !== states[slot]) {
          states[slot] = value;
          dirty = true;
        }
      }];
    },
    useEffect(effect, next) {
      const slot = cursor++;
      const previous = deps[slot];
      const changed = !previous || !next.every((value, index) => Object.is(value, previous[index]));
      deps[slot] = next;
      if (changed) scheduled.push(effect);
    },
  };
  const { useStableCanViewOthers } = loadModule("src/app/time/useStableCanViewOthers.ts", { react });
  return ({ reported, teamId, layoutStable }) => {
    let result;
    for (let render = 0; render < 10; render++) {
      cursor = 0;
      dirty = false;
      result = useStableCanViewOthers(reported, teamId, layoutStable);
      const effects = scheduled;
      scheduled = [];
      effects.forEach((effect) => effect());
      if (!dirty) return result;
    }
    throw new Error("the retention hook did not settle");
  };
}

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
});

test("a gate that is still off reports the live answer and never remembers one", () => {
  const render = createRetentionRunner();
  assert.equal(render({ reported: undefined, teamId: "team-a", layoutStable: false }), false);
  assert.equal(render({ reported: true, teamId: "team-a", layoutStable: false }), true);
  assert.equal(render({ reported: false, teamId: "team-a", layoutStable: false }), false);
  assert.equal(render({ reported: false, teamId: "", layoutStable: false }), false);
});

test("canViewOthers holds its last answer for the same team while the report refetches", () => {
  const render = createRetentionRunner();
  assert.equal(render({ reported: true, teamId: "team-a", layoutStable: true }), true);
  assert.equal(render({ reported: undefined, teamId: "team-a", layoutStable: true }), true);
  assert.equal(render({ reported: false, teamId: "team-a", layoutStable: true }), false);
  assert.equal(render({ reported: undefined, teamId: "team-a", layoutStable: true }), false);
});

test("a team switch never inherits the previous team's permission", () => {
  const render = createRetentionRunner();
  assert.equal(render({ reported: true, teamId: "team-a", layoutStable: true }), true);
  assert.equal(render({ reported: undefined, teamId: "team-b", layoutStable: true }), false);
  assert.equal(render({ reported: false, teamId: "team-b", layoutStable: true }), false);
  assert.equal(render({ reported: undefined, teamId: "team-a", layoutStable: true }), true);
  assert.equal(render({ reported: undefined, teamId: "", layoutStable: true }), false);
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
