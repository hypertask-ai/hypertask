const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const CRON_SECRET = "cron-secret";
const DAY_MS = 24 * 60 * 60 * 1000;
const PROJECT = {
  uniqueIdentifier: "HTPR",
  section: [{ id: 4389, section_title: "Backlog" }],
  labels: [{ id: "label-infra" }],
};
const budgetAlert = {
  budgetAmount: 500,
  currentSpend: 250,
  thresholdPercent: 50,
  teamId: "team_1",
  budgetScope: "team budget",
};

function setup({ existingTask = null, sample = null } = {}) {
  const calls = { project: [], comment: [], created: [] };
  const kv = new Map();
  const redis = {
    info: async () => "total_commands_processed:400002",
    get: async (key) => kv.get(key) ?? sample,
    set: async (key, value) => {
      kv.set(key, value);
      return "OK";
    },
    del: async () => 1,
  };
  const prisma = {
    task: { findFirst: async () => existingTask },
    section: { findMany: async () => [] },
    announcments: { findFirst: async () => null, findMany: async () => [] },
    project: {
      findFirst: async (query) => {
        calls.project.push(query);
        return PROJECT;
      },
    },
    comment: {
      create: async (query) => {
        calls.comment.push(query);
        return { id: 9 };
      },
    },
  };
  const stubs = {
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": { getRedis: async () => redis },
    "@/utils/controllers/tasks/createTaskCore": {
      createProvisionedTaskCore: async (options) => {
        calls.created.push(options);
        return { task: { id: 777, uniqueIndex: 42 } };
      },
    },
  };
  return { calls, stubs };
}

function assertJoinedLookup(calls, { projectId, sectionWhere, sectionOrder, labelWhere, labelTake }) {
  assert.deepEqual(calls.project, [{
    relationLoadStrategy: "join",
    where: { id: projectId, status: "Normal" },
    select: {
      uniqueIdentifier: true,
      section: {
        where: { deleted: false, visibility: true, ...sectionWhere },
        ...(sectionOrder ? { orderBy: sectionOrder } : {}),
        select: { id: true, section_title: true },
        take: 1,
      },
      labels: {
        where: labelWhere,
        select: { id: true },
        ...(labelTake ? { take: labelTake } : {}),
      },
    },
  }]);
  assert.equal(calls.created.length, 1);
  const [created] = calls.created;
  assert.equal(created.projectId, projectId);
  assert.equal(created.projectIdentifier, "HTPR");
  assert.equal(created.sectionId, 4389);
  assert.equal(created.sectionTitle, "Backlog");
  assert.deepEqual(created.labelIds, ["label-infra"]);
}

async function callCron(file, path, stubs) {
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = CRON_SECRET;
  try {
    const { GET } = loadModule(file, stubs);
    const response = await GET(new NextRequest(`https://app.hypertask.ai${path}`, {
      headers: { authorization: `Bearer ${CRON_SECRET}` },
    }));
    assert.equal(response.status, 200);
    return await response.json();
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
}

test("a new budget alert files its ticket from one joined board lookup", async () => {
  const { calls, stubs } = setup();
  const { fileVercelBudgetTicket } = loadModule("src/lib/ops/fileVercelBudgetTicket.ts", stubs);
  assert.deepEqual(await fileVercelBudgetTicket(budgetAlert), { taskId: 777, created: true, email: "not-needed" });
  assertJoinedLookup(calls, {
    projectId: 15,
    sectionWhere: { id: 4389 },
    labelWhere: { value: "Infra" },
    labelTake: 1,
  });
  assert.equal(calls.comment.length, 0);
});

test("a repeated budget alert writes its comment and reads back only the id", async () => {
  const { calls, stubs } = setup({ existingTask: { id: 101 } });
  const { fileVercelBudgetTicket } = loadModule("src/lib/ops/fileVercelBudgetTicket.ts", stubs);
  assert.deepEqual(await fileVercelBudgetTicket(budgetAlert), { taskId: 101, created: false, email: "not-needed" });
  assert.deepEqual(calls.comment, [{
    data: {
      taskId: 101,
      creatorId: 332,
      text: "<p>Another Vercel team budget alert: 50%.</p><p>Spent so far: $250.00 of $500.00.</p>",
    },
    select: { id: true },
  }]);
  assert.equal(calls.project.length, 0);
});

test("the quiet feed alarm files its ticket from one joined board lookup", async () => {
  const { calls, stubs } = setup();
  const { checkUpdatesFreshness } = loadModule("src/lib/rocketDigest/digest.ts", {
    ...stubs,
    "@/utils/controllers/announcements/createAnnouncement": { createAnnouncement: async () => null },
    "./shipped": {
      announcedTicketIds: async () => new Set(),
      selectShippedTickets: async () => [{ uniqueIndex: 1 }],
    },
  });
  const result = await checkUpdatesFreshness({ now: new Date("2026-12-01T00:00:00.000Z") });
  assert.equal(result.filed, true);
  assert.equal(result.ticketId, 42);
  assertJoinedLookup(calls, {
    projectId: 11514,
    sectionWhere: { section_title: "Backlog" },
    sectionOrder: { ranking: "asc" },
    labelWhere: { value: { in: ["CI", "Hypertask CI"] } },
  });
});

test("the Upstash alarm files its ticket from one joined board lookup", async () => {
  const { calls, stubs } = setup({ sample: JSON.stringify({ total: 1, at: Date.now() - DAY_MS }) });
  const body = await callCron("src/app/api/cron/upstash-commands/route.ts", "/api/cron/upstash-commands", stubs);
  assert.equal(body.filed, true);
  assert.equal(body.taskId, 777);
  assertJoinedLookup(calls, {
    projectId: 15,
    sectionWhere: { id: 4389 },
    labelWhere: { value: "Infra" },
    labelTake: 1,
  });
});

test("the saved view repair files its ticket from one joined board lookup", async () => {
  const { calls, stubs } = setup();
  const body = await callCron("src/app/api/cron/saved-view-columns/route.ts", "/api/cron/saved-view-columns", {
    ...stubs,
    "@/lib/savedViews/repairEmptyViewColumns": {
      repairEmptyViewColumns: async () => ({
        viewsFound: 1,
        viewsRepaired: 1,
        boards: [{ projectId: 7, board: "Board", views: ["View"] }],
        boardsWithoutColumns: 0,
        truncated: false,
      }),
    },
  });
  assert.deepEqual(body.ticket, { filed: true, taskId: 777, ticket: 42 });
  assertJoinedLookup(calls, {
    projectId: 15,
    sectionWhere: { section_title: "Backlog" },
    sectionOrder: { ranking: "asc" },
    labelWhere: { value: "Infra" },
    labelTake: 1,
  });
});

test("the PostHog fallback files its ticket from one joined board lookup", async () => {
  const { calls, stubs } = setup();
  const { recordPostHogDispatchFallback } = loadModule(
    "src/utils/controllers/errors/recordPostHogDispatchFallback.ts",
    stubs,
  );
  const result = await recordPostHogDispatchFallback({
    issue_id: "01a128a7-88f1-7753-b94b-4f8ec8f7cbdf",
    event_id: "0199aa11-bb22-7c33-8d44-000000000001",
    environment: "production",
    timestamp: "2026-10-26T07:46:42Z",
  }, 403);
  assert.deepEqual(result, { id: 777 });
  assertJoinedLookup(calls, {
    projectId: 11514,
    sectionWhere: { section_title: "Backlog" },
    labelWhere: { value: "Infra" },
    labelTake: 1,
  });
});
