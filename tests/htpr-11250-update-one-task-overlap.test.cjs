const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({ readGate, effectGate, section = { id: 7, section_title: "Doing" }, failReads = false } = {}) {
  const events = [];
  const patches = [];
  const read = async (name, value) => {
    events.push(name);
    await readGate?.promise;
    if (failReads && name !== "section") throw new Error(`${name} failed`);
    return value;
  };
  const effect = async (name) => {
    events.push(name);
    await effectGate?.promise;
  };
  const { createTaskUpdater } = loadModule("src/lib/ai/tools/updateOneTask.ts", {
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/prisma": { default: {
      section: { findFirst: () => read("section", section) },
      user: { findUnique: () => read("user", { id: 6, email: "qa@example.com", displayName: "QA", photoURL: null }) },
      task: {
        findFirst: () => read("lastTask", { ranking: "m" }),
        findUnique: ({ include }) => include
          ? Promise.resolve({ id: 42, projectId: 15, uniqueIndex: 9 })
          : read("oldTask", { section: "Inbox", sectionId: 1, status: "Normal", dueDate: null }),
      },
    } },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (html) => html },
    "@/utils/generateRank": { default: (previous) => `after:${previous}` },
    "@/utils/controllers/tasks/single": { updateTaskSingle: async (patch) => {
      patches.push(patch);
      return { status: 200, json: {} };
    } },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": {
      default: (_userId, type) => effect(`notify:${type}`),
    },
    "@/utils/controllers/activities/createArchiveActivity": { default: () => effect("activity:archive") },
    "@/utils/controllers/activities/createTaskDueDateActivity": { default: () => effect("activity:dueDate") },
    "@/utils/controllers/tasks/duedateQueue": {
      cancelDueDateJob: () => effect("cancel"),
      scheduleDueDateJob: async (_payload, runAt) => { events.push(`schedule:${runAt.toISOString()}`); },
    },
    "@/lib/mcp/tasks/services": {},
    "@/lib/mcp/tasks/mappers": { taskDetailInclude: () => ({}) },
    "@/lib/realtime/server": { broadcastBoardChange: () => {}, broadcastTaskChange: () => {} },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: () => "url" },
    "@/lib/ai/tools/execution": {},
    "@/lib/ai/tools/helpers": {
      buildActivityUser: (user) => user,
      sanitizeForJson: (value) => value,
      mapTaskToDetail: (task) => task,
    },
  });
  const update = (input) => createTaskUpdater({ user: { id: 6 }, actingAgentId: null, body: {} }, input)(
    { task_id: 42, project_id: 15 },
    { task: { id: 42, projectId: 15 } },
  );
  return { events, patches, update };
}

test("a numeric section move starts every pre-write read together and reads the last rank once", async () => {
  const readGate = Promise.withResolvers();
  const h = harness({ readGate });
  const pending = h.update({ section: 7 });
  await settle();
  assert.deepEqual([...h.events].sort(), ["lastTask", "oldTask", "section", "user"]);
  readGate.resolve();
  assert.equal((await pending).success, true);
  assert.equal(h.events.filter((name) => name === "lastTask").length, 1);
  assert.deepEqual(h.patches, [{ id: 42, sectionId: 7, section: "Doing", ranking: "after:m" }]);
});

test("a missing section keeps its exact error when the overlapped reads reject", async () => {
  const h = harness({ section: null, failReads: true });
  assert.deepEqual(await h.update({ section: 99 }), {
    success: false,
    error: `Section "99" not found in this task's board. Cross-board moves aren't supported here.`,
  });
  assert.equal(h.patches.length, 0);
});

test("archiving starts activity, queue cancel and notification together", async () => {
  const effectGate = Promise.withResolvers();
  const h = harness({ effectGate });
  const pending = h.update({ status: "Archive" });
  await settle();
  assert.deepEqual(h.events.slice(2).sort(), ["activity:archive", "cancel", "notify:TaskArchived"]);
  effectGate.resolve();
  assert.equal((await pending).success, true);
});

test("a due-date change overlaps side effects but schedules only after the cancel", async () => {
  const effectGate = Promise.withResolvers();
  const h = harness({ effectGate });
  const pending = h.update({ due_date: "2027-01-05T00:00:00.000Z" });
  await settle();
  assert.deepEqual(h.events.slice(2).sort(), ["activity:dueDate", "cancel", "notify:TaskDueDate"]);
  effectGate.resolve();
  assert.equal((await pending).success, true);
  assert.equal(h.events.at(-1), "schedule:2027-01-05T00:00:00.000Z");
});
