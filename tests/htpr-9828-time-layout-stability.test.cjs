const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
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
  const frames = [];
  const render = ({ reported, teamId, layoutStable, initial }) => {
    let result;
    for (let pass = 0; pass < 10; pass++) {
      cursor = 0;
      dirty = false;
      result = useStableCanViewOthers(reported, teamId, layoutStable, initial);
      frames.push(result);
      const effects = scheduled;
      scheduled = [];
      effects.forEach((effect) => effect());
      if (!dirty) return result;
    }
    throw new Error("the retention hook did not settle");
  };
  render.frames = frames;
  return render;
}

function renderPage({ adminProjectIds, searchParams = {} }) {
  const scopes = [];
  const TimeComp = () => null;
  const element = (type, props) => ({ type, props });
  const { default: TimePage } = loadModule("src/app/time/page.tsx", {
    "@/lib/auth/serverUser": { requireServerCookieUser: async () => ({ id: 7 }) },
    "@/lib/auth/slimUserCookie": { slimUserForCookie: (user) => ({ slim: user.id }) },
    "@/lib/timeTracking": {
      administeredProjectIds: async (userId, scope) => {
        scopes.push({ userId, ...scope });
        return adminProjectIds;
      },
    },
    "./TimeComp": { default: TimeComp },
    "react/jsx-runtime": { jsx: element, jsxs: element },
  });
  return TimePage({ searchParams: Promise.resolve(searchParams) }).then((rendered) => ({ rendered, scopes }));
}

test("the server hands the signed-in user and the first canViewOthers answer to the first paint", async () => {
  const on = await renderPage({ adminProjectIds: [3] });
  assert.deepEqual(on.rendered.props, { initialUser: { slim: 7 }, initialCanViewOthers: true });
  assert.deepEqual(on.scopes, [{ userId: 7, teamId: undefined, boardIds: undefined }]);

  const scoped = await renderPage({ adminProjectIds: [], searchParams: { team: "team-a" } });
  assert.equal(scoped.rendered.props.initialCanViewOthers, false);
  assert.deepEqual(scoped.scopes, [{ userId: 7, teamId: "team-a", boardIds: undefined }]);

  const board = await renderPage({ adminProjectIds: [], searchParams: { board: ["12", "13"] } });
  assert.equal(board.rendered.props.initialCanViewOthers, false);
  assert.deepEqual(board.scopes, [{ userId: 7, teamId: undefined, boardIds: [12, 13] }]);

  const invalid = await renderPage({ adminProjectIds: [3], searchParams: { board: "nope" } });
  assert.equal(invalid.rendered.props.initialCanViewOthers, false);
  assert.deepEqual(invalid.scopes, []);
  assert.match(timeComp, /const currentUser = useCurrentUser\(\) \?\? initialUser;/);
  assert.match(timeComp, /appShellRailOn && currentUser \? "md:pl-\[var\(--app-shell-rail-w,48px\)\]"/);
});

test("a scope change empties the report instead of leaving the last team's rows actionable", () => {
  assert.doesNotMatch(hook, /keepPreviousData/);
  assert.doesNotMatch(hook, /placeholderData/);
  assert.match(hook, /export function useTimeReport\(params: TimeReportParams\) \{/);
  assert.match(timeComp, /const entries = report\.data\?\.entries \?\? \[\];/);
});

test("canViewOthers survives the refetch for the same team and never leaks across teams", () => {
  assert.match(timeComp, /const layoutStable = true;/);
  assert.match(timeComp, /running,\n {2}\}\);/);
  assert.match(
    timeComp,
    /const canViewOthers = useStableCanViewOthers\(report\.data\?\.canViewOthers, selectedTeamId, layoutStable, initialCanViewOthers\);/
  );
});

test("an unstable layout reports the live answer and never remembers one", () => {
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
  assert.equal(render({ reported: undefined, teamId: "", layoutStable: true }), true);
  assert.equal(render({ reported: undefined, teamId: "team-b", layoutStable: true }), false);
});

test("the first team to resolve keeps the answer the unset team already had", () => {
  const render = createRetentionRunner();
  assert.equal(render({ reported: undefined, teamId: "", layoutStable: true }), false);
  assert.equal(render({ reported: true, teamId: "", layoutStable: true }), true);
  render.frames.length = 0;
  assert.equal(render({ reported: undefined, teamId: "team-a", layoutStable: true }), true);
  assert.equal(render({ reported: undefined, teamId: "team-a", layoutStable: true }), true);
  assert.equal(render({ reported: true, teamId: "team-a", layoutStable: true }), true);
  assert.ok(render.frames.every(Boolean), String(render.frames));
  assert.equal(render({ reported: undefined, teamId: "team-b", layoutStable: true }), false);
});

test("the server's first answer shows the User filter before any report resolves", () => {
  const on = createRetentionRunner();
  assert.equal(on({ reported: undefined, teamId: "", layoutStable: true, initial: true }), true);
  assert.equal(on({ reported: undefined, teamId: "team-a", layoutStable: true, initial: true }), true);
  assert.equal(on({ reported: true, teamId: "team-a", layoutStable: true, initial: true }), true);
  assert.ok(on.frames.every(Boolean), String(on.frames));
  assert.equal(on({ reported: undefined, teamId: "team-b", layoutStable: true, initial: true }), false);
});

test("every time total and timer keeps fixed-width digits", () => {
  const lines = [timeComp, read("src/app/time/TimeEntryRowContent.tsx")].join("\n").split("\n");
  const durations = lines.filter((line) => line.includes("formatElapsed("));
  assert.ok(durations.length >= 3);
  for (const [index, line] of lines.entries()) {
    if (!line.includes("{formatElapsed(")) continue;
    const context = lines.slice(Math.max(0, index - 6), index + 1).join("\n");
    assert.match(context, /tabular-nums/, line.trim());
  }
});
