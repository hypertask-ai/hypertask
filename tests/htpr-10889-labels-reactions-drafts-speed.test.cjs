const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("board labels join their ticket rows and count open and archived tickets", async () => {
  let query;
  const rows = [
    { id: "bug", value: "Bug", task: ["Normal", "Archive", "Normal", "Deleted"].map((status, id) => ({ task: { id, status } })) },
    { id: "idea", value: "Idea", task: [] },
  ];
  const handler = loadModule("src/pages/api/labels/getByProject.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      label: { findMany: async (args) => { query = args; return rows; } },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 42 }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: (userId) => ({ ownerId: userId }) },
  }).default;
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await handler({ method: "GET", query: { projectId: "15" }, headers: {} }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(query.relationLoadStrategy, "join");
  assert.deepEqual(response.body.map(({ id, _count }) => ({ id, _count })), [
    { id: "bug", _count: { task: 2, archived: 1 } },
    { id: "idea", _count: { task: 0, archived: 0 } },
  ]);
});

function reactionHarness({ creatorId = 6, descriptionFound = true } = {}) {
  const started = [];
  const queries = {};
  const pushes = [];
  const gates = { devices: deferred(), notification: deferred() };
  const reaction = {
    id: 3, taskId: 7, userId: 42, emoji: "👍", user: { displayName: "Ada" },
    task: { projectId: 15, uniqueIndex: 9, userId: 6, title: "Fix invoice" },
    description: { creatorId, content: "<p>Note</p>" },
  };
  const { POST } = loadModule("src/lib/api/task-writes/description-reaction.ts", {
    "./route": { taskWriteRoute: ({ operation }) => operation },
    "@/lib/prisma": { default: {
      description: { findFirst: async () => { started.push("description"); return descriptionFound ? { id: "desc" } : null; } },
      reaction: {
        findMany: async () => { started.push("existing"); return []; },
        create: async (args) => { started.push("create"); queries.create = args; return reaction; },
      },
      subscribedDevices: { findMany: (args) => { started.push("devices"); queries.devices = args; return gates.devices.promise; } },
    } },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: (body) => { pushes.push(body); } },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": {
      default: () => { started.push("notification"); return gates.notification.promise; },
    },
    "@/utils/controllers/tasks/getTask": { getReactionsByDescriptionId: async () => { started.push("reactions"); return [{ id: 3 }]; } },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTaskContent: async () => true },
  });
  const react = () => POST({ taskId: 7, descriptionId: "desc", unified: "1f44d", emoji: "👍", names: ["thumbs up"] }, { userId: 42 });
  return { started, queries, pushes, gates, react };
}

test("a description reaction joins its reads and overlaps the device lookup with the notification", async () => {
  const h = reactionHarness();
  const pending = h.react();
  await settle();
  assert.deepEqual(h.started, ["description", "existing", "create", "devices", "notification"]);
  assert.deepEqual(h.pushes, []);
  h.gates.notification.resolve({ id: 1 });
  h.gates.devices.resolve([{ id: "phone" }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ id: 3 }]);
  assert.equal(h.queries.create.relationLoadStrategy, "join");
  assert.equal(h.queries.devices.relationLoadStrategy, "join");
  assert.equal(h.pushes.length, 1);
  assert.deepEqual(h.pushes[0].devices, [{ id: "phone" }]);
  assert.equal(h.pushes[0].notificationBody, "Note");
});

test("a suppressed notification sends no push", async () => {
  const h = reactionHarness();
  h.gates.devices.resolve([{ id: "phone" }]);
  h.gates.notification.resolve(undefined);
  assert.equal((await h.react()).status, 200);
  assert.deepEqual(h.pushes, []);
});

test("reacting to your own description skips the notification", async () => {
  const h = reactionHarness({ creatorId: 42 });
  assert.equal((await h.react()).status, 200);
  assert.deepEqual(h.started, ["description", "existing", "create", "reactions"]);
});

test("a missing description answers 404 before any reaction work", async () => {
  const h = reactionHarness({ descriptionFound: false });
  assert.equal((await h.react()).status, 404);
  assert.deepEqual(h.started, ["description"]);
});

const toolStubs = {
  ai: { tool: (definition) => definition },
  "@/lib/ai/tools/helpers": {
    sanitizeForJson: (value) => value,
    mapDraftToResponse: (draft) => draft,
    findDraftWithAccess: async (id) => ({ id, userId: 42, type: "Description", task: { projectId: 15, project: {} } }),
    userHasProjectAccess: () => true,
  },
  "@/lib/ai/tools/execution": {
    withToolErrors: (execute) => execute,
    resolveTaskForTool: async () => ({ task: { id: 7, projectId: 15 } }),
  },
};

function draftHarness(existing) {
  const queries = [];
  const record = (name, value) => async (args) => { queries.push([name, args.relationLoadStrategy]); return value; };
  const { createDraftTool } = loadModule("src/lib/ai/tools/draft.ts", {
    ...toolStubs,
    "@/lib/prisma": { default: { drafts: {
      findFirst: async () => existing,
      findMany: record("list", [{ id: 1 }]),
      create: record("create", { id: 2 }),
      update: record("update", { id: 3 }),
    } } },
    "./schemas": { inlineAgentImageFields: () => ({}) },
    "@/lib/agents/writingEnforcement": {},
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
    "@/utils/controllers/comments/linkifyTicketRefs": {},
    "@/utils/helperFunctions/multiPages/multipages.functions": {},
    "@/utils/controllers/comments/createCommentService": {},
    "@/utils/controllers/urls/extractUrlsFromContent": {},
    "@/lib/realtime/server": {},
    "@/utils/controllers/tasks/single": {},
    "@/lib/ai/chatStream/prompt": { COMMENT_TASK_LINK_RULE: "" },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "Task ID" },
  });
  const { execute } = createDraftTool({ user: { id: 42 }, sendStatus() {} }).hypertask_draft;
  return { execute, queries };
}

test("AI drafts join the ticket and author when listed, created, replaced and updated", async () => {
  const fresh = draftHarness(null);
  assert.deepEqual((await fresh.execute({ action: "list", task_id: 7 })).drafts, [{ id: 1 }]);
  assert.deepEqual((await fresh.execute({ action: "create", task_id: 7, draft_type: "description", text: "Hi" })).draft, { id: 2 });
  assert.deepEqual(fresh.queries, [["list", "join"], ["create", "join"]]);

  const replaced = draftHarness({ id: 3 });
  assert.deepEqual((await replaced.execute({ action: "create", task_id: 7, draft_type: "description", text: "Hi" })).draft, { id: 3 });
  assert.deepEqual((await replaced.execute({ action: "update", draft_id: 3, text: "Hi again" })).draft, { id: 3 });
  assert.deepEqual(replaced.queries, [["update", "join"], ["update", "join"]]);
});

test("board instructions join their attachments when read, created and updated", async () => {
  const queries = [];
  let existing = { id: "one", attachments: [] };
  const record = (name) => async (args) => {
    if (args.include) queries.push([name, args.relationLoadStrategy]);
    return existing;
  };
  const { createBoardConfigTool } = loadModule("src/lib/ai/tools/boardConfig.ts", {
    ...toolStubs,
    "@prisma/client": {},
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => false },
    "@/app/api/ai/_lib/customInstructions": { assertProjectAccess: async () => {} },
    "@/lib/prisma": { default: { aI_Custom_Instructions: {
      findFirst: record("read"), update: record("update"), create: record("create"),
    } } },
    "@/lib/aiModelOptions": {},
    "@/lib/mcp/boards/playbook": {},
    "@/utils/controllers/projects/hygiene": {},
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  const { execute } = createBoardConfigTool({ user: { id: 42 }, sendStatus() {} }).hypertask_board_config;
  const write = { action: "set_instructions", project_id: 15, custom_instruction: "Be brief" };
  assert.deepEqual(await execute({ action: "get_instructions", project_id: 15 }), { success: true, instruction: existing });
  assert.equal((await execute(write)).success, true);
  existing = null;
  assert.equal((await execute(write)).success, true);
  assert.deepEqual(queries, [["read", "join"], ["update", "join"], ["create", "join"]]);
});

test("time entry writes join the board and author lookups", async () => {
  const queries = [];
  const board = { projectId: 15, project: { status: "Normal", timeTrackingEnabled: true } };
  const entry = { id: 9, taskId: 7, userId: 42, startedAt: new Date(0), endedAt: new Date(1000), task: { projectId: 15 }, user: { displayName: "Ada" } };
  const record = (name, value) => async (args) => { queries.push([name, args.relationLoadStrategy]); return value; };
  const tx = {
    task: { findFirst: record("board", board) },
    timeEntry: {
      findFirst: async (args) => {
        if (!args.include) return null;
        queries.push(["entry", args.relationLoadStrategy]);
        return entry;
      },
      findUnique: record("updated", entry),
      updateMany: async () => ({ count: 1 }),
      create: async ({ data }) => ({ id: 10, ...data }),
    },
  };
  const client = { $transaction: (operation) => operation(tx) };
  const writer = loadModule("src/lib/timeEntryWriter.ts");
  assert.equal((await writer.createTimeEntryOnActiveBoard(client, { userId: 42, taskId: 7 }, {})).id, 10);
  assert.equal((await writer.startTimerOnActiveBoard(client, 42, 7, {})).projectId, 15);
  assert.equal(await writer.resumeTimerOnActiveBoard(client, 42, 7, {}), null);
  const updated = await writer.updateTimeEntryOnActiveBoard(client, { userId: 42, entryId: 9, projectWhere: {} }, () => ({ note: "Done" }));
  assert.deepEqual(updated, { entry, projectId: 15 });
  assert.deepEqual(queries, [["board", "join"], ["board", "join"], ["board", "join"], ["entry", "join"], ["updated", "join"]]);
});
