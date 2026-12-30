const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { load } = require("./task-route-loader.cjs");

const NOT_ON_BOARD = "This agent is not an active owned member of this board.";
const refused = (message) => () => ({ error: { status: 404, message } });
const rejecting = (message) => () => { throw new Error(message); };

function harness(overrides = {}) {
  const started = [], saved = [], writerCalls = [];
  let gate;
  const results = {
    project: () => ({ project: { uniqueIdentifier: "QA", teamId: "team" }, error: null }),
    sectionLookup: () => ({ id: 7 }),
    section: () => ({ section: { id: 7, section_title: "Inbox" }, error: null }),
    parent: () => ({ error: null }),
    members: () => [985],
    agent: () => ({ id: "agent" }),
    agentBoard: () => true,
    ...overrides,
  };
  const read = (name) => async () => {
    started.push(name);
    await gate;
    return results[name]();
  };
  const { createCreateTaskTool } = load("src/lib/ai/tools/createTask.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html, hostInlineScreenshots: async (shots) => shots },
    "@/lib/prisma": { default: { section: { findFirst: read("sectionLookup") }, agent: { findFirst: read("agent") } } },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: read("project"),
      getSectionForTask: read("section"),
      validateParentTask: read("parent"),
      createTask: async (input) => {
        saved.push(input);
        return { ...input, id: 1, uniqueIndex: 1, ticketNumber: "QA-1" };
      },
    },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: read("members") },
    "@/lib/ai/tools/execution": { withToolErrors: (fn) => fn, dropEmptyPadding: (input) => input },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (input) => input, mapTaskToDetail: (input) => input },
    "@/lib/ai/chatStream/errors": { errorMessage: (error) => error.message },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async () => "preview" },
    "@/app/api/ai/chat/stream/bulkTools": { buildBulkOperationKey: () => "preview" },
    "@/app/api/ai/_lib/taskWriterDraft": { generateTaskWriterDraft: async (...args) => {
      writerCalls.push(args);
      return { success: true, title: "Writer title", html: "<p>Writer body.</p>", priority: 2, estimate: 3 };
    } },
    "@/app/api/ai/_lib/taskWriterRun": { taskWriterRequestSchema: { parse: (input) => input } },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: read("agentBoard") },
    "./updateOneTask": { createTaskUpdater: () => async () => ({ success: true }) },
  });
  const tool = createCreateTaskTool({
    user: { id: 985 }, actingAgentId: "agent", body: {}, sendStatus() {}, send: () => true,
    confirmationSessionId: "session", bulkPreviewsIssued: new Set(), creationScreenshotsUsed: new Set(),
  }).hypertask_create_task;
  return {
    started, saved, writerCalls,
    hold() {
      let release;
      gate = new Promise((resolve) => { release = resolve; });
      return release;
    },
    execute: (fields = {}) => tool.execute(tool.inputSchema.parse({
      project_id: 7049, brief: "Fix export failures", section: "Inbox", parent_task_id: 9, assignee_ids: [985], ...fields,
    })),
  };
}

for (const [label, section, sectionRead] of [
  ["a named section", "Inbox", "sectionLookup"],
  ["the default section", undefined, "section"],
]) {
  test(`all prechecks start before any settles with ${label}`, async () => {
    const h = harness();
    const release = h.hold();
    const pending = h.execute({ section });
    await nextTurn();
    const startedWhileHeld = [...h.started].sort();
    const writesWhileHeld = h.saved.length + h.writerCalls.length;
    release();
    assert.equal((await pending).success, true);
    assert.deepEqual(startedWhileHeld, ["agent", "agentBoard", "members", "parent", "project", sectionRead].sort());
    assert.equal(writesWhileHeld, 0);
    assert.equal(h.saved.length, 1);
    assert.equal(h.saved[0].sectionId, 7);
  });
}

const laterFailures = {
  agent: rejecting("agent read failed"),
  agentBoard: rejecting("agent board read failed"),
};
const memberFailures = { ...laterFailures, members: rejecting("members read failed") };
const parentFailures = { ...memberFailures, parent: refused("Parent missing") };

for (const [label, overrides, fields, error] of [
  ["project access beats every later failure", { ...parentFailures, project: refused("Access denied"), sectionLookup: () => null }, {}, "Access denied"],
  ["a failed project read beats every later failure", { ...parentFailures, project: rejecting("project read failed"), sectionLookup: () => null }, {}, "project read failed"],
  ["a missing section beats a parent error", { ...parentFailures, sectionLookup: () => null }, { section: "Nowhere" }, 'Section "Nowhere" not found in this project'],
  ["a section refusal beats a parent error", { ...parentFailures, section: refused("Section refused") }, {}, "Section refused"],
  ["a parent error beats an invalid due date", parentFailures, { due_date: "bad date" }, "Parent missing"],
  ["an invalid due date beats member and agent errors", memberFailures, { due_date: "bad date" }, 'Invalid due_date: "bad date". Use an ISO-8601 date.'],
  ["a non-member assignee beats agent errors", laterFailures, { assignee_ids: [42] }, "User(s) 42 are not members of this project and cannot be assigned."],
  ["an unowned agent beats a failed board read", { ...laterFailures, agent: () => null }, {}, NOT_ON_BOARD],
  ["an agent outside the board is refused", { agentBoard: () => false }, {}, NOT_ON_BOARD],
]) {
  test(`${label} without writing`, async () => {
    const h = harness(overrides);
    assert.deepEqual(await h.execute(fields), { success: false, error });
    assert.equal(h.writerCalls.length, 0);
    assert.equal(h.saved.length, 0);
  });
}
