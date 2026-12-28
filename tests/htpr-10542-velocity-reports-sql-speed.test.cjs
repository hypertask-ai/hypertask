const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("velocity route starts session and current user lookups concurrently", async () => {
  const started = [];
  let resolveSession, resolveUser;
  const route = loadModule("src/app/api/reports/velocity/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "next/headers": { cookies: async () => ({ get: () => null }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/getSessionUser": { getSessionUser: () => { started.push("session"); return new Promise((r) => { resolveSession = r; }); } },
    "@/lib/auth/currentUser": { loadCurrentUser: () => { started.push("user"); return new Promise((r) => { resolveUser = r; }); } },
    "@/utils/controllers/reports/velocityReport": { loadVelocityReport: async () => null },
  });
  const pending = route.GET({ headers: new Headers(), nextUrl: { searchParams: new URLSearchParams("projectId=15") } });
  await settle();
  assert.deepEqual([...started].sort(), ["session", "user"]);
  resolveSession({ userId: 6, agentId: null, teamScope: null });
  resolveUser({ user: { id: 6 } });
  assert.equal((await pending).status, 404);
});

function velocityHarness(prisma) {
  const calls = { comments: null };
  const mod = loadModule("src/utils/controllers/reports/velocityReport.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ staleWarnDays: 7, staleHotDays: 3, section: [], owner: { id: 1, displayName: "A", email: "a@b.c" }, members: [] }) },
      task: { findMany: async () => [] },
      ...prisma,
    } },
    "@/lib/flags": stubFlags({ "htpr-11134-with-project-access": true }),
    "@/lib/velocity": {
      buildVelocityReport: (_tasks, comments) => { calls.comments = comments; return null; },
      resolveVelocityRange: () => "30d",
      velocityWindow: () => ({ priorStart: new Date(0), windowStart: new Date("2026-01-01T00:00:00Z") }),
    },
    "@/lib/doneColumns": { doneColumnTitles: () => [], isDoneByName: () => false },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  return { mod, calls };
}

const args = { projectId: 15, userId: 985, actingUserId: 985, actingAgentId: null, teamScope: null, rangeKey: "30d" };

test("velocity reports use indexed joined SQL when queryRaw is available", async () => {
  const last = new Date("2026-01-02T00:00:00.000Z");
  let query;
  let grouped = 0;
  const { mod, calls } = velocityHarness({
    $queryRaw: async (strings, ...values) => { query = { text: strings.join("?"), values }; return [{ creatorId: 7, count: 2, lastCommentAt: last }]; },
    comment: { groupBy: async () => { grouped += 1; return []; } },
  });
  await mod.loadVelocityReport(args);
  assert.match(query.text, /INNER JOIN "Task"/);
  assert.match(query.text, /t\.status <> 'Deleted'::"Status"/);
  assert.match(query.text, /c\."creatorId" IS NOT NULL/);
  assert.equal(query.values[0], 15);
  assert.equal(grouped, 0);
  assert.deepEqual(calls.comments, [{ userId: 7, comments: 2, lastCommentAt: last }]);
});

test("velocity reports fall back to comment groupBy without queryRaw", async () => {
  const last = new Date("2026-01-03T00:00:00.000Z");
  let grouped = 0;
  const { mod, calls } = velocityHarness({
    comment: { groupBy: async (value) => {
      grouped += 1;
      assert.deepEqual(value.by, ["creatorId"]);
      return [
        { creatorId: 9, _count: { _all: 4 }, _max: { createdAt: last } },
        { creatorId: null, _count: { _all: 1 }, _max: { createdAt: last } },
      ];
    } },
  });
  await mod.loadVelocityReport(args);
  assert.equal(grouped, 1);
  assert.deepEqual(calls.comments, [{ userId: 9, comments: 4, lastCommentAt: last }]);
});

test("report create and update join relations", async () => {
  const calls = { create: null, update: null };
  const mod = loadModule("src/utils/controllers/reports/reportService.ts", {
    "@/lib/prisma": { default: {
      report: {
        create: async (value) => { calls.create = value; return { id: 1 }; },
        findFirst: async () => ({ id: 5 }),
        update: async (value) => { calls.update = value; return { id: 5 }; },
      },
      project: { findFirst: async () => ({ id: 15, title: "Board", name: "board" }) },
    } },
    "@/utils/controllers/pages/htmlCanvas": { extractCanvasText: (html) => html },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError: class extends Error {}, sql: () => ({}) } },
  });
  await mod.createReport({ userId: 1, projectId: 15, slug: "weekly", title: "Weekly", bodyHtml: "<p>x</p>" });
  assert.equal(calls.create.relationLoadStrategy, "join");
  await mod.updateReport({ userId: 1, projectId: 15, slug: "weekly", title: "Renamed" });
  assert.equal(calls.update.relationLoadStrategy, "join");
});
