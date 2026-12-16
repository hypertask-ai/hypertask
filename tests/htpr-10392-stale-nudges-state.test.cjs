const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function buildSql(strings, values) {
  let text = strings[0];
  const params = [];
  values.forEach((value, index) => {
    if (value && value.__sql) {
      text += value.text;
      params.push(...value.params);
    } else {
      text += "?";
      params.push(value);
    }
    text += strings[index + 1];
  });
  return { __sql: true, text, params };
}

const Prisma = {
  empty: { __sql: true, text: "", params: [] },
  sql: buildSql,
  join(items, separator = ", ") {
    return {
      __sql: true,
      text: items.map(() => "?").join(separator),
      params: [...items],
    };
  },
};

function loadSweep({ claimedRows, createTaskNotifications }) {
  const queries = { raw: [], execute: [] };
  const broadcasts = [];
  const db = {
    $queryRaw: async (strings, ...values) => {
      queries.raw.push(buildSql(strings, values));
      return claimedRows;
    },
    $executeRaw: async (strings, ...values) => {
      queries.execute.push(buildSql(strings, values));
      return 1;
    },
  };
  const { sweepStaleNudges } = loadModule("src/utils/controllers/tasks/sweepStaleNudges.ts", {
    "@prisma/client": { Prisma },
    "@/lib/prisma": { default: db },
    "@/lib/realtime/server": { broadcastInboxChange: (...args) => broadcasts.push(args) },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 99 } },
    "./invokeDueDate": {
      getUserIdsForNotification: async () => [7],
      createTaskNotifications,
    },
  });
  return { sweepStaleNudges, queries, broadcasts };
}

test("a failed stale nudge clears only the timestamp it claimed", async (t) => {
  t.mock.method(console, "log", () => {});
  const claimedAt = new Date("2026-10-09T10:00:00.000Z");
  const sweep = loadSweep({
    claimedRows: [{ id: 42, projectId: 15, userId: 7, staleNudgedAt: claimedAt }],
    createTaskNotifications: async () => {
      throw new Error("notification write failed");
    },
  });

  assert.equal(await sweep.sweepStaleNudges(), 1);
  assert.equal(sweep.queries.execute.length, 1);
  assert.match(sweep.queries.execute[0].text, /SET "staleNudgedAt" = NULL/);
  assert.match(sweep.queries.execute[0].text, /AND "staleNudgedAt" = \?/);
  assert.deepEqual(sweep.queries.execute[0].params, [42, claimedAt]);
  assert.deepEqual(sweep.broadcasts, []);
});

test("the claim query skips done, completed, deleted and archived work", async () => {
  const sweep = loadSweep({ claimedRows: [], createTaskNotifications: async () => {} });
  await sweep.sweepStaleNudges();

  const query = sweep.queries.raw[0];
  assert.match(query.text, /LEFT JOIN "Section" s/);
  assert.match(query.text, /NOT COALESCE\(\s*s\."isDone",\s*LOWER\(BTRIM\(t\.section\)\) IN/);
  assert.match(query.text, /t\."deletedAt" IS NULL/);
  assert.match(query.text, /t\."archivedAt" IS NULL/);
  assert.ok(query.params.includes("done"));
  assert.ok(query.params.includes("completed"));
});

function loadStalenessRoute(project) {
  const calls = { updates: [] };
  const tx = {
    project: {
      findFirst: async () => project,
      updateMany: async (args) => {
        calls.updates.push(args);
        return { count: 1 };
      },
    },
  };
  const route = loadModule("src/app/api/projects/staleness/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/prisma": { default: { $transaction: (run) => run(tx) } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  return { route, calls };
}

const postStaleness = (route, body) =>
  route.POST({ headers: new Headers(), json: async () => body });

test("turning staleness off clears stale reminders", async () => {
  const { route, calls } = loadStalenessRoute({
    staleWarnDays: 7,
    staleHotDays: 20,
    staleNudgeEnabled: true,
  });

  const response = await postStaleness(route, { projectId: 15, enabled: false });

  assert.equal(response.status, 200);
  assert.equal(response.body.nudgeEnabled, false);
  assert.equal(calls.updates[0].data.stalenessEnabled, false);
  assert.equal(calls.updates[0].data.staleNudgeEnabled, false);
});

test("saving reminders on while staleness is off stores them off", async () => {
  const { route, calls } = loadStalenessRoute({
    staleWarnDays: 7,
    staleHotDays: 20,
    staleNudgeEnabled: false,
  });

  const response = await postStaleness(route, {
    projectId: 15,
    enabled: false,
    nudgeEnabled: true,
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.nudgeEnabled, false);
  assert.equal(calls.updates[0].data.stalenessEnabled, false);
  assert.equal(calls.updates[0].data.staleNudgeEnabled, false);
});

test("staleness on keeps reminders available when requested", async () => {
  const { route, calls } = loadStalenessRoute({
    staleWarnDays: 7,
    staleHotDays: 20,
    staleNudgeEnabled: false,
  });

  const response = await postStaleness(route, {
    projectId: 15,
    enabled: true,
    nudgeEnabled: true,
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.nudgeEnabled, true);
  assert.equal(calls.updates[0].data.staleNudgeEnabled, true);
});
