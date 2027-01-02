const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 6;
const pick = (row, select) => Object.fromEntries(Object.keys(select ?? row).map((key) => [key, row[key]]));

function teamAreas({ currentView }) {
  const calls = [];
  const record = (name, respond) => async (query) => {
    calls.push({ name, query });
    return respond(query);
  };
  const section = { id: 5, section_title: "Doing", ranking: "a", visibility: true };
  const defaultView = { id: "default", title: "Board", board_columns_view: [{ id: 5, visibility: true }] };
  const tx = {
    $queryRaw: async () => [],
    project: { findFirst: async () => ({ project_view: { id: "pv", default_view: defaultView, user_project_views: [] } }) },
    section: { findFirst: async () => section, updateMany: record("visibility", () => ({ count: 1 })) },
    view: {
      findFirst: record("view.findFirst", ({ select }) => currentView && pick(currentView, select)),
      create: record("view.create", ({ data, select }) => pick({ ...data, id: "created" }, select)),
      updateMany: record("view.updateMany", () => ({ count: 1 })),
    },
    user_Project_View: { create: record("link", () => ({ id: "link" })) },
  };
  const { applyTeamArea } = loadModule("src/lib/ai/settings/teamAreas.ts", {
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" }, Prisma: {} },
    "@/lib/prisma": { default: { ...tx, $transaction: (write) => write(tx) } },
    "@/lib/flags": stubFlags({ "htpr-9282-team-settings-chat": true }),
    "@/lib/aiProviders": {},
    "@/utils/controllers/section/viewColumnVisibility": {
      isColumnVisibleInView: () => true,
      applyColumnVisibility: (entries, column, visibility) => entries.map((entry) => entry.id === column.id ? { ...entry, visibility } : entry),
    },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": {},
    "@/lib/crypto/byokCipher": {},
    "@/lib/ai/customEndpoint": {},
  });
  const hideColumn = (restore) => applyTeamArea(
    OWNER, { section: "board-general", projectId: 15 }, { kind: "team-area", area: "column", target: "5", value: false },
    true, false, undefined, restore, { label: "Doing column visible", value: true },
  );
  return { hideColumn, queriesOf: (wanted) => calls.filter(({ name }) => name === wanted).map(({ query }) => query) };
}

test("restoring a column reads only the view id and columns and keeps the other columns", async () => {
  const h = teamAreas({ currentView: { id: "personal", title: "Mine", board_columns_view: [{ id: 5, visibility: false }, { id: 9, visibility: true }] } });
  await h.hideColumn({ viewId: "personal", boardColumnsView: [{ id: 5, visibility: true }], sectionVisibility: true });
  assert.deepEqual(h.queriesOf("view.findFirst"), [{ where: { id: "personal" }, select: { id: true, board_columns_view: true } }]);
  assert.deepEqual(h.queriesOf("view.updateMany"), [{
    where: { id: "personal" },
    data: { board_columns_view: [{ id: 5, visibility: true }, { id: 9, visibility: true }] },
  }]);
});

test("restoring a column into a deleted view is still refused", async () => {
  const h = teamAreas({ currentView: null });
  await assert.rejects(h.hideColumn({ viewId: "gone", boardColumnsView: [], sectionVisibility: true }), /changed since the preview/);
  assert.deepEqual(h.queriesOf("visibility"), []);
});

test("creating a personal view reads back only its id and links it", async () => {
  const h = teamAreas({ currentView: null });
  const snapshot = await h.hideColumn();
  assert.equal(snapshot.viewId, "created");
  const [created] = h.queriesOf("view.create");
  assert.deepEqual(created.select, { id: true });
  assert.deepEqual(created.data.board_columns_view, [{ id: 5, visibility: false }]);
  assert.equal(h.queriesOf("link")[0].data.unsavedViewId, "created");
});

function teamComp({ auditError } = {}) {
  const until = new Date("2030-01-01T00:00:00.000Z");
  const team = {
    id: "team-1", title: "Partner", compedPlan: "Pro", compedUntil: until, activeSubscriptionPlanId: null,
    subscriptionPlan: { subscriptionId: "sub_1", subscriptionStatus: "active", priceId: "price_1" },
  };
  const queries = {};
  const audit = Promise.withResolvers();
  const tx = {
    $queryRaw: async () => [{ id: team.id }],
    team: {
      findUniqueOrThrow: async (query) => {
        queries.read = query;
        return pick(team, query.select);
      },
      update: async (query) => {
        queries.update = query;
        await audit.promise;
        return pick({ ...team, ...query.data }, query.select);
      },
    },
    logs: {
      create: async (query) => {
        queries.audit = query;
        audit.resolve();
        if (auditError) throw auditError;
        return { id: 1 };
      },
    },
  };
  const { setTeamComp } = loadModule("src/lib/teamCompAdmin.ts", {
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
    "@/lib/prisma": { default: { $transaction: (run) => run(tx) } },
    "@/lib/teamComp": {},
    "@/app/api/ai/_lib/planGate": {},
  });
  return { setTeamComp, queries, team };
}

test("clearing a comp reads only audited fields and starts the audit before the update settles", { timeout: 5000 }, async () => {
  const { setTeamComp, queries, team } = teamComp();
  const updated = await setTeamComp({ id: team.id }, null, OWNER);
  assert.deepEqual(updated, { ...team, compedPlan: null, compedUntil: null });
  assert.deepEqual(queries.read, {
    where: { id: team.id },
    select: { id: true, title: true, compedPlan: true, compedUntil: true },
  });
  assert.equal(queries.update.relationLoadStrategy, "join");
  assert.equal(queries.audit.data.log, "Team comp changed for team team-1 (Partner): Pro until 2030-01-01T00:00:00.000Z -> none");
  assert.equal(queries.audit.data.LoggedById, OWNER);
});

test("a failed audit still rejects the comp transaction", { timeout: 5000 }, async () => {
  const { setTeamComp, team } = teamComp({ auditError: new Error("Audit unavailable") });
  await assert.rejects(setTeamComp({ id: team.id }, null, OWNER), /Audit unavailable/);
});

async function createComment({ task, assignees = [] }) {
  const queries = {};
  const notified = [];
  const comment = { id: 70, text: "Hello", creatorId: OWNER, taskId: 7 };
  const { default: handler } = loadModule("src/utils/controllers/comments/create.ts", {
    "@/lib/prisma": { default: {
      task: { findUnique: async (query) => {
        queries.task = query;
        return task && pick(task, query.select);
      } },
      comment: { create: async () => comment },
      assignees: { findMany: async (query) => {
        queries.assignees = query;
        return assignees.map((row) => pick(row, query.select));
      } },
    } },
    "../notifications/creation-service/check-reminder_create-notification": {
      default: async (...args) => { notified.push(args); },
    },
  });
  const response = { statusCode: 200 };
  const res = {
    status(code) { response.statusCode = code; return res; },
    json(body) { response.body = body; return res; },
  };
  await handler({ method: "POST", body: { text: "Hello", creatorId: OWNER, taskId: 7, ownerId: 8 } }, res);
  return { queries, notified, response, comment };
}

test("commenting reads only routing fields and still notifies assignees and the task owner", async () => {
  const { queries, notified, response, comment } = await createComment({
    task: { id: 7, projectId: 15, userId: 8, title: "Ticket", description: "Long body" },
    assignees: [{ id: 1, taskId: 7, userId: 9 }],
  });
  assert.deepEqual(queries.task, { where: { id: 7 }, select: { id: true, projectId: true, userId: true } });
  assert.deepEqual(queries.assignees, {
    where: { taskId: 7, NOT: [{ userId: OWNER }, { userId: 8 }] },
    select: { userId: true },
  });
  assert.deepEqual(notified, [9, 8].map((userId) => [
    userId, 15, 7, { commentId: 70, userId, taskId: 7, projectId: 15, fromUserId: OWNER },
  ]));
  assert.deepEqual(response, { statusCode: 200, body: comment });
});

test("commenting on a missing task is still refused without notifying anyone", async () => {
  const { notified, response } = await createComment({ task: null });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(notified, []);
});
