const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("./refactored-module-source.cjs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(__filename, {
  interopDefault: true,
  alias: { "@": path.join(root, "src") },
});
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const {
  shouldHydrateTimeQuickLog,
  timeQuickLogRequestKey,
  timeQuickLogTaskUrl,
  timeQuickLogUrl,
} = jiti(path.join(root, "src/lib/timeQuickLog.ts"));
const { manualEntryTimes, parseTimeMinutes } = jiti(
  path.join(root, "src/lib/timeManualEntry.ts")
);
const { parseTimeReportFilters } = jiti(
  path.join(root, "src/lib/timeReportFilters.ts")
);

test("quick-log URL carries the board, task, and add intent", () => {
  assert.equal(timeQuickLogUrl(15, 23988), "/time?board=15&task=23988&add=1");
});

test("quick-log prefers the focused task's board over the ambient board", () => {
  assert.equal(
    timeQuickLogTaskUrl(23988, 339, 15),
    "/time?board=339&task=23988&add=1"
  );
  assert.equal(
    timeQuickLogTaskUrl(23988, undefined, 15),
    "/time?board=15&task=23988&add=1"
  );
  assert.equal(timeQuickLogTaskUrl(23988, undefined, undefined), null);
});

test("both Ctrl+K task-time commands use quick-log navigation", () => {
  const source = read("src/components/commandDispatcher.ts").split("function dispatchCommandGroup1")[1];
  const start = source.indexOf("case CommandMode.GoToTimeThisTask:");
  const end = source.indexOf("case CommandMode.GoToTimeThisBoard:", start);
  const taskTimeCommands = source.slice(start, end);

  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  assert.match(taskTimeCommands, /case CommandMode\.GoToTimeThisTask:/);
  assert.match(taskTimeCommands, /case CommandMode\.LogTimeOnTask:/);
  assert.equal(
    [...taskTimeCommands.matchAll(/timeQuickLogTaskUrl\(/g)].length,
    2
  );
  assert.match(taskTimeCommands, /GoToHandler\(url \?\? "\/time"\)/);
});

test("changing a quick-log URL creates a new hydration request", () => {
  assert.equal(timeQuickLogRequestKey(15, "100", true), "15:100");
  assert.equal(timeQuickLogRequestKey(15, "101", true), "15:101");
  assert.equal(timeQuickLogRequestKey(16, "101", true), "16:101");
  assert.equal(timeQuickLogRequestKey(15, "101", false), null);
  assert.equal(shouldHydrateTimeQuickLog("15:101", null), true);
  assert.equal(shouldHydrateTimeQuickLog("15:101", "15:101"), false);
  assert.equal(shouldHydrateTimeQuickLog("15:102", "15:101"), true);
  assert.equal(shouldHydrateTimeQuickLog(null, "15:101"), false);
});

test("manual entries preserve the selected calendar day in UTC+14", () => {
  const { startedAt, endedAt } = manualEntryTimes("2026-08-17", 30, -14 * 60);

  assert.equal(startedAt.toISOString(), "2026-08-16T22:00:00.000Z");
  assert.equal(endedAt.toISOString(), "2026-08-16T22:30:00.000Z");
});

test("manual entries preserve the selected calendar day in UTC-12", () => {
  const { startedAt } = manualEntryTimes("2026-08-17", 30, 12 * 60);

  assert.equal(startedAt.toISOString(), "2026-08-18T00:00:00.000Z");
});

test("time report quick-add opens and preselects the requested task", () => {
  const source = read("src/app/time/TimeComp.tsx");

  assert.match(source, /searchParams\?\.get\("add"\) === "1"/);
  assert.match(source, /setAddEntryOpen\(true\)/);
  assert.match(source, /String\(candidate\.id\) === task/);
  assert.match(source, /setSelectedTask\(matchingTask\)/);
});

test("scope changes remove stale task and quick-add filters", () => {
  const source = read("src/app/time/TimeComp.tsx");

  assert.ok(
    [...source.matchAll(/task: null,\s+add: null,/g)].length >= 2,
    "team and board changes must both clear task and add",
  );
});

test("JSON minute routes reject values that only coerce to numbers", () => {
  for (const value of ["1", true, [1], 1.5, 0, 1441, null]) {
    assert.equal(parseTimeMinutes(value), null);
  }
  for (const file of [
    "src/app/api/time/entries/route.ts",
    "src/app/api/time/log/route.ts",
  ]) {
    assert.match(read(file), /parseTimeMinutes\(body\?\.minutes\)/);
  }
  const { timeOperations } = jiti(path.join(root, "src/lib/mcp/registry/time.ts"));
  for (const minutes of ["1", true, [1], 1.5, 0, 1441, null, 1, 1440]) {
    assert.equal(
      timeOperations.log.restRequest.safeParse({ task: "42", minutes }).success,
      parseTimeMinutes(minutes) !== null
    );
  }
  assert.match(
    read("src/app/api/ai/chat/stream/route.ts"),
    /minutes: z\.number\(\)\.int\(\)\.min\(1\)\.max\(1440\)/
  );
  assert.equal(parseTimeMinutes(1), 1);
  assert.equal(parseTimeMinutes(1440), 1440);
});

test("report filters reject empty comma-separated board and user values", () => {
  for (const query of [
    "board=1,,2",
    "board=1,",
    "board=",
    "user=me,,5",
    "user=me,",
    "user=",
  ]) {
    assert.equal(
      parseTimeReportFilters(new URLSearchParams(query), 6).success,
      false,
      query
    );
  }
});

test("report filters preserve valid lists, dates, and the current-user alias", () => {
  const parsed = parseTimeReportFilters(
    new URLSearchParams(
      "team=team-1&board=15,16&board=15&user=me,7&task=23988&from=0001-01-01&to=2026-08-17T23:59:59.999Z&running=true"
    ),
    6
  );

  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.filters.boardIds, [15, 16]);
  assert.deepEqual(parsed.filters.filterUserIds, [6, 7]);
  assert.equal(parsed.filters.from.toISOString(), "0001-01-01T00:00:00.000Z");
  assert.equal(parsed.filters.to.toISOString(), "2026-08-17T23:59:59.999Z");
  assert.equal(parsed.filters.runningOnly, true);
});

test("report filters reject ambiguous or non-decimal scalar values", () => {
  for (const query of [
    "task=1e3",
    "task=0x10",
    "task=9007199254740993",
    "task=1&task=2",
    "team=one&team=two",
    "from=2026-08-17&from=2026-08-18",
    "to=2026-08-17&to=2026-08-18",
    "running=true&running=false",
    "team=",
    "team=%20",
  ]) {
    assert.equal(
      parseTimeReportFilters(new URLSearchParams(query), 6).success,
      false,
      query
    );
  }
});

test("date-only report upper bounds include the entire selected day", () => {
  const parsed = parseTimeReportFilters(
    new URLSearchParams("from=2026-08-17&to=2026-08-17"),
    6
  );

  assert.equal(parsed.success, true);
  assert.equal(parsed.filters.from.toISOString(), "2026-08-17T00:00:00.000Z");
  assert.equal(parsed.filters.to.toISOString(), "2026-08-17T23:59:59.999Z");
});

test("running timers are pinned before the 1000-row report cap", () => {
  const source = read("src/lib/timeTracking.ts");
  const pin = source.indexOf('{ endedAt: { sort: "asc", nulls: "first" } }');
  const cap = source.indexOf("take: 1000");

  assert.ok(pin !== -1 && pin < cap);
});

test("admin time reports retain archived history and the requested user filter", async () => {
  const source = read("src/lib/timeTracking.ts");
  const start = source.indexOf("export async function listReport(");
  const end = source.indexOf("\nexport async function updateEntry(", start);
  const javascript = ts.transpileModule(source.slice(start, end), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const loaded = { exports: {} };
  let reportWhere;

  new Function(
    "module",
    "exports",
    "prisma",
    "getProjectWhere",
    "elapsedSeconds",
    javascript
  )(
    loaded,
    loaded.exports,
    {
      timeEntry: {
        findMany: async ({ where }) => {
          reportWhere = where;
          return [];
        },
      },
    },
    (userId) => ({ OR: [{ ownerId: userId }] }),
    () => 0
  );

  await loaded.exports.listReport(6, {
    filterUserId: 7,
    adminProjectIds: [16],
  });

  assert.equal(reportWhere.userId, 7);
  assert.deepEqual(reportWhere.OR, [
    { userId: 6 },
    { task: { projectId: { in: [16] } } },
  ]);
  assert.deepEqual(reportWhere.task.project.status, {
    in: ["Normal", "Archive"],
  });
  assert.deepEqual(reportWhere.task.project.OR, [{ ownerId: 6 }]);
});

test("time reports limit plain members to their own entries (HTPR-4228)", async () => {
  const source = read("src/lib/timeTracking.ts");
  const start = source.indexOf("export async function listReport(");
  const end = source.indexOf("\nexport async function updateEntry(", start);
  const javascript = ts.transpileModule(source.slice(start, end), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const loaded = { exports: {} };
  let reportWhere;
  const day = (offset) => new Date(Date.UTC(2026, 8, 9, 10, offset));
  const row = (id, userId, projectId) => ({
    id,
    userId,
    note: null,
    startedAt: day(id),
    endedAt: day(id + 30),
    pausedAt: null,
    createdAt: day(id),
    task: {
      projectId,
      uniqueIndex: id,
      ticketNumber: `T-${id}`,
      title: `Task ${id}`,
      project: { title: `Board ${projectId}` },
    },
    user: { displayName: `User ${userId}` },
  });
  const rows = [row(1, 6, 15), row(2, 7, 15), row(3, 7, 16)];

  new Function(
    "module",
    "exports",
    "prisma",
    "getProjectWhere",
    "elapsedSeconds",
    "recordAgentBoardScopeMiss",
    "isFeatureEnabled",
    "HTPR_11134_WITH_PROJECT_ACCESS_FLAG",
    javascript
  )(
    loaded,
    loaded.exports,
    {
      timeEntry: {
        findMany: async ({ where }) => {
          reportWhere = where;
          const adminIds = where.OR?.[1]?.task?.projectId?.in ?? [];
          return rows
            .filter(
              (rowCandidate) =>
                rowCandidate.userId === 6 ||
                adminIds.includes(rowCandidate.task.projectId)
            )
            .sort((a, b) => b.startedAt - a.startedAt);
        },
      },
      project: { findMany: async () => [{ id: 16 }] },
    },
    () => ({}),
    () => 0,
    () => {},
    async () => false,
    "htpr-11134-with-project-access"
  );

  const visible = await loaded.exports.listReport(6);

  assert.deepEqual(visible.map((entry) => entry.id), [3, 1]);
  assert.equal(visible[0].canManage, true);
  assert.equal(visible[1].canManage, false);
  assert.deepEqual(reportWhere.OR, [
    { userId: 6 },
    { task: { projectId: { in: [16] } } },
  ]);
});

test("without other-user scope the report query is pinned to the caller", async () => {
  const source = read("src/lib/timeTracking.ts");
  const start = source.indexOf("export async function listReport(");
  const end = source.indexOf("\nexport async function updateEntry(", start);
  const javascript = ts.transpileModule(source.slice(start, end), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const loaded = { exports: {} };
  let reportWhere;

  new Function(
    "module",
    "exports",
    "prisma",
    "getProjectWhere",
    "elapsedSeconds",
    "isFeatureEnabled",
    "HTPR_11134_WITH_PROJECT_ACCESS_FLAG",
    javascript
  )(
    loaded,
    loaded.exports,
    {
      timeEntry: {
        findMany: async ({ where }) => {
          reportWhere = where;
          return [];
        },
      },
      project: { findMany: async () => [] },
    },
    () => ({}),
    () => 0,
    async () => false,
    "htpr-11134-with-project-access"
  );

  await loaded.exports.listReport(6, { filterUserId: 7 });

  assert.deepEqual(reportWhere.userId, 6);
});

test("administered boards come from the report scope", async () => {
  const source = read("src/lib/timeTracking.ts");
  const start = source.indexOf("export async function administeredProjectIds(");
  const end = source.indexOf("\nexport async function updateEntry(", start);
  const javascript = ts.transpileModule(source.slice(start, end), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const loaded = { exports: {} };
  let capturedWhere;

  new Function(
    "module",
    "exports",
    "prisma",
    "getProjectWhere",
    "withProjectAccess",
    "isFeatureEnabled",
    "HTPR_11134_WITH_PROJECT_ACCESS_FLAG",
    javascript
  )(
    loaded,
    loaded.exports,
    {
      project: {
        findMany: async ({ where }) => {
          capturedWhere = where;
          return [{ id: 15 }, { id: 16 }];
        },
      },
    },
    () => ({ OR: [{ id: 15 }] }),
    (access, extra) => ({ access, extra }),
    async () => true,
    "htpr-11134-with-project-access"
  );

  assert.deepEqual(
    await loaded.exports.administeredProjectIds(6, { teamId: "t1" }),
    [15, 16]
  );
  assert.deepEqual(capturedWhere.access, { OR: [{ id: 15 }] });
  assert.equal(capturedWhere.extra.teamId, "t1");
  assert.deepEqual(capturedWhere.extra.OR, [
    { ownerId: 6 },
    {
      members: {
        some: { userId: 6, status: "Accepted", agentId: null, role: "Admin" },
      },
    },
  ]);

  const empty = { exports: {} };
  new Function("module", "exports", "prisma", "getProjectWhere", "withProjectAccess", "isFeatureEnabled", "HTPR_11134_WITH_PROJECT_ACCESS_FLAG", javascript)(
    empty,
    empty.exports,
    { project: { findMany: async () => [] } },
    () => ({}),
    (access, extra) => ({ access, extra }),
    async () => true,
    "htpr-11134-with-project-access"
  );
  assert.deepEqual(await empty.exports.administeredProjectIds(6), []);
});

for (const adminProjectIds of [[], [16]]) {
  test(`report route preserves scoped access with ${adminProjectIds.length} administered boards`, async () => {
    let reportOptions;
    const entry = {
      startedAt: new Date("2026-10-21T10:00:00.000Z"),
      endedAt: null,
      pausedAt: null,
    };
    const { GET } = require("./task-route-loader.cjs").load("src/app/api/time/report/route.ts", {
      "../_lib": { getTimeRequestUser: async () => ({ userId: 6 }) },
      "@/lib/timeTracking": {
        administeredProjectIds: async (userId, scope) => {
          assert.equal(userId, 6);
          assert.deepEqual(scope, { teamId: "t1", boardIds: [16] });
          return adminProjectIds;
        },
        listReport: async (userId, options) => {
          assert.equal(userId, 6);
          reportOptions = options;
          return [entry];
        },
      },
    });
    const response = await GET({ nextUrl: new URL("https://example.test/api/time/report?team=t1&board=16&user=7") });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.canViewOthers, adminProjectIds.length > 0);
    assert.deepEqual(reportOptions.adminProjectIds, adminProjectIds);
    assert.deepEqual(reportOptions.filterUserIds, adminProjectIds.length ? [7] : undefined);
    assert.deepEqual(body.entries, [{ ...entry, startedAt: entry.startedAt.toISOString() }]);
  });
}

test("the report route hides the user filter without other-user scope", () => {
  const route = read("src/app/api/time/report/route.ts");

  assert.match(route, /administeredProjectIds\(auth\.userId/);
  assert.match(
    route,
    /canViewOthers = adminProjectIds\.length > 0/,
    "reports must never expose entries outside the caller's admin scope"
  );
  assert.match(route, /canViewOthers,/);
  assert.match(
    route,
    /filterUserIds: undefined/,
    "without other-user scope the user filter must be ignored, not left to empty the report"
  );

  const screen = read("src/app/time/TimeComp.tsx");

  assert.match(screen, /report\.data\?\.canViewOthers/);
  assert.match(
    screen,
    /\{canViewOthers && \(\s+<ScopeField label="User" containerOnly>/,
    "the User filter must render only when the server allows other users"
  );
});

test("archived task details keep a stop-only timer path", () => {
  const source = read("src/lib/timeTracking.ts");
  const access = read("src/app/api/time/_lib.ts");

  assert.match(
    source,
    /task\?\.project\.status === "Normal" \? \{\} : \{ endedAt: null \}/
  );
  assert.match(access, /status: \{ in: \["Normal", "Archive"\] \}/);
  assert.match(source, /status: \{ in: \["Normal", "Archive"\] \}/);
});
