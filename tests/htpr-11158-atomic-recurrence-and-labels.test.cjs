const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const prismaClient = require("@prisma/client");
const { stubFlags } = require("./helpers/flags.cjs");

const labelFlag = "htpr-11158-board-move-labels";

const noop = async () => {};

function database(seed) {
  let state = structuredClone(seed);
  let failOn = null;
  const step = (name) => { if (failOn === name) throw new Error(`database lost at ${name}`); };
  const matches = (row, where) => Object.entries(where).every(([key, want]) =>
    want && typeof want === "object" ? (want.in ? want.in.includes(row[key]) : !want.notIn.includes(row[key])) : row[key] === want);
  const client = {
    task: {
      findUnique: async ({ where }) => structuredClone(state.tasks.find((row) => row.id === where.id) ?? null),
      findFirst: async () => null,
      updateMany: async ({ where, data }) => {
        step("task.updateMany");
        const rows = state.tasks.filter((row) => matches(row, where));
        rows.forEach((row) => Object.assign(row, data));
        return { count: rows.length };
      },
      create: async ({ data }) => {
        step("task.create");
        const row = { ...data, id: 100 + state.tasks.length };
        state.tasks.push(row);
        return { ...row, project: { teamId: null, firstTaskPointerTaskId: null }, priority: null };
      },
    },
    project: { findUnique: async () => null },
    section: { findMany: async () => [{ id: 9, section_title: "Todo", isDone: false }] },
    assignees: { createMany: noop },
    label: {
      findMany: async ({ where }) => state.labels.filter((row) => matches(row, where)),
      findFirst: async ({ where }) => state.labels.find((row) => matches(row, where)) ?? null,
      create: async ({ data }) => {
        step("label.create");
        const row = { id: `new-${data.value}`, value: data.value, projectId: data.projectId };
        state.labels.push(row);
        if (data.task) state.links.push({ id: 900 + state.links.length, taskId: data.task.create.taskId, labelId: row.id });
        return row;
      },
      createManyAndReturn: async ({ data }) => {
        step("label.create");
        const rows = data.map(({ value, projectId }) => ({ id: `new-${value}`, value, projectId }));
        state.labels.push(...rows);
        return rows;
      },
    },
    taskLabel: {
      findMany: async ({ where }) => state.links.filter((row) => row.taskId === where.taskId)
        .map((row) => ({ ...row, label: state.labels.find((label) => label.id === row.labelId) })),
      createMany: async ({ data, skipDuplicates }) => {
        step("taskLabel.create");
        for (const link of data) {
          const taken = state.links.some((row) => matches(row, link));
          if (taken && !skipDuplicates) throw Object.assign(new Error("duplicate link"), { code: "P2002" });
          if (!taken) state.links.push({ id: 900 + state.links.length, ...link });
        }
      },
      create: async ({ data }) => client.taskLabel.createMany({ data: [data] }),
      delete: async ({ where }) => { state.links = state.links.filter((row) => row.id !== where.id); },
      deleteMany: async ({ where }) => {
        step("taskLabel.deleteMany");
        state.links = state.links.filter((row) => !matches(row, where));
      },
    },
    $transaction: async (run) => {
      const before = structuredClone(state);
      try { return await run(client); } catch (error) { state = before; throw error; }
    },
  };
  return { client, read: () => state, failAt: (name) => { failOn = name; } };
}

const anchor = new Date("2026-12-01T00:00:00Z");

function recurrence({ autoAssign = async () => "ready" } = {}) {
  const db = database({ tasks: [{ id: 5, title: "Repeat", recurrence: "daily", dueDate: null, startDate: null, userId: 7, projectId: 15,
    taskLabels: [], assignees: [], project: { uniqueIdentifier: "TEST" } }], labels: [], links: [] });
  const { spawnNextRecurrence } = load("src/utils/controllers/tasks/spawnRecurrence.ts", {
    "@/lib/prisma": { default: db.client },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/planLimitNotifications": {},
    "@/lib/recurrence": { isRecurrenceRule: () => true, nextOccurrence: () => new Date("2026-12-02T00:00:00Z") },
    "@/lib/mcp/boards/columnRole": { columnRoleFor: () => "todo" },
    "@/lib/realtime/server": { broadcastBoardChange: noop },
    "@/utils/controllers/tasks/duedateQueue": { scheduleDueDateJob: noop },
    "@vercel/functions": { waitUntil: () => {} },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: noop },
    "@/lib/aiFeedback/slackLine": { announceFeedbackTicket: noop },
    "./create": { getUniqueTaskCount: async () => 41 },
    "@/utils/generateRank": { default: () => "rank" },
    "@/utils/controllers/description/common-description-create": { default: async () => ({ content: "" }) },
    "@/lib/mcp/normalizeBlockHtml": { normalizeBlockHtml: (html) => html },
    "@/utils/controllers/projects/archivedBoardTickets": { assertBoardTakesNewTickets: noop },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: autoAssign },
    "@/lib/mcp/webhooks/taskEvents": { createTaskWithBoardWebhookOutbox: async (prisma, _actor, run) => {
      const created = await prisma.$transaction(run);
      return { result: created.result, boardWebhookDeliveryIds: [] };
    } },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: noop },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskCreatedPending: noop, markAgentTaskCreatedReady: noop, emitAgentTaskCreatedWebhook: noop },
  });
  const rules = () => db.read().tasks.map((task) => task.recurrence);
  return { db, rules, spawn: () => spawnNextRecurrence(5, anchor, 7) };
}

test("the recurrence rule moves to the next ticket when the spawn commits", async () => {
  const { spawn, rules } = recurrence();
  assert.equal(await spawn(), 101);
  assert.deepEqual(rules(), [null, "daily"]);
});

test("a database lost while creating the next ticket leaves the rule on the finished ticket", async () => {
  const { db, spawn, rules } = recurrence();
  const { create } = db.client.task;
  db.client.task.create = async (query) => { db.failAt("task.updateMany"); await create(query); throw new Error("connection lost"); };
  await assert.rejects(spawn(), /connection lost/);
  assert.deepEqual(rules(), ["daily"]);
});

test("two spawns of one finished ticket create a single next ticket", async () => {
  const { spawn, rules, db } = recurrence();
  const stale = await db.client.task.findUnique({ where: { id: 5 } });
  await spawn();
  db.client.task.findUnique = async () => stale;
  assert.equal(await spawn(), null);
  assert.deepEqual(rules(), [null, "daily"]);
  assert.equal(db.read().tasks[0].dueDate, null);
});

test("a failure after the next ticket is saved never forks the series", async () => {
  const { spawn, rules } = recurrence({ autoAssign: async () => { throw new Error("assignment failed"); } });
  await assert.rejects(spawn(), /assignment failed/);
  assert.deepEqual(rules(), [null, "daily"]);
});

function labels(links, extraLabels = []) {
  const db = database({ tasks: [], links, labels: [
    { id: "old-bug", value: "bug", projectId: 10 }, { id: "old-bug-twin", value: "bug", projectId: 10 },
    { id: "old-ui", value: "ui", projectId: 10 }, { id: "old-blank", value: null, projectId: 10 }, ...extraLabels,
  ] });
  const { duplicateTags } = load("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@/lib/prisma": { default: db.client }, "@prisma/client": prismaClient,
    "@/utils/generateRank": { default: () => "rank" }, "./getNextUniqueTaskIndex": {}, "date-fns": {},
    "@/utils/controllers/tasks/duedateQueue": {}, "@/utils/controllers/tasks/single": {}, "@/lib/api/errorMessage": {},
    "@/utils/controllers/assignees/autoAssignForSection": {}, "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/projects/archivedBoardTickets": {}, "../turbopuffer/turbopufferHelper": {},
    "@/lib/flags": { HTPR_11158_BOARD_MOVE_LABELS_FLAG: labelFlag, ...stubFlags({ [labelFlag]: (_key, userId) => userId === 6 }) },
  });
  return { db, duplicateTags, linked: () => db.read().links.map((link) => link.labelId) };
}

for (const failure of ["label.create", "taskLabel.create", "taskLabel.deleteMany"]) {
  test(`a move that fails at ${failure} keeps every label and leaves the shared cache clean`, async () => {
    const { db, duplicateTags, linked } = labels([{ id: 1, taskId: 7, labelId: "old-bug" }, { id: 2, taskId: 7, labelId: "old-ui" }]);
    const cache = new Map();
    db.failAt(failure);
    await assert.rejects(duplicateTags(7, 20, 6, cache), /database lost/);
    assert.deepEqual(linked(), ["old-bug", "old-ui"]);
    assert.equal(cache.size, 0);
    db.failAt(null);
    await duplicateTags(7, 20, 6, cache);
    assert.deepEqual(linked(), ["new-bug", "new-ui"]);
    assert.deepEqual([...cache], [["bug", "new-bug"], ["ui", "new-ui"]]);
  });
}

test("twin, blank and already moved labels settle on one destination link per value", async () => {
  const { duplicateTags, linked } = labels([
    { id: 1, taskId: 7, labelId: "old-bug" }, { id: 2, taskId: 7, labelId: "old-bug-twin" },
    { id: 3, taskId: 7, labelId: "old-blank" }, { id: 4, taskId: 7, labelId: "dest-ui" }, { id: 5, taskId: 8, labelId: "old-ui" },
  ], [{ id: "dest-ui", value: "ui", projectId: 20 }]);
  await duplicateTags(7, 20, 6);
  assert.deepEqual(linked().sort(), ["dest-ui", "new-bug", "old-ui"]);
  await duplicateTags(7, 20, 6);
  assert.deepEqual(linked().sort(), ["dest-ui", "new-bug", "old-ui"]);
});

test("a person without the label flag keeps the old one by one label move", async () => {
  const { db, duplicateTags, linked } = labels([{ id: 1, taskId: 7, labelId: "old-bug" }, { id: 2, taskId: 7, labelId: "old-ui" }]);
  db.failAt("label.create");
  await assert.rejects(duplicateTags(7, 20, 7), /database lost/);
  assert.deepEqual(linked(), ["old-ui"]);
});
