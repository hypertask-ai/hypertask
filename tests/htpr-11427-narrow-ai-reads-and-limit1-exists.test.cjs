const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const pick = (row, select) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => select[key]));

const kinds = {
  priority: {
    run: "applyPriorityUpdate",
    value: "High",
    constant: { priority_index: 2, Priority_Value: "High" },
    current: { id: 31, taskId: 7, priority_index: 4, Priority_Value: "Low" },
    to: "toPriority",
    from: "fromPriority",
  },
  estimate: {
    run: "applyEstimateUpdate",
    value: 3,
    constant: { estimate_index: 3, estimate_value: "S" },
    current: { id: 32, taskId: 7, estimate_index: 6, estimate_value: "XL" },
    to: "toEstimate",
    from: "fromEstimate",
  },
};

function helpersHarness(kind, { current = null, sectionId = 3 } = {}) {
  const reads = [];
  const writes = [];
  const activities = [];
  const row = { id: 7, projectId: 15, sectionId, description: "Large body", [kind]: current };
  const recordActivity = { default: async (activity) => { activities.push(activity); } };
  const helpers = loadModule("src/lib/ai/tools/helpers.ts", {
    "@prisma/client": { Prisma: {} },
    "@/lib/prisma": { default: {
      task: { findUnique: async (args) => {
        reads.push(args);
        return pick(row, args.select);
      } },
      [kind]: {
        create: async ({ data }) => {
          writes.push(["create", data]);
          return { id: 50, ...data };
        },
        update: async ({ where, data }) => {
          writes.push(["update", where, data]);
          return { ...current, ...data };
        },
      },
    } },
    "@/lib/mcp/agents": {},
    "@/lib/auth/agentTeamScope": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/constants/constants": {
      PriorityConstants: [kinds.priority.constant],
      EstimateConstants: [kinds.estimate.constant],
    },
    "@/utils/controllers/activities/CreatePriorityActivity": recordActivity,
    "@/utils/controllers/activities/createEstimateActivity": recordActivity,
    "@/lib/mcp/tasks/mappers": {},
    "@/lib/agents/publicAgent": {},
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [] },
    "@/lib/mcp/attachments/constants": {},
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
  });
  const { run, value } = kinds[kind];
  return { run: () => helpers[run](7, value, 42, { id: 42 }), reads, writes, activities };
}

for (const [kind, { run, constant, current, to, from }] of Object.entries(kinds)) {
  const narrowRead = {
    where: { id: 7 },
    relationLoadStrategy: "join",
    select: { projectId: true, sectionId: true, [kind]: true },
  };

  for (const [sectionId, savedSectionId] of [[3, 3], [null, -1]]) {
    test(`${run} creates a missing ${kind} from the narrow read with section ${sectionId}`, async () => {
      const h = helpersHarness(kind, { sectionId });
      assert.deepEqual(await h.run(), { error: null });
      assert.deepEqual(h.reads, [narrowRead]);
      const data = { taskId: 7, sectionId: savedSectionId, projectId: 15, addedByUserId: 42, ...constant };
      assert.deepEqual(h.writes, [["create", data]]);
      assert.equal(h.activities.length, 1);
      assert.deepEqual(h.activities[0][to], { [kind]: { id: 50, ...data }, ...constant });
      assert.equal(h.activities[0][from], undefined);
    });
  }

  test(`${run} updates the current ${kind} and logs its full previous row`, async () => {
    const h = helpersHarness(kind, { current });
    assert.deepEqual(await h.run(), { error: null });
    assert.deepEqual(h.reads, [narrowRead]);
    assert.equal(h.writes.length, 1);
    const [action, where, data] = h.writes[0];
    assert.equal(action, "update");
    assert.deepEqual(where, { id: current.id });
    assert.deepEqual(pick(data, { addedByUserId: true, ...constant }), { addedByUserId: 42, ...constant });
    assert.equal(h.activities.length, 1);
    assert.deepEqual(h.activities[0][from], { [kind]: current, ...pick(current, constant) });
    assert.equal(h.activities[0][to][kind].id, current.id);
  });

  test(`${run} leaves an unchanged ${kind} alone`, async () => {
    const h = helpersHarness(kind, { current: { ...current, ...constant } });
    assert.deepEqual(await h.run(), { error: null });
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.activities, []);
  });
}

for (const [label, otherReminder, cancelled] of [
  ["keeps the shared job while another person has a reminder", { id: 9 }, false],
  ["cancels the shared job when nobody else has a reminder", null, true],
]) test(`cancelLegacyInboxReminderJobIfSafe ${label}`, async () => {
  const reads = [];
  const cancels = [];
  const { cancelLegacyInboxReminderJobIfSafe } = loadModule(
    "src/utils/controllers/reminders/inboxReminderJobs.ts",
    {
      "@/lib/prisma": { default: { reminder: { findFirst: async (args) => {
        reads.push(args);
        return otherReminder;
      } } } },
      "@/lib/qstash": { cancelJobById: async (...args) => { cancels.push(args); } },
    },
  );
  assert.equal(await cancelLegacyInboxReminderJobIfSafe(42, 7), cancelled);
  assert.deepEqual(reads, [{
    where: { taskId: 7, status: "Normal", userId: { not: 42 } },
    select: { id: true },
  }]);
  assert.deepEqual(cancels, cancelled ? [["notifications-for-task-7", "/api/queues/inboxQueue"]] : []);
});

for (const [label, card, expected] of [
  ["refuses while a card remains", { id: 1 }, {
    status: 400,
    json: {
      message: "This is the board's last column. Move or delete its cards first.",
      code: "LAST_COLUMN_HAS_CARDS",
    },
  }],
  ["proceeds when no card remains", null, { status: 204, movedTaskCount: 0, destinationSection: null }],
]) test(`deleting the last column ${label}`, async () => {
  const section = { id: 91, projectId: 15, section_title: "Todo", deleted: false };
  const reads = [];
  const updates = [];
  const removed = [];
  const { deleteSection } = loadModule("src/utils/controllers/section/sectionService.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      section: {
        findFirst: async ({ where }) => where.id.not ? null : section,
        findUnique: async () => section,
      },
      task: { findFirst: async (args) => {
        reads.push(args);
        return card;
      } },
      $transaction: async (work) => work({ section: { update: async ({ data }) => {
        updates.push(data);
        return { ...section, ...data };
      } } }),
    } },
    "@/utils/controllers/notifications/agentFirstTaskEmail": {},
    "@/lib/telemetry/activationOccurrences": {},
    "@/lib/telemetry/savedWork": {},
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/generateRank": { default: () => "A" },
    "./viewHelpers": { removeSectionFromAllViews: async (...args) => { removed.push(args); } },
  });
  assert.deepEqual(await deleteSection({ sectionId: 91, projectId: 15, userId: 42 }), expected);
  assert.deepEqual(reads, [{
    where: { projectId: 15, OR: [{ sectionId: 91 }, { section: "Todo" }], status: "Normal" },
    select: { id: true },
  }]);
  assert.deepEqual(updates, card ? [] : [{ deleted: true }]);
  assert.deepEqual(removed, card ? [] : [[91, 15]]);
});
